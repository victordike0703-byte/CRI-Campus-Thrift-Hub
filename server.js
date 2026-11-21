#!/usr/bin/env node
/* ============================================================
   CRI CAMPUS THRIFT HUB
   A student marketplace by CRI — Classic Resource Innovation Ltd.
   Pure Node.js server (no external dependencies):
   - JSON file database (data/db.json, atomic writes)
   - Scrypt password hashing + persistent session cookies
   - Photo uploads via base64 JSON (saved to /uploads)
   - Static file serving for /public and /uploads
   ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const UP_DIR = path.join(ROOT, 'uploads');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const PORT = process.env.PORT || 3000;
const COOKIE = 'cri_session';
const SESSION_DAYS = 30;

const CATEGORIES = [
  'Textbooks & Notes',
  'Electronics & Gadgets',
  'Furniture & Home',
  'Fashion & Shoes',
  'Kitchen & Appliances',
  'Sports & Fitness',
  'Stationery & Supplies',
  'Other Items'
];
const CONDITIONS = ['Like new', 'Fairly used', 'Heavily used'];
const IMG_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif'
};
const MAX_BODY = 26 * 1024 * 1024; // ~26MB (base64 photos)
const MAX_PHOTOS = 4;
const TNC_VERSION = '1.2'; // Terms & Conditions version (incl. VICX tracking + fraud cases)
const ESCROW_AUTO_RELEASE_MS = 72 * 3600 * 1000; // auto-release 72h after delivery if buyer is silent

/* ---------------- tiny utils ---------------- */
const uid = (p) => (p || 'x') + '_' + crypto.randomBytes(9).toString('hex');
const now = () => Date.now();
const clone = (o) => JSON.parse(JSON.stringify(o));

function fail(res, code, msg) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: msg }));
}
function ok(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}
function money(n) { return Math.round(Number(n) || 0); }

/* ---------------- database ---------------- */
let db = null;
let saveTimer = null;

function emptyDb() {
  return {
    settings: { commissionRate: 10 },
    users: [],
    items: [],
    messages: [],
    orders: [],
    bookings: [],
    vicx: [],
    fraudCases: [],
    blacklist: [],
    deletedAccounts: [],
    company: { commissionBalance: 0, ledger: [] },
    withdrawals: [],
    ipLocations: {},
    sessions: {}
  };
}

function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch (e) {
    db = emptyDb();
  }
  for (const k of Object.keys(emptyDb())) if (!(k in db)) db[k] = emptyDb()[k];
}

function saveDb() {
  // Atomic write: temp file then rename.
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_PATH);
}
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDb, 120);
}

/* ---------------- passwords & sessions ---------------- */
function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expected) {
  try {
    const got = crypto.scryptSync(String(password), salt, 32).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch (e) { return false; }
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { userId, createdAt: now() };
  // prune old sessions
  const cutoff = now() - SESSION_DAYS * 864e5;
  for (const t of Object.keys(db.sessions)) {
    if (db.sessions[t].createdAt < cutoff) delete db.sessions[t];
  }
  saveSoon();
  return token;
}
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = db.sessions[token];
  if (!s) return null;
  const u = db.users.find(u => u.id === s.userId);
  if (!u || u.suspended) return null; // suspended members are treated as signed out
  return u;
}

/* ---------------- request helpers ---------------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too-large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

/* ---------------- security: headers, rate limits, backups ---------------- */
function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ].join('; '));
}
const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '') === 'https';

const rlBuckets = new Map(); // key -> [count, windowStart]
const RL = { auth: { max: 12, window: 5 * 60e3 }, api: { max: 240, window: 60e3 } };
function rateLimit(req, pathname) {
  const kind = pathname.startsWith('/api/auth/') ? 'auth' : 'api';
  const { max, window } = RL[kind];
  const key = clientIp(req) + '|' + kind;
  const t = Date.now();
  let b = rlBuckets.get(key);
  if (!b || t - b[1] > window) { b = [0, t]; rlBuckets.set(key, b); }
  b[0]++;
  return b[0] > max ? Math.ceil((b[1] + window - t) / 1000) : 0; // 0 = allowed
}
setInterval(() => {
  const t = Date.now();
  for (const [k, b] of rlBuckets) if (t - b[1] > 10 * 60e3) rlBuckets.delete(k);
}, 10 * 60e3).unref();

function adminUsesDefaultPassword() {
  const a = db.users.find(u => u.role === 'admin');
  return !!(a && verifyPassword('admin1234', a.salt, a.hash));
}
function backupDb(reason) {
  try {
    if (!fs.existsSync(DB_PATH)) return;
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(DB_PATH, path.join(dir, 'db-' + stamp + (reason ? '-' + reason : '') + '.json'));
    const keep = fs.readdirSync(dir).filter(f => f.startsWith('db-')).sort();
    while (keep.length > 14) fs.unlinkSync(path.join(dir, keep.shift()));
  } catch (e) { console.error('Backup failed:', e.message); }
}

/* ---------------- image saving ---------------- */
async function saveDataUrl(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Only JPG, PNG, WEBP or GIF photos are allowed.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 6 * 1024 * 1024) throw new Error('Each photo must be under 6MB.');
  // magic-byte sniffing: the declared type must match the actual file content
  const SIG = { 'image/jpeg': [0xFF, 0xD8, 0xFF], 'image/png': [0x89, 0x50, 0x4E, 0x47], 'image/gif': [0x47, 0x49, 0x46], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
  const sig = SIG[m[1]];
  if (!sig || sig.some((b, i) => buf[i] !== b)) throw new Error('That file is not a valid image.');
  const name = 'img_' + crypto.randomBytes(8).toString('hex') + IMG_TYPES[m[1]];
  await fsp.mkdir(UP_DIR, { recursive: true });
  await fsp.writeFile(path.join(UP_DIR, name), buf);
  return '/uploads/' + name;
}

/* ---------------- VICX anti-fraud tracking ----------------
   VICX (Verified Identity & Connection eXchange) records the phone
   number, IP address, device and activity of every account, to support
   investigations into fraud and misconduct. Disclosure & consent live
   in the Terms & Conditions presented at signup (TNC_VERSION). */
function clientIp(req) {
  // Behind a trusted proxy (Render/nginx), the LAST X-Forwarded-For entry is
  // appended by the proxy itself; earlier entries can be spoofed by the client.
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const parts = String(xff).split(',');
    return parts[parts.length - 1].trim().slice(0, 60);
  }
  return ((req.socket && req.socket.remoteAddress) || 'unknown').slice(0, 60);
}
function parseDevice(ua) {
  ua = String(ua || '');
  const os = /Windows/i.test(ua) ? 'Windows'
    : /Android/i.test(ua) ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux' : 'Unknown OS';
  const br = /Edg\//i.test(ua) ? 'Edge'
    : /OPR\//i.test(ua) ? 'Opera'
    : /Chrome\//i.test(ua) ? 'Chrome'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : /Safari\//i.test(ua) ? 'Safari' : 'Unknown browser';
  const type = /Tablet|iPad/i.test(ua) ? 'Tablet'
    : /Mobi|Android|iPhone/i.test(ua) ? 'Mobile' : 'Desktop';
  return br + ' · ' + os + ' · ' + type;
}
function deviceId(req) {
  // stable per-browser device fingerprint supplied by the app (X-VICX-Device header)
  return String(req.headers['x-vicx-device'] || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
}
function logVicx(userId, email, event, req, note) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 250);
  const ip = clientIp(req);
  db.vicx.push({
    id: uid('vx'), userId, email, event,
    // signup | signin | signin_failed | signout | item_created | booking_created
    // fraud_reported | account_deleted | account_suspended | account_restored | vicx_alert
    // location_shared | escrow_released | escrow_refunded
    ip, userAgent: ua, device: parseDevice(ua),
    deviceId: deviceId(req),
    note: note ? String(note).slice(0, 220) : null,
    at: now()
  });
  if (db.vicx.length > 4000) db.vicx = db.vicx.slice(-3000);
  saveSoon();
  // resolve the IP's location in the background (cached) for fraud investigations
  if (event === 'signup' || event === 'signin') lookupIp(ip).catch(() => {});
}
function blacklistHits(req) {
  // does this device or IP appear on the fraud blacklist?
  const dev = deviceId(req);
  const ip = clientIp(req);
  return db.blacklist.filter(b =>
    (b.kind === 'device' && dev && b.value === dev) ||
    (b.kind === 'ip' && b.value === ip));
}

/* ---------------- IP geolocation (for fraud investigations) ---------------- */
function isPrivateIp(ip) {
  return !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|localhost|unknown)/i.test(ip);
}
async function lookupIp(ip) {
  // resolves an IP to city/region/country/ISP, cached in the database
  if (isPrivateIp(ip)) return null;
  if (db.ipLocations[ip]) return db.ipLocations[ip];
  const store = (loc) => { db.ipLocations[ip] = loc; saveSoon(); return loc; };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4500);
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip), { signal: ctrl.signal });
    clearTimeout(t);
    const j = await r.json();
    if (j && j.success !== false && (j.city || j.country)) {
      return store({
        city: j.city || '', region: j.region || '', country: j.country || '',
        isp: (j.connection && j.connection.isp) || '', lat: j.latitude || null, lon: j.longitude || null, at: now()
      });
    }
  } catch (e) {}
  try {
    const r2 = await fetch('http://ip-api.com/json/' + encodeURIComponent(ip) + '?fields=status,city,regionName,country,isp,lat,lon');
    const j2 = await r2.json();
    if (j2 && j2.status !== 'fail') {
      return store({
        city: j2.city || '', region: j2.regionName || '', country: j2.country || '',
        isp: j2.isp || '', lat: j2.lat || null, lon: j2.lon || null, at: now()
      });
    }
  } catch (e) {}
  return null;
}

/* ---------------- wallets & escrow ledger ---------------- */
function walletOf(u) {
  if (!u) return u;
  if (u.walletBalance == null) { u.walletBalance = 0; u.ledger = []; }
  if (!Array.isArray(u.ledger)) u.ledger = [];
  return u;
}
function companyWallet() {
  if (!db.company) db.company = { commissionBalance: 0, ledger: [] };
  if (!Array.isArray(db.company.ledger)) db.company.ledger = [];
  return db.company;
}
function ledgerAdd(u, type, amount, note) {
  walletOf(u);
  u.ledger.unshift({ id: uid('lg'), type, amount, note: String(note || '').slice(0, 140), at: now() });
  if (u.ledger.length > 60) u.ledger = u.ledger.slice(0, 60);
}
function companyLedgerAdd(type, amount, note) {
  const c = companyWallet();
  c.ledger.unshift({ id: uid('cl'), type, amount, note: String(note || '').slice(0, 140), at: now() });
  if (c.ledger.length > 80) c.ledger = c.ledger.slice(0, 80);
}
function escrowHeld() {
  // total value currently held in escrow (paid or delivered, not yet released/refunded)
  return db.bookings
    .filter(b => b.status === 'paid' || b.status === 'delivered')
    .reduce((s, b) => s + b.total, 0);
}
function releaseEscrow(booking, how) {
  const seller = db.users.find(u => u.id === booking.sellerId);
  booking.status = 'released';
  booking.releasedAt = now();
  booking.updatedAt = now();
  booking.releaseMethod = how; // 'buyer_confirmed' | 'auto' | 'case_resolved'
  if (seller) {
    walletOf(seller);
    seller.walletBalance += booking.price;
    ledgerAdd(seller, 'escrow_release', booking.price, 'Escrow released — ' + (how === 'buyer_confirmed' ? 'buyer confirmed receipt' : how === 'auto' ? 'auto-released after delivery window' : 'case resolved'));
  }
  const c = companyWallet();
  c.commissionBalance += booking.commission;
  companyLedgerAdd('commission', booking.commission, 'Sale completed — ' + booking.id);
  const item = db.items.find(i => i.id === booking.itemId);
  if (item) { item.status = 'sold'; item.updatedAt = now(); }
}
function refundEscrow(booking, why) {
  const buyer = db.users.find(u => u.id === booking.buyerId);
  booking.status = 'refunded';
  booking.updatedAt = now();
  booking.refundReason = why || 'fraud case';
  if (buyer) {
    walletOf(buyer);
    buyer.walletBalance += booking.total;
    ledgerAdd(buyer, 'escrow_refund', booking.total, 'Escrow refunded to you — ' + (why || 'fraud case'));
  }
}

/* ---------------- booking expiry (24-hour rule) ----------------
   Bookings that pass their 24-hour payment window without payment
   are released lazily: the item becomes available to everyone else. */
const BOOKING_MS = 24 * 3600 * 1000;
function expireStaleBookings() {
  let changed = false;
  for (const bk of db.bookings) {
    if (bk.status === 'active' && bk.expiresAt <= now()) {
      bk.status = 'expired';
      bk.closedAt = now();
      changed = true;
      const item = db.items.find(i => i.id === bk.itemId);
      if (item && item.status === 'booked') { item.status = 'available'; item.updatedAt = now(); }
    }
  }
  // escrow auto-release: if the seller marked the item delivered and the buyer has
  // been silent for 72h, release the funds (standard escrow protection)
  for (const bk of db.bookings) {
    if (bk.status === 'delivered' && bk.deliveredAt && (now() - bk.deliveredAt) >= ESCROW_AUTO_RELEASE_MS) {
      releaseEscrow(bk, 'auto');
      changed = true;
    }
  }
  if (changed) saveSoon();
}

/* ---------------- public shapes ---------------- */
function publicUser(u, full) {
  if (!u) return null;
  const base = { id: u.id, name: u.name, avatar: u.avatar || null, createdAt: u.createdAt, role: u.role || 'user' };
  if (full) { base.email = u.email; base.bio = u.bio || ''; base.phone = u.phone || ''; }
  return base;
}
function itemOut(it) {
  const seller = db.users.find(u => u.id === it.sellerId);
  const commission = Math.round(it.price * it.commissionRate / 100);
  const booking = it.status === 'booked'
    ? db.bookings.find(b => b.itemId === it.id && (b.status === 'active' || b.status === 'paid')) : null;
  return {
    ...it,
    commission,
    total: it.price + commission,
    seller: publicUser(seller),
    bookingId: booking ? booking.id : null,
    bookedExpiresAt: booking ? booking.expiresAt : null
  };
}

/* ---------------- API routes ---------------- */
async function handleApi(req, res, pathname, query) {
  const me = currentUser(req);
  const method = req.method;

  /* ---- auth ---- */
  if (pathname === '/api/auth/signup' && method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 60);
    const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
    const password = String(b.password || '');
    if (name.length < 2) return fail(res, 400, 'Please enter your full name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, 'Please enter a valid email address.');
    if (password.length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
    if (b.tnc !== true) return fail(res, 400, 'You must agree to the Terms & Conditions (including VICX fraud tracking) to create an account.');
    if (db.users.some(u => u.email === email)) return fail(res, 409, 'An account with this email already exists. Try signing in.');
    const { salt, hash } = hashPassword(password);
    const deletedBefore = db.deletedAccounts.some(a => a.email === email);
    const hits = blacklistHits(req);
    const user = {
      id: uid('u'), name, email, salt, hash, role: 'user', bio: '', phone: '', avatar: null,
      tnc: { agreedAt: now(), version: TNC_VERSION },
      flagged: deletedBefore || hits.length > 0, // VICX: watch this account
      walletBalance: 0, ledger: [], location: null,
      createdAt: now()
    };
    db.users.push(user);
    logVicx(user.id, email, 'signup', req); // VICX: first sighting — IP, device, phone
    if (deletedBefore || hits.length) {
      logVicx(user.id, email, 'vicx_alert', req,
        'New account requires review: ' +
        (deletedBefore ? 'this email deleted an account before; ' : '') +
        (hits.map(h => 'known fraud ' + h.kind + ' (' + h.reason + ')').join('; ') || 'no blacklist match'));
    }
    const token = createSession(user.id);
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return ok(res, { user: publicUser(user, true) });
  }

  if (pathname === '/api/auth/signin' && method === 'POST') {
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    const user = db.users.find(u => u.email === email);
    if (user && user.suspended) {
      logVicx(user.id, user.email, 'vicx_alert', req, 'Suspended account attempted to sign in.');
      return fail(res, 403, 'This account has been suspended. Contact the market administrator.');
    }
    if (user && user.lockUntil && user.lockUntil > now()) {
      const mins = Math.ceil((user.lockUntil - now()) / 60000);
      return fail(res, 429, 'Too many failed attempts. This account is locked for ' + mins + ' more minute' + (mins === 1 ? '' : 's') + '.');
    }
    if (!user || !verifyPassword(b.password, user.salt, user.hash)) {
      if (user) {
        user.failCount = (user.failCount || 0) + 1;
        if (user.failCount >= 8) { user.lockUntil = now() + 15 * 60e3; user.failCount = 0; saveDb(); }
        logVicx(user.id, user.email, 'signin_failed', req); // VICX: fraud signal
      }
      return fail(res, 401, 'Wrong email or password.');
    }
    if (user.failCount || user.lockUntil) { user.failCount = 0; user.lockUntil = 0; }
    logVicx(user.id, user.email, 'signin', req); // VICX: sign-in trail
    const hits = blacklistHits(req);
    if (hits.length) {
      logVicx(user.id, user.email, 'vicx_alert', req,
        'Blacklisted device/IP signed in: ' + hits.map(h => h.kind + ' (' + h.reason + ')').join('; '));
    }
    const token = createSession(user.id);
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return ok(res, { user: publicUser(user, true) });
  }

  if (pathname === '/api/auth/signout' && method === 'POST') {
    if (me) logVicx(me.id, me.email, 'signout', req); // VICX: sign-out trail
    const token = parseCookies(req)[COOKIE];
    if (token && db.sessions[token]) { delete db.sessions[token]; saveSoon(); }
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  /* ---- account deletion (VICX records survive, per T&C 1.1) ---- */
  if (pathname === '/api/account/delete' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    if (!verifyPassword(b.password || '', me.salt, me.hash)) return fail(res, 400, 'Your password is incorrect.');
    // VICX keeps the fingerprint trail (IP, device, phone) — deletion does not erase it
    logVicx(me.id, me.email, 'account_deleted', req, 'Self-deleted account: ' + me.name);
    db.deletedAccounts.push({ email: me.email, name: me.name, deletedAt: now() });
    db.bookings.forEach(bk => {
      if ((bk.sellerId === me.id || bk.buyerId === me.id) && (bk.status === 'active' || bk.status === 'paid')) {
        bk.status = 'cancelled'; bk.closedAt = now();
      }
    });
    db.items = db.items.filter(i => i.sellerId !== me.id);
    for (const t of Object.keys(db.sessions)) if (db.sessions[t].userId === me.id) delete db.sessions[t];
    db.users = db.users.filter(u => u.id !== me.id);
    saveSoon();
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    return ok(res, { user: publicUser(me, true), admin: !!(me && me.role === 'admin') });
  }

  /* ---- settings & stats (public) ---- */
  if (pathname === '/api/settings' && method === 'GET') {
    return ok(res, { commissionRate: db.settings.commissionRate, categories: CATEGORIES, conditions: CONDITIONS });
  }
  if (pathname === '/api/stats' && method === 'GET') {
    expireStaleBookings();
    const available = db.items.filter(i => i.status === 'available');
    return ok(res, {
      items: available.length,
      booked: db.items.filter(i => i.status === 'booked').length,
      students: db.users.filter(u => u.role !== 'admin').length,
      sold: db.items.filter(i => i.status === 'sold').length,
      commissionRate: db.settings.commissionRate
    });
  }

  /* ---- items ---- */
  if (pathname === '/api/items' && method === 'GET') {
    expireStaleBookings();
    const featured = query.get('featured');
    if (!me && !featured) return fail(res, 401, 'Please sign in to browse the market.');
    let list = db.items.slice();
    if (featured) {
      list = list.filter(i => i.status === 'available')
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, Number(featured) || 6);
      return ok(res, { items: list.map(itemOut) });
    }
    const search = (query.get('search') || '').toLowerCase().trim();
    const category = query.get('category') || '';
    const condition = query.get('condition') || '';
    const sellerId = query.get('seller') || '';
    const mine = query.get('mine') === '1';
    const sort = query.get('sort') || 'newest';
    const includeSold = query.get('includeSold') === '1';
    if (mine && me) list = list.filter(i => i.sellerId === me.id);
    if (sellerId) list = list.filter(i => i.sellerId === sellerId);
    if (!includeSold) list = list.filter(i => i.status !== 'sold' || (mine && me));
    if (mine && me) list = list.filter(i => i.sellerId === me.id); // ensure mine only
    if (!mine && !sellerId && !includeSold) list = list.filter(i => i.status === 'available');
    if (search) list = list.filter(i => (i.title + ' ' + i.description + ' ' + i.category).toLowerCase().includes(search));
    if (category && category !== 'All') list = list.filter(i => i.category === category);
    if (condition && condition !== 'All') list = list.filter(i => i.condition === condition);
    if (sort === 'price-asc') list.sort((a, b) => a.price - b.price);
    else if (sort === 'price-desc') list.sort((a, b) => b.price - a.price);
    else list.sort((a, b) => b.createdAt - a.createdAt);
    return ok(res, { items: list.map(itemOut) });
  }

  if (pathname === '/api/items' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in to sell an item.');
    const b = await readBody(req);
    const title = String(b.title || '').trim().slice(0, 90);
    const description = String(b.description || '').trim().slice(0, 1500);
    const category = CATEGORIES.includes(b.category) ? b.category : 'Other Items';
    const condition = CONDITIONS.includes(b.condition) ? b.condition : 'Fairly used';
    const price = money(b.price);
    if (title.length < 3) return fail(res, 400, 'Give your item a clear title (at least 3 characters).');
    if (price < 100) return fail(res, 400, 'Enter a price of at least ₦100.');
    if (price > 50000000) return fail(res, 400, 'That price looks too high. Please check it.');
    const paymentNote = String(b.paymentNote || '').trim().slice(0, 120);
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, MAX_PHOTOS) : [];
    const saved = [];
    try { for (const p of photos) saved.push(await saveDataUrl(p)); }
    catch (e) { return fail(res, 400, e.message); }
    const item = {
      id: uid('it'), sellerId: me.id, title, description, category, condition,
      price, commissionRate: db.settings.commissionRate, photos: saved,
      paymentNote, status: 'available', createdAt: now(), updatedAt: now()
    };
    db.items.push(item);
    logVicx(me.id, me.email, 'item_created', req); // VICX: who listed what, from where
    saveSoon();
    return ok(res, { item: itemOut(item) });
  }

  let m;
  if ((m = /^\/api\/items\/([\w-]+)$/.exec(pathname))) {
    const item = db.items.find(i => i.id === m[1]);
    if (!item) return fail(res, 404, 'Item not found — it may have been removed.');
    if (method === 'GET') {
      if (!me) return fail(res, 401, 'Please sign in to view items.');
      expireStaleBookings();
      const out = itemOut(item);
      const seller = db.users.find(u => u.id === item.sellerId);
      if (seller) out.seller = { ...out.seller, phone: seller.phone || '' };
      if (item.status === 'booked') {
        const bk = db.bookings.find(b => b.itemId === item.id && (b.status === 'active' || b.status === 'paid'));
        if (bk) out.booking = {
          id: bk.id,
          status: bk.status, // active = awaiting payment, paid = payment recorded
          expiresAt: bk.expiresAt,
          paidAt: bk.paidAt,
          isMine: !!(me && bk.buyerId === me.id),
          isSeller: !!(me && bk.sellerId === me.id),
          buyerName: (me && (me.id === bk.sellerId || me.id === bk.buyerId))
            ? (db.users.find(u => u.id === bk.buyerId) || { name: 'Student' }).name
            : null
        };
      }
      return ok(res, { item: out });
    }
    if (method === 'PATCH') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only edit your own listings.');
      const b = await readBody(req);
      if (b.price != null) {
        const price = money(b.price);
        if (price < 100) return fail(res, 400, 'Enter a price of at least ₦100.');
        item.price = price;
      }
      if (b.status === 'sold' || b.status === 'available') item.status = b.status;
      if (b.title) item.title = String(b.title).trim().slice(0, 90);
      if (typeof b.description === 'string') item.description = String(b.description).trim().slice(0, 1500);
      item.updatedAt = now();
      if (item.status === 'sold') {
        db.bookings.forEach(bk => {
          if (bk.itemId === item.id && (bk.status === 'active' || bk.status === 'paid')) { bk.status = 'declined'; bk.closedAt = now(); }
        });
      }
      saveSoon();
      return ok(res, { item: itemOut(item) });
    }
    if (method === 'DELETE') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only delete your own listings.');
      db.items = db.items.filter(i => i.id !== item.id);
      db.bookings.forEach(bk => {
        if (bk.itemId === item.id && (bk.status === 'active' || bk.status === 'paid')) { bk.status = 'cancelled'; bk.closedAt = now(); }
      });
      saveSoon();
      return ok(res, { ok: true });
    }
  }

  /* ---- user profile summary ---- */
  if ((m = /^\/api\/users\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    const u = db.users.find(x => x.id === m[1]);
    if (!u) return fail(res, 404, 'User not found.');
    const listings = db.items.filter(i => i.sellerId === u.id);
    return ok(res, {
      user: publicUser(u),
      listings: listings.filter(i => i.status === 'available').length,
      sold: listings.filter(i => i.status === 'sold').length
    });
  }

  /* ---- profile update ---- */
  if (pathname === '/api/profile' && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    if (b.name) me.name = String(b.name).trim().slice(0, 60);
    if (typeof b.bio === 'string') me.bio = String(b.bio).trim().slice(0, 300);
    if (typeof b.phone === 'string') me.phone = String(b.phone).trim().slice(0, 25);
    if (b.avatar !== undefined) {
      try {
        me.avatar = b.avatar ? await saveDataUrl(b.avatar) : null;
      } catch (e) { return fail(res, 400, e.message); }
    }
    if (b.newPassword) {
      if (!verifyPassword(b.currentPassword || '', me.salt, me.hash)) return fail(res, 400, 'Your current password is incorrect.');
      if (String(b.newPassword).length < 6) return fail(res, 400, 'New password must be at least 6 characters.');
      const { salt, hash } = hashPassword(b.newPassword);
      me.salt = salt; me.hash = hash;
    }
    saveSoon();
    return ok(res, { user: publicUser(me, true) });
  }

  /* ---- messages ---- */
  if (pathname === '/api/messages/threads' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const map = {};
    for (const msg of db.messages) {
      if (msg.toId !== me.id && msg.fromId !== me.id) continue;
      const other = msg.toId === me.id ? msg.fromId : msg.toId;
      if (!map[other] || msg.createdAt > map[other].createdAt) map[other] = msg;
    }
    const threads = Object.entries(map).map(([otherId, last]) => {
      const u = db.users.find(x => x.id === otherId);
      return {
        userId: otherId,
        name: u ? u.name : 'Deleted user',
        avatar: u ? u.avatar : null,
        last,
        unread: db.messages.filter(x => x.fromId === otherId && x.toId === me.id && !x.read).length
      };
    }).sort((a, b) => b.last.createdAt - a.last.createdAt);
    return ok(res, { threads });
  }

  if (pathname === '/api/conversation' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const withId = query.get('with');
    const other = db.users.find(u => u.id === withId);
    if (!other) return fail(res, 404, 'User not found.');
    const convo = db.messages
      .filter(x => (x.fromId === me.id && x.toId === withId) || (x.fromId === withId && x.toId === me.id))
      .sort((a, b) => a.createdAt - b.createdAt);
    db.messages.forEach(x => { if (x.fromId === withId && x.toId === me.id) x.read = true; });
    saveSoon();
    return ok(res, { messages: convo, user: publicUser(other) });
  }

  if (pathname === '/api/messages' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const to = db.users.find(u => u.id === b.toId);
    if (!to) return fail(res, 404, 'That user no longer exists.');
    if (to.id === me.id) return fail(res, 400, 'You cannot message yourself.');
    const body = String(b.body || '').trim().slice(0, 800);
    if (!body) return fail(res, 400, 'Type a message first.');
    let itemId = null;
    if (b.itemId && db.items.some(i => i.id === b.itemId)) itemId = b.itemId;
    const msg = { id: uid('m'), fromId: me.id, toId: to.id, itemId, body, createdAt: now(), read: false };
    db.messages.push(msg);
    saveSoon();
    return ok(res, { message: msg });
  }

  /* ---- bookings (24-hour hold) ---- */
  if (pathname === '/api/bookings' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    expireStaleBookings();
    const out = db.bookings
      .filter(b => b.buyerId === me.id || b.sellerId === me.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(b => {
        const item = db.items.find(i => i.id === b.itemId);
        return {
          ...b,
          remaining: b.status === 'active' ? Math.max(0, b.expiresAt - now()) : 0,
          itemTitle: item ? item.title : 'Removed item',
          itemPhotos: item ? item.photos : [],
          paymentNote: item ? (item.paymentNote || '') : '',
          buyer: publicUser(db.users.find(u => u.id === b.buyerId)),
          seller: publicUser(db.users.find(u => u.id === b.sellerId))
        };
      });
    return ok(res, { bookings: out });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in to book an item.');
    expireStaleBookings();
    const b = await readBody(req);
    const item = db.items.find(i => i.id === b.itemId);
    if (!item) return fail(res, 404, 'Item not found.');
    if (item.sellerId === me.id) return fail(res, 400, 'This is your own listing.');
    if (item.status === 'sold') return fail(res, 400, 'Sorry, this item has already been sold.');
    if (item.status === 'booked') return fail(res, 400, 'This item is already booked by another student.');
    const seller = db.users.find(u => u.id === item.sellerId);
    if (!seller) return fail(res, 400, 'The seller is no longer on the market.');
    if (seller.suspended) return fail(res, 400, 'This seller is currently suspended — bookings are disabled.');
    if (db.bookings.some(bk => bk.itemId === item.id && bk.buyerId === me.id && bk.status === 'active')) {
      return fail(res, 409, 'You already have an active booking on this item.');
    }
    const commission = Math.round(item.price * item.commissionRate / 100);
    const booking = {
      id: uid('b'), itemId: item.id, buyerId: me.id, sellerId: item.sellerId,
      price: item.price, commissionRate: item.commissionRate, commission, total: item.price + commission,
      status: 'active', createdAt: now(), expiresAt: now() + BOOKING_MS, paidAt: null, closedAt: null
    };
    db.bookings.push(booking);
    item.status = 'booked';
    item.updatedAt = now();
    logVicx(me.id, me.email, 'booking_created', req); // VICX: booking trail
    saveSoon();
    return ok(res, { booking });
  }

  if ((m = /^\/api\/bookings\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    expireStaleBookings();
    const booking = db.bookings.find(b => b.id === m[1]);
    if (!booking) return fail(res, 404, 'Booking not found.');
    const isBuyer = booking.buyerId === me.id;
    const isSeller = booking.sellerId === me.id;
    if (!isBuyer && !isSeller && me.role !== 'admin') return fail(res, 403, 'Not your booking.');
    const action = (await readBody(req)).action;
    const item = db.items.find(i => i.id === booking.itemId);
    const caseOpen = db.fraudCases.some(c => c.bookingId === booking.id && (c.status === 'open' || c.status === 'reviewing'));
    if (action === 'paid' && isBuyer && booking.status === 'active') {
      // buyer's payment goes into ESCROW — the seller sees it but cannot withdraw it
      booking.status = 'paid';
      booking.paidAt = now();
    } else if (action === 'delivered' && isSeller && booking.status === 'paid' && !caseOpen) {
      booking.status = 'delivered';
      booking.deliveredAt = now();
    } else if (action === 'release' && isBuyer && (booking.status === 'paid' || booking.status === 'delivered') && !caseOpen) {
      // buyer confirmed receipt — escrow splits: seller gets the price, company gets the commission
      if (caseOpen) return fail(res, 400, 'This payment is frozen while a fraud case is open.');
      releaseEscrow(booking, 'buyer_confirmed');
      logVicx(booking.sellerId, null, 'escrow_released', req, 'Escrow released to seller for booking ' + booking.id + ' (₦' + booking.price + ') — buyer confirmed receipt');
    } else if (action === 'cancel' && isBuyer && (booking.status === 'active' || booking.status === 'paid')) {
      if (booking.status === 'paid') refundEscrow(booking, 'buyer cancelled before delivery');
      else { booking.status = 'cancelled'; booking.closedAt = now(); }
      if (item && item.status === 'booked') { item.status = 'available'; item.updatedAt = now(); }
    } else if (action === 'decline' && isSeller && booking.status === 'active') {
      booking.status = 'declined';
      booking.closedAt = now();
      if (item && item.status === 'booked') { item.status = 'available'; item.updatedAt = now(); }
    } else {
      return fail(res, 400, 'That action is not allowed for this booking.');
    }
    booking.updatedAt = now();
    saveSoon();
    return ok(res, { booking });
  }

  /* ---- fraud cases (paid but not delivered) ---- */
  if (pathname === '/api/fraud-cases' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const booking = db.bookings.find(x => x.id === b.bookingId);
    if (!booking) return fail(res, 404, 'Booking not found.');
    if (booking.buyerId !== me.id) return fail(res, 403, 'Only the buyer on this booking can open a case.');
    if (booking.status !== 'paid' && booking.status !== 'delivered') {
      return fail(res, 400, 'You can report a seller only while your payment is held in escrow (after recording payment).');
    }
    if (db.fraudCases.some(c => c.bookingId === booking.id && (c.status === 'open' || c.status === 'reviewing'))) {
      return fail(res, 409, 'A case is already open for this booking.');
    }
    const statement = String(b.statement || '').trim().slice(0, 1000);
    if (statement.length < 10) return fail(res, 400, 'Please describe what happened (at least 10 characters).');
    // ---- VICX evidence snapshot: survives even if the seller deletes their account ----
    const accused = db.users.find(u => u.id === booking.sellerId);
    const ev = db.vicx.filter(v => v.userId === booking.sellerId);
    const ips = [...new Set(ev.map(v => v.ip).filter(Boolean))];
    const ipMap = {};
    for (const v of db.vicx) { if (v.ip) (ipMap[v.ip] = ipMap[v.ip] || new Set()).add(v.userId); }
    const linked = new Set();
    ips.forEach(ip => (ipMap[ip] || new Set()).forEach(id => { if (id !== booking.sellerId) linked.add(id); }));
    const sellerMsgs = db.messages.filter(msg => msg.fromId === booking.sellerId && msg.toId === me.id);
    const item = db.items.find(i => i.id === booking.itemId);
    // locations for the evidence file: GPS (if voluntarily shared) + IP geolocations
    const ipLocs = {};
    ips.forEach(ip => { if (db.ipLocations[ip]) ipLocs[ip] = db.ipLocations[ip]; else lookupIp(ip).catch(() => {}); });
    const kase = {
      id: uid('fc'), bookingId: booking.id,
      reporterId: me.id, accusedId: booking.sellerId,
      itemId: booking.itemId, itemTitle: item ? item.title : 'Removed item',
      amount: booking.total, paidAt: booking.paidAt || booking.createdAt,
      statement, status: 'open', createdAt: now(), resolvedAt: null, resolution: null,
      evidence: {
        accusedName: accused ? accused.name : 'Deleted account',
        accusedEmail: accused ? accused.email : (ev.length ? ev[ev.length - 1].email : 'unknown'),
        accusedPhone: accused ? (accused.phone || '') : '',
        accusedSuspended: accused ? !!accused.suspended : 'account deleted',
        ips,
        ipLocations: ipLocs,
        gpsLocation: accused && accused.location ? accused.location : null,
        devices: [...new Set(ev.map(v => v.device).filter(Boolean))],
        deviceIds: [...new Set(ev.map(v => v.deviceId).filter(Boolean))],
        linkedAccounts: [...linked].map(id => { const x = db.users.find(y => y.id === id); return x ? x.name : 'Deleted user'; }),
        lastSellerMessageAt: sellerMsgs.length ? Math.max(...sellerMsgs.map(m => m.createdAt)) : null,
        messagesFromSeller: sellerMsgs.length,
        messagesFromBuyer: db.messages.filter(msg => msg.fromId === me.id && msg.toId === booking.sellerId).length
      }
    };
    db.fraudCases.push(kase);
    logVicx(me.id, me.email, 'fraud_reported', req, 'Case ' + kase.id + ': reported ' + kase.evidence.accusedName + ' for non-delivery of "' + kase.itemTitle + '"');
    saveSoon();
    return ok(res, { case: kase });
  }

  if (pathname === '/api/fraud-cases' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const cases = db.fraudCases
      .filter(c => c.reporterId === me.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    return ok(res, { cases });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = db.fraudCases.find(c => c.id === m[1]);
    if (!kase) return fail(res, 404, 'Case not found.');
    const action = (await readBody(req)).action;
    if (action === 'confirm_fraud') {
      kase.status = 'confirmed';
      kase.resolvedAt = now();
      kase.resolution = 'Confirmed fraud — devices/IPs blacklisted, seller suspended, escrow refunded to the buyer';
      // blacklist every device + IP the accused ever used
      for (const d of kase.evidence.deviceIds) {
        if (!db.blacklist.some(b => b.kind === 'device' && b.value === d)) {
          db.blacklist.push({ id: uid('bl'), kind: 'device', value: d, reason: 'Fraud case ' + kase.id, caseId: kase.id, at: now() });
        }
      }
      for (const ip of kase.evidence.ips) {
        if (!db.blacklist.some(b => b.kind === 'ip' && b.value === ip)) {
          db.blacklist.push({ id: uid('bl'), kind: 'ip', value: ip, reason: 'Fraud case ' + kase.id, caseId: kase.id, at: now() });
        }
      }
      // refund the buyer's escrow
      const booking = db.bookings.find(b => b.id === kase.bookingId);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) {
        refundEscrow(booking, 'fraud case ' + kase.id + ' confirmed');
        logVicx(booking.buyerId, null, 'escrow_refunded', req, 'Escrow refunded to buyer — case ' + kase.id);
      }
      // suspend the accused
      const accused = db.users.find(u => u.id === kase.accusedId);
      if (accused) {
        accused.suspended = true;
        accused.fraudFlag = true;
        logVicx(accused.id, accused.email, 'account_suspended', req, 'Confirmed fraud case ' + kase.id + ' — devices blacklisted');
      } else {
        logVicx(null, kase.evidence.accusedEmail, 'account_suspended', req, 'Fraud case ' + kase.id + ': account already deleted — devices remain blacklisted');
      }
    } else if (action === 'dismiss') {
      kase.status = 'dismissed';
      kase.resolvedAt = now();
      kase.resolution = 'Dismissed — no fraud established';
    } else if (action === 'resolve') {
      kase.status = 'resolved';
      kase.resolvedAt = now();
      kase.resolution = 'Resolved — item delivered; escrow released to the seller';
      const booking = db.bookings.find(b => b.id === kase.bookingId);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) {
        releaseEscrow(booking, 'case_resolved');
        logVicx(booking.sellerId, null, 'escrow_released', req, 'Escrow released after case resolved — booking ' + booking.id);
      }
    } else {
      return fail(res, 400, 'Unknown action.');
    }
    saveSoon();
    return ok(res, { case: kase });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    // full case file for the printable law-enforcement report (admins only)
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = db.fraudCases.find(c => c.id === m[1]);
    if (!kase) return fail(res, 404, 'Case not found.');
    const reporter = db.users.find(u => u.id === kase.reporterId);
    const accused = db.users.find(u => u.id === kase.accusedId);
    return ok(res, {
      case: kase,
      reporter: reporter ? publicUser(reporter, true) : { name: 'Deleted account', email: kase.evidence.accusedEmail ? '' : '' },
      accusedNow: accused ? publicUser(accused, true) : null,
      accusedNowLocation: accused && accused.location ? accused.location : null,
      ipLocations: kase.evidence.ips.reduce((acc, ip) => { if (db.ipLocations[ip]) acc[ip] = db.ipLocations[ip]; return acc; }, {})
    });
  }

  /* ---- admin: pay out or deny a withdrawal ---- */
  if ((m = /^\/api\/admin\/withdrawals\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const w = db.withdrawals.find(x => x.id === m[1]);
    if (!w) return fail(res, 404, 'Withdrawal not found.');
    const action = (await readBody(req)).action;
    if (action === 'mark_paid' && w.status === 'pending') {
      w.status = 'paid';
      w.paidAt = now();
      logVicx(w.userId, w.email, 'withdrawal_paid', req, 'Withdrawal of ₦' + w.amount + ' paid out by administrator');
    } else if (action === 'deny' && w.status === 'pending') {
      w.status = 'denied';
      const u = db.users.find(x => x.id === w.userId);
      if (u) { walletOf(u); u.walletBalance += w.amount; ledgerAdd(u, 'withdrawal_denied', w.amount, 'Withdrawal denied — amount returned to your wallet'); }
    } else {
      return fail(res, 400, 'That action is not allowed.');
    }
    saveSoon();
    return ok(res, { withdrawal: w });
  }

  /* ---- admin: suspend / restore a member ---- */
  if ((m = /^\/api\/admin\/users\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const u = db.users.find(x => x.id === m[1]);
    if (!u) return fail(res, 404, 'User not found.');
    const action = (await readBody(req)).action;
    if (action === 'suspend') {
      u.suspended = true;
      for (const t of Object.keys(db.sessions)) if (db.sessions[t].userId === u.id) delete db.sessions[t];
      logVicx(u.id, u.email, 'account_suspended', req, 'Suspended by administrator');
      saveSoon();
      return ok(res, { ok: true, suspended: true });
    } else if (action === 'restore') {
      u.suspended = false;
      logVicx(u.id, u.email, 'account_restored', req, 'Restored by administrator');
      saveSoon();
      return ok(res, { ok: true, suspended: false });
    }
    return fail(res, 400, 'Unknown action.');
  }

  /* ---- VICX anti-fraud tracking ---- */
  if (pathname === '/api/vicx/me' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const events = db.vicx
      .filter(v => v.userId === me.id)
      .sort((a, b) => b.at - a.at)
      .slice(0, 30);
    return ok(res, { events, phone: me.phone || '', tnc: me.tnc || null, location: me.location || null });
  }

  if (pathname === '/api/vicx/location' && method === 'POST') {
    // precise GPS location, shared voluntarily via the browser prompt (T&C 1.2)
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const lat = Number(b.lat), lon = Number(b.lon), accuracy = Number(b.accuracy) || 0;
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return fail(res, 400, 'Invalid location data.');
    }
    me.location = { lat, lon, accuracy: Math.round(accuracy), at: now() };
    logVicx(me.id, me.email, 'location_shared', req, 'Precise location shared: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + ' (±' + Math.round(accuracy) + 'm)');
    saveSoon();
    return ok(res, { location: me.location });
  }

  /* ---- wallet & withdrawals ---- */
  if (pathname === '/api/wallet' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    walletOf(me);
    const escrowIncoming = db.bookings
      .filter(b => b.sellerId === me.id && (b.status === 'paid' || b.status === 'delivered'))
      .reduce((s, b) => s + b.price, 0);
    return ok(res, {
      balance: me.walletBalance,
      ledger: (me.ledger || []).slice(0, 30),
      escrowIncoming,
      escrowHeldBookings: db.bookings
        .filter(b => b.sellerId === me.id && (b.status === 'paid' || b.status === 'delivered'))
        .map(b => ({ id: b.id, title: (db.items.find(i => i.id === b.itemId) || {}).title || 'Removed item', price: b.price, status: b.status })),
      withdrawals: db.withdrawals.filter(w => w.userId === me.id).sort((a, b) => b.requestedAt - a.requestedAt)
    });
  }

  if (pathname === '/api/wallet/withdraw' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    walletOf(me);
    const amount = money((await readBody(req)).amount);
    if (amount < 500) return fail(res, 400, 'Minimum withdrawal is ₦500.');
    if (amount > me.walletBalance) return fail(res, 400, 'You cannot withdraw more than your wallet balance.');
    me.walletBalance -= amount;
    ledgerAdd(me, 'withdrawal_requested', -amount, 'Withdrawal requested — the administrator will pay it out');
    const w = { id: uid('wd'), userId: me.id, userName: me.name, email: me.email, amount, status: 'pending', requestedAt: now(), paidAt: null };
    db.withdrawals.push(w);
    logVicx(me.id, me.email, 'withdrawal_requested', req, 'Withdrawal of ₦' + amount + ' requested');
    saveSoon();
    return ok(res, { withdrawal: w, balance: me.walletBalance });
  }

  if (pathname === '/api/vicx/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    // map every IP to the accounts seen from it (detects linked/duplicate accounts)
    const ipMap = {};
    for (const v of db.vicx) {
      if (!v.ip) continue;
      (ipMap[v.ip] = ipMap[v.ip] || new Set()).add(v.userId);
    }
    const users = db.users.map(u => {
      const ev = db.vicx.filter(v => v.userId === u.id);
      const ips = [...new Set(ev.map(v => v.ip).filter(Boolean))];
      const linked = new Set();
      ips.forEach(ip => (ipMap[ip] || new Set()).forEach(id => { if (id !== u.id) linked.add(id); }));
      const last = ev.length ? ev.reduce((a, b) => (a.at > b.at ? a : b)) : null;
      const first = ev.length ? ev.reduce((a, b) => (a.at < b.at ? a : b)) : null;
      return {
        id: u.id, name: u.name, email: u.email, phone: u.phone || '', avatar: u.avatar,
        role: u.role, createdAt: u.createdAt, tnc: u.tnc || null,
        suspended: !!u.suspended, flagged: !!u.flagged,
        walletBalance: walletOf(u).walletBalance,
        gpsLocation: u.location || null,
        ipLocations: ips.reduce((acc, ip) => { if (db.ipLocations[ip]) acc[ip] = db.ipLocations[ip]; return acc; }, {}),
        signupIp: first ? first.ip : null,
        lastIp: last ? last.ip : null,
        lastAt: last ? last.at : null,
        devices: [...new Set(ev.map(v => v.device))],
        deviceIds: [...new Set(ev.map(v => v.deviceId).filter(Boolean))],
        linked: [...linked].map(id => { const x = db.users.find(y => y.id === id); return x ? x.name : 'Deleted user'; }),
        failed: ev.filter(v => v.event === 'signin_failed').length,
        eventsCount: ev.length
      };
    });
    const events = db.vicx.slice().sort((a, b) => b.at - a.at).slice(0, 120).map(v => {
      const u = db.users.find(x => x.id === v.userId);
      return { ...v, userName: u ? u.name : (v.email || 'Unknown account') };
    });
    const cases = db.fraudCases.slice().sort((a, b) => b.createdAt - a.createdAt).map(c => ({
      ...c,
      reporterName: (db.users.find(x => x.id === c.reporterId) || { name: 'Deleted account' }).name
    }));
    return ok(res, {
      stats: {
        tracked: db.users.length,
        events: db.vicx.length,
        failed: db.vicx.filter(v => v.event === 'signin_failed').length,
        flagged: users.filter(u => u.linked.length > 0 || u.failed >= 3 || u.flagged || u.suspended).length,
        openCases: db.fraudCases.filter(c => c.status === 'open' || c.status === 'reviewing').length,
        blacklisted: db.blacklist.length
      },
      users, events, cases,
      adminDefaultPassword: adminUsesDefaultPassword(),
      blacklist: db.blacklist.slice().sort((a, b) => b.at - a.at),
      finance: {
        commissionBalance: companyWallet().commissionBalance,
        companyLedger: companyWallet().ledger.slice(0, 25),
        escrowHeld: escrowHeld(),
        withdrawals: db.withdrawals.slice().sort((a, b) => b.requestedAt - a.requestedAt)
      }
    });
  }

  /* ---- admin ---- */
  if (pathname === '/api/admin/settings' && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const rate = money(b.commissionRate);
    if (!(rate >= 0 && rate <= 50)) return fail(res, 400, 'Commission rate must be between 0 and 50 percent.');
    db.settings.commissionRate = rate;
    saveSoon();
    return ok(res, { commissionRate: rate });
  }

  if (pathname === '/api/admin/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    expireStaleBookings();
    const commissionEarned = db.bookings.filter(b => b.status === 'confirmed').reduce((s, b) => s + b.commission, 0);
    return ok(res, {
      stats: {
        users: db.users.length,
        items: db.items.length,
        available: db.items.filter(i => i.status === 'available').length,
        booked: db.items.filter(i => i.status === 'booked').length,
        sold: db.items.filter(i => i.status === 'sold').length,
        bookings: db.bookings.length,
        confirmed: db.bookings.filter(b => b.status === 'confirmed').length,
        commissionEarned
      },
      users: db.users.map(u => publicUser(u, true)),
      items: db.items.map(itemOut)
    });
  }

  return fail(res, 404, 'Unknown API route.');
}

/* ---------------- static files ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    // HTML always revalidates so name/branding updates appear instantly;
    // versioned assets (styles.css?v=2, app.js?v=2) can cache safely.
    const cache = ext === '.html' ? 'no-cache' : 'public, max-age=3600';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
    res.end(data);
  });
}

/* ---------------- server ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    securityHeaders(req, res);
    if (pathname.startsWith('/api/')) {
      const wait = rateLimit(req, pathname);
      if (wait) {
        res.setHeader('Retry-After', String(wait));
        return fail(res, 429, 'Too many requests. Please wait ' + wait + 's and try again.');
      }
      return await handleApi(req, res, pathname, url.searchParams);
    }
    if (pathname.startsWith('/uploads/')) {
      const safe = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
      const fp = path.join(ROOT, safe);
      if (!fp.startsWith(UP_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
      return serveFile(res, fp);
    }
    if (pathname === '/') return serveFile(res, path.join(PUB, 'index.html'));
    const fp = path.join(PUB, path.normalize(pathname).replace(/^(\.\.[\/\\])+/, ''));
    if (!fp.startsWith(PUB)) { res.writeHead(403); res.end('Forbidden'); return; }
    return serveFile(res, fp);
  } catch (e) {
    console.error('Server error:', e);
    if (e.message === 'too-large') return fail(res, 413, 'Upload too large — please use smaller photos.');
    fail(res, 500, 'Something went wrong on the server.');
  }
});

/* ---------------- first-run seed (users & settings) ---------------- */
function seedBase() {
  if (db.users.length) return;
  const mk = (name, email, password, role) => {
    const { salt, hash } = hashPassword(password);
    return { id: uid('u'), name, email, salt, hash, role, bio: '', phone: '', avatar: null, createdAt: now() };
  };
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    // production: single admin from environment, no demo accounts
    db.users.push(mk('Market Admin', String(process.env.ADMIN_EMAIL), String(process.env.ADMIN_PASSWORD), 'admin'));
    console.log('Seeded admin account from ADMIN_EMAIL environment variable.');
    return;
  }
  db.users.push(mk('Market Admin', 'admin@cri.ng', 'admin1234', 'admin'));
  db.users.push(mk('Ada Obi', 'ada@cri.ng', 'demo1234', 'user'));
  db.users.push(mk('Tunde Bello', 'tunde@cri.ng', 'demo1234', 'user'));
  console.log('Seeded base accounts (admin@cri.ng / ada@cri.ng / tunde@cri.ng).');
}

loadDb();
seedBase();
saveDb();
fsp.mkdir(UP_DIR, { recursive: true }).catch(() => {});
backupDb('boot');
setInterval(() => backupDb('daily'), 24 * 3600e3).unref();
if (adminUsesDefaultPassword()) {
  console.warn('!! SECURITY WARNING: the admin account still uses the default password.');
  console.warn('!! Change it in Admin -> Settings before going live, or set ADMIN_EMAIL/ADMIN_PASSWORD env vars.');
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CRI Campus Thrift Hub running at http://localhost:${PORT}`);
});

// flush pending writes on shutdown so no data is lost on restarts
process.on('SIGTERM', () => { try { saveDb(); } catch (e) {} process.exit(0); });
process.on('SIGINT', () => { try { saveDb(); } catch (e) {} process.exit(0); });
