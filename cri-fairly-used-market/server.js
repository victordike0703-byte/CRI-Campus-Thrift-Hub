#!/usr/bin/env node
/* ============================================================
   CRI CAMPUS THRIFT HUB
   A student marketplace by CRI — Classic Resource Innovation Ltd.
   Node.js server with Supabase PostgreSQL backend:
   - Supabase database (profiles, items, bookings, escrow, VICX, fraud cases, etc.)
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
const { sb, TABLES } = require('./supabase');

// Load .env file (for local development; Render uses its own env vars)
try {
  const envPath = path.join(ROOT, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    for (const line of envContent.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim();
        const value = trimmed.slice(eq + 1).trim();
        if (!process.env[key]) process.env[key] = value;
      }
    }
  }
} catch (e) { /* .env not critical on Render */ }

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const UP_DIR = path.join(ROOT, 'uploads');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
// DB_PATH no longer used — data lives in Supabase PostgreSQL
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

/* ---------------- database (Supabase) ---------------- */
// All data now lives in Supabase PostgreSQL. The old in-memory `db` object
// is gone — every read/write goes through the sb client in supabase.js.
// Helper: convert Supabase snake_case rows to camelCase for internal use.
function toCamel(obj) {
  if (Array.isArray(obj)) return obj.map(toCamel);
  if (obj !== null && typeof obj === 'object' && !Buffer.isBuffer(obj)) {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), toCamel(v)])
    );
  }
  return obj;
}

async function dbFind(table, filter = '', select = '*') {
  const rows = await sb.select(table, select + (filter ? `&${filter}` : ''));
  return toCamel(rows || []);
}

async function dbFindOne(table, filter, select = '*') {
  const rows = await sb.select(table, select + `&${filter}&limit=1`);
  const arr = toCamel(rows || []);
  return arr[0] || null;
}

async function dbInsert(table, body) {
  const rows = await sb.insert(table, body);
  return toCamel(rows || []);
}

async function dbUpdate(table, filter, body) {
  const rows = await sb.update(table, filter, body);
  return toCamel(rows || []);
}

async function dbDelete(table, filter) {
  await sb.delete(table, filter);
}

async function dbUpsert(table, body) {
  const rows = await sb.insert(table, body); // Supabase REST POST with Prefer: resolution=merge-duplicates via upsert header handled by client
  return toCamel(rows || []);
}

function saveSoon() {
  // Supabase writes are immediate — kept for API compatibility.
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
async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await dbInsert(TABLES.sessions, { token, profileId: userId, createdAt: new Date(now()).toISOString() });
  // prune old sessions
  const cutoff = new Date(now() - SESSION_DAYS * 864e5).toISOString();
  await dbDelete(TABLES.sessions, `createdAt=lt.${cutoff}`);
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
async function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = await dbFindOne(TABLES.sessions, `token=eq.${token}`);
  if (!s) return null;
  const u = await dbFindOne(TABLES.profiles, `id=eq.${s.profileId}`);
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

async function adminUsesDefaultPassword() {
  const a = await dbFindOne(TABLES.profiles, `role=eq.admin`);
  return !!(a && verifyPassword('admin1234', a.salt, a.hash));
}
async function backupDb(reason) {
  // Supabase is continuously backed up by the platform — kept for API compatibility.
  console.log('Backup skipped (Supabase handles persistence): ' + reason);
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
  // Upload to Supabase Storage (item-photos bucket) so photos survive restarts
  const contentType = m[1];
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/item-photos/${name}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': contentType,
      'x-upsert': 'true'
    },
    body: buf
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error('Photo upload failed: ' + errText.slice(0, 200));
  }
  // Return the public Supabase Storage URL
  return `${SUPABASE_URL}/storage/v1/object/public/item-photos/${name}`;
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
async function logVicx(userId, email, event, req, note) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 250);
  const ip = clientIp(req);
  await dbInsert(TABLES.vicxEvents, {
    id: uid('vx'), profileId: userId, email, event,
    ip, userAgent: ua, device: parseDevice(ua),
    deviceId: deviceId(req),
    note: note ? String(note).slice(0, 220) : null,
    at: new Date(now()).toISOString()
  });
  // resolve the IP's location in the background (cached) for fraud investigations
  if (event === 'signup' || event === 'signin') lookupIp(ip).catch(() => {});
}
async function blacklistHits(req) {
  // does this device or IP appear on the fraud blacklist?
  const dev = deviceId(req);
  const ip = clientIp(req);
  const devHits = dev ? await dbFind(TABLES.blacklist, `kind=eq.device&value=eq.${encodeURIComponent(dev)}`) : [];
  const ipHits = await dbFind(TABLES.blacklist, `kind=eq.ip&value=eq.${encodeURIComponent(ip)}`);
  return [...devHits, ...ipHits];
}

/* ---------------- IP geolocation (for fraud investigations) ---------------- */
function isPrivateIp(ip) {
  return !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|localhost|unknown)/i.test(ip);
}
async function lookupIp(ip) {
  // resolves an IP to city/region/country/ISP, cached in the database
  if (isPrivateIp(ip)) return null;
  const existing = await dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`);
  if (existing) return existing;
  let loc = null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4500);
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip), { signal: ctrl.signal });
    clearTimeout(t);
    const j = await r.json();
    if (j && j.success !== false && (j.city || j.country)) {
      loc = {
        ip, city: j.city || '', region: j.region || '', country: j.country || '',
        isp: (j.connection && j.connection.isp) || '', lat: j.latitude || null, lon: j.longitude || null,
        updatedAt: new Date(now()).toISOString()
      };
    }
  } catch (e) {}
  if (!loc) {
    try {
      const r2 = await fetch('http://ip-api.com/json/' + encodeURIComponent(ip) + '?fields=status,city,regionName,country,isp,lat,lon');
      const j2 = await r2.json();
      if (j2 && j2.status !== 'fail') {
        loc = {
          ip, city: j2.city || '', region: j2.regionName || '', country: j2.country || '',
          isp: j2.isp || '', lat: j2.lat || null, lon: j2.lon || null,
          updatedAt: new Date(now()).toISOString()
        };
      }
    } catch (e) {}
  }
  if (loc) {
    await dbUpsert(TABLES.ipLocations, loc);
  }
  return loc;
}

/* ---------------- wallets & escrow ledger ---------------- */
async function walletOf(profileId) {
  const u = await dbFindOne(TABLES.profiles, `id=eq.${profileId}`);
  if (!u) return null;
  return {
    id: u.id,
    walletBalance: u.walletBalance || 0
  };
}
async function companyWallet() {
  const s = await dbFindOne(TABLES.settings, `key=eq.company_wallet`);
  if (!s) {
    await dbInsert(TABLES.settings, { key: 'company_wallet', value: { commissionBalance: 0, ledger: [] } });
    return { commissionBalance: 0, ledger: [] };
  }
  return s.value || { commissionBalance: 0, ledger: [] };
}
async function ledgerAdd(profileId, type, amount, note) {
  await dbInsert(TABLES.walletLedger, {
    id: uid('lg'), profileId, type, amount,
    note: String(note || '').slice(0, 140),
    createdAt: new Date(now()).toISOString()
  });
  // update profile wallet balance
  const u = await dbFindOne(TABLES.profiles, `id=eq.${profileId}`);
  if (u) {
    const newBalance = (u.walletBalance || 0) + amount;
    await dbUpdate(TABLES.profiles, `id=eq.${profileId}`, { walletBalance: newBalance, updatedAt: new Date(now()).toISOString() });
  }
}
async function companyLedgerAdd(type, amount, note) {
  // company ledger stored in settings table
  const c = await companyWallet();
  const ledger = c.ledger || [];
  ledger.unshift({ id: uid('cl'), type, amount, note: String(note || '').slice(0, 140), createdAt: new Date(now()).toISOString() });
  if (ledger.length > 80) ledger.length = 80;
  const commissionBalance = (c.commissionBalance || 0) + amount;
  await dbUpdate(TABLES.settings, `key=eq.company_wallet`, {
    value: { commissionBalance, ledger },
    updatedAt: new Date(now()).toISOString()
  });
}
async function escrowHeld() {
  // total value currently held in escrow (paid or delivered, not yet released/refunded)
  const rows = await dbFind(TABLES.bookings, `status=in.(paid,delivered)`, 'total');
  return (rows || []).reduce((s, b) => s + (b.total || 0), 0);
}
async function releaseEscrow(bookingId, how) {
  const booking = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!booking) return;
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, {
    status: 'released',
    releasedAt: new Date(now()).toISOString(),
    updatedAt: new Date(now()).toISOString(),
    releaseMethod: how // 'buyer_confirmed' | 'auto' | 'case_resolved'
  });
  if (booking.sellerId) {
    await ledgerAdd(booking.sellerId, 'escrow_release', booking.price, 'Escrow released — ' + (how === 'buyer_confirmed' ? 'buyer confirmed receipt' : how === 'auto' ? 'auto-released after delivery window' : 'case resolved'));
  }
  const c = await companyWallet();
  await companyLedgerAdd('commission', booking.commission, 'Sale completed — ' + bookingId);
  await dbUpdate(TABLES.items, `id=eq.${booking.itemId}`, { status: 'sold', updatedAt: new Date(now()).toISOString() });
}
async function refundEscrow(bookingId, why) {
  const booking = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!booking) return;
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, {
    status: 'refunded',
    updatedAt: new Date(now()).toISOString(),
    refundReason: why || 'fraud case'
  });
  if (booking.buyerId) {
    await ledgerAdd(booking.buyerId, 'escrow_refund', booking.total, 'Escrow refunded to you — ' + (why || 'fraud case'));
  }
}

/* ---------------- booking expiry (24-hour rule) ----------------
   Bookings that pass their 24-hour payment window without payment
   are released lazily: the item becomes available to everyone else. */
const BOOKING_MS = 24 * 3600 * 1000;
async function expireStaleBookings() {
  let changed = false;
  const nowIso = new Date(now()).toISOString();
  const activeBookings = await dbFind(TABLES.bookings, `status=eq.active&expiresAt=lte.${nowIso}`);
  for (const bk of (activeBookings || [])) {
    await dbUpdate(TABLES.bookings, `id=eq.${bk.id}`, {
      status: 'expired',
      closedAt: new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString()
    });
    const item = await dbFindOne(TABLES.items, `id=eq.${bk.itemId}`);
    if (item && item.status === 'booked') {
      await dbUpdate(TABLES.items, `id=eq.${bk.itemId}`, {
        status: 'available',
        updatedAt: new Date(now()).toISOString()
      });
    }
    changed = true;
  }
  // 24-hour delivery rule: if the buyer recorded payment but the seller hasn't
  // marked delivered within 24h, flag the booking as overdue.
  const paidBookings = await dbFind(TABLES.bookings, `status=eq.paid&deliveryDeadline=lt.${nowIso}`);
  for (const bk of (paidBookings || [])) {
    if (bk.status !== 'delivered') {
      await dbUpdate(TABLES.bookings, `id=eq.${bk.id}`, {
        status: 'overdue',
        overdueAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString()
      });
      changed = true;
    }
  }
  // escrow auto-release: if the seller marked the item delivered and the buyer has
  // been silent for 72h, release the funds (standard escrow protection)
  const cutoff = new Date(now() - ESCROW_AUTO_RELEASE_MS).toISOString();
  const deliveredBookings = await dbFind(TABLES.bookings, `status=eq.delivered&deliveredAt=lte.${cutoff}`);
  for (const bk of (deliveredBookings || [])) {
    await releaseEscrow(bk.id, 'auto');
    changed = true;
  }
  return changed;
}

/* ---------------- public shapes ---------------- */
async function publicUser(u, full) {
  if (!u) return null;
  const base = { id: u.id, name: u.name, avatar: u.avatar || null, createdAt: u.createdAt, role: u.role || 'user' };
  if (full) { base.email = u.email; base.bio = u.bio || ''; base.phone = u.phone || ''; }
  return base;
}
async function itemOut(it) {
  const seller = await dbFindOne(TABLES.profiles, `id=eq.${it.sellerId}`);
  const commission = Math.round(it.price * it.commissionRate / 100);
  const booking = it.status === 'booked'
    ? await dbFindOne(TABLES.bookings, `itemId=eq.${it.id}&status=in.(active,paid)`) : null;
  return {
    ...it,
    commission,
    total: it.price + commission,
    seller: await publicUser(seller),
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
    const existing = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
    if (existing) return fail(res, 409, 'An account with this email already exists. Try signing in.');
    const { salt, hash } = hashPassword(password);
    const deletedBefore = await dbFindOne(TABLES.deletedAccounts, `email=eq.${encodeURIComponent(email)}`);
    const hits = await blacklistHits(req);
    const nowIso = new Date(now()).toISOString();
    const inserted = await dbInsert(TABLES.profiles, {
      id: uid('u'), name, email, salt, hash, role: 'user', bio: '', phone: '', avatar: null,
      tncVersion: TNC_VERSION, tncAgreedAt: nowIso,
      flagged: deletedBefore || hits.length > 0, // VICX: watch this account
      walletBalance: 0, location: null,
      createdAt: nowIso,
      updatedAt: nowIso
    });
    const user = inserted[0];
    await logVicx(user.id, email, 'signup', req); // VICX: first sighting — IP, device, phone
    if (deletedBefore || hits.length) {
      await logVicx(user.id, email, 'vicx_alert', req,
        'New account requires review: ' +
        (deletedBefore ? 'this email deleted an account before; ' : '') +
        (hits.map(h => h.kind + ' (' + h.reason + ')').join('; ') || 'no blacklist match'));
    }
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return ok(res, { user: await publicUser(user, true) });
  }

  if (pathname === '/api/auth/signin' && method === 'POST') {
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    const user = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
    if (user && user.suspended) {
      await logVicx(user.id, user.email, 'vicx_alert', req, 'Suspended account attempted to sign in.');
      return fail(res, 403, 'This account has been suspended. Contact the market administrator.');
    }
    if (user && user.lockUntil && new Date(user.lockUntil) > new Date(now())) {
      const mins = Math.ceil((new Date(user.lockUntil) - new Date(now())) / 60000);
      return fail(res, 429, 'Too many failed attempts. This account is locked for ' + mins + ' more minute' + (mins === 1 ? '' : 's') + '.');
    }
    if (!user || !verifyPassword(b.password, user.salt, user.hash)) {
      if (user) {
        const failCount = (user.failCount || 0) + 1;
        const update = { failCount, updatedAt: new Date(now()).toISOString() };
        if (failCount >= 8) {
          update.lockUntil = new Date(now() + 15 * 60e3).toISOString();
          update.failCount = 0;
        }
        await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, update);
        await logVicx(user.id, user.email, 'signin_failed', req); // VICX: fraud signal
      }
      return fail(res, 401, 'Wrong email or password.');
    }
    await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, { failCount: 0, lockUntil: null, updatedAt: new Date(now()).toISOString() });
    await logVicx(user.id, user.email, 'signin', req); // VICX: sign-in trail
    const hits = await blacklistHits(req);
    if (hits.length) {
      await logVicx(user.id, user.email, 'vicx_alert', req,
        'Blacklisted device/IP signed in: ' + hits.map(h => h.kind + ' (' + h.reason + ')').join('; '));
    }
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return ok(res, { user: await publicUser(user, true) });
  }

  if (pathname === '/api/auth/signout' && method === 'POST') {
    if (me) await logVicx(me.id, me.email, 'signout', req); // VICX: sign-out trail
    const token = parseCookies(req)[COOKIE];
    if (token) await dbDelete(TABLES.sessions, `token=eq.${token}`);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  /* ---- account deletion (VICX records survive, per T&C 1.1) ---- */
  if (pathname === '/api/account/delete' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    if (!verifyPassword(b.password || '', me.salt, me.hash)) return fail(res, 400, 'Your password is incorrect.');
    // VICX keeps the fingerprint trail (IP, device, phone) — deletion does not erase it
    await logVicx(me.id, me.email, 'account_deleted', req, 'Self-deleted account: ' + me.name);
    await dbInsert(TABLES.deletedAccounts, { email: me.email, name: me.name, deletedAt: new Date(now()).toISOString() });
    // cancel active/paid bookings for this user
    const userBookings = await dbFind(TABLES.bookings, `status=in.(active,paid)&or(buyerId=eq.${me.id},sellerId=eq.${me.id})`);
    for (const bk of (userBookings || [])) {
      await dbUpdate(TABLES.bookings, `id=eq.${bk.id}`, { status: 'cancelled', closedAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() });
    }
    // delete items owned by this user
    await dbDelete(TABLES.items, `sellerId=eq.${me.id}`);
    // delete sessions for this user
    await dbDelete(TABLES.sessions, `profileId=eq.${me.id}`);
    // delete the profile
    await dbDelete(TABLES.profiles, `id=eq.${me.id}`);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    return ok(res, { user: publicUser(me, true), admin: !!(me && me.role === 'admin') });
  }

  /* ---- settings & stats (public) ---- */
  if (pathname === '/api/settings' && method === 'GET') {
    const s = await dbFindOne(TABLES.settings, `key=eq.commission_rate`);
    return ok(res, {
      commissionRate: s ? s.value.rate : 10,
      categories: CATEGORIES,
      conditions: CONDITIONS
    });
  }
  if (pathname === '/api/stats' && method === 'GET') {
    await expireStaleBookings();
    const available = await dbFind(TABLES.items, `status=eq.available`);
    const booked = await dbFind(TABLES.items, `status=eq.booked`);
    const students = await dbFind(TABLES.profiles, `role=eq.user`);
    const sold = await dbFind(TABLES.items, `status=eq.sold`);
    const s = await dbFindOne(TABLES.settings, `key=eq.commission_rate`);
    return ok(res, {
      items: (available || []).length,
      booked: (booked || []).length,
      students: (students || []).length,
      sold: (sold || []).length,
      commissionRate: s ? s.value.rate : 10
    });
  }

  /* ---- items ---- */
  if (pathname === '/api/items' && method === 'GET') {
    await expireStaleBookings();
    const featured = query.get('featured');
    if (!me && !featured) return fail(res, 401, 'Please sign in to browse the market.');
    let filter = `status=eq.available`;
    if (featured) {
      const rows = await dbFind(TABLES.items, `status=eq.available&order=created_at.desc&limit=${Number(featured) || 6}`);
      return ok(res, { items: await Promise.all((rows || []).map(itemOut)) });
    }
    const search = (query.get('search') || '').toLowerCase().trim();
    const category = query.get('category') || '';
    const condition = query.get('condition') || '';
    const sellerId = query.get('seller') || '';
    const mine = query.get('mine') === '1';
    const sort = query.get('sort') || 'newest';
    const includeSold = query.get('includeSold') === '1';
    if (mine && me) filter += `&sellerId=eq.${me.id}`;
    if (sellerId) filter += `&sellerId=eq.${sellerId}`;
    if (!includeSold) filter += `&status=neq.sold`;
    else if (!mine && !sellerId) filter += `&status=eq.available`;
    if (search) filter += `&title=ilike.%${encodeURIComponent(search)}%`;
    if (category && category !== 'All') filter += `&category=eq.${encodeURIComponent(category)}`;
    if (condition && condition !== 'All') filter += `&condition=eq.${encodeURIComponent(condition)}`;
    let order = 'order=created_at.desc';
    if (sort === 'price-asc') order = 'order=price.asc';
    else if (sort === 'price-desc') order = 'order=price.desc';
    const rows = await dbFind(TABLES.items, filter + '&' + order);
    return ok(res, { items: await Promise.all((rows || []).map(itemOut)) });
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
    const s = await dbFindOne(TABLES.settings, `key=eq.commission_rate`);
    const commissionRate = s ? s.value.rate : 10;
    const nowIso = new Date(now()).toISOString();
    const inserted = await dbInsert(TABLES.items, {
      id: uid('it'), sellerId: me.id, title, description, category, condition,
      price, commissionRate, photos: saved,
      paymentNote, status: 'available',
      createdAt: nowIso,
      updatedAt: nowIso
    });
    const item = inserted[0];
    await logVicx(me.id, me.email, 'item_created', req); // VICX: who listed what, from where
    return ok(res, { item: await itemOut(item) });
  }

  let m;
  if ((m = /^\/api\/items\/([\w-]+)$/.exec(pathname))) {
    const item = await dbFindOne(TABLES.items, `id=eq.${m[1]}`);
    if (!item) return fail(res, 404, 'Item not found — it may have been removed.');
    if (method === 'GET') {
      if (!me) return fail(res, 401, 'Please sign in to view items.');
      await expireStaleBookings();
      const out = await itemOut(item);
      const seller = await dbFindOne(TABLES.profiles, `id=eq.${item.sellerId}`);
      if (seller) {
        const isSeller = me.id === seller.id;
        const paidByMe = await dbFindOne(TABLES.bookings, `itemId=eq.${item.id}&status=eq.paid&buyerId=eq.${me.id}`);
        // Contact details stay hidden until the buyer has recorded payment (escrow held).
        if (isSeller || (paidByMe && item.status === 'booked')) {
          out.seller = { ...out.seller, phone: seller.phone || '' };
        } else {
          out.seller = { ...out.seller, phone: null };
        }
      }
      if (item.status === 'booked') {
        const bk = await dbFindOne(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`);
        if (bk) {
          const buyerName = (me && (me.id === bk.sellerId || me.id === bk.buyerId))
            ? (await dbFindOne(TABLES.profiles, `id=eq.${bk.buyerId}`) || { name: 'Student' }).name
            : null;
          out.booking = {
            id: bk.id,
            status: bk.status,
            expiresAt: bk.expiresAt,
            paidAt: bk.paidAt,
            isMine: !!(me && bk.buyerId === me.id),
            isSeller: !!(me && bk.sellerId === me.id),
            buyerName
          };
        }
      }
      return ok(res, { item: out });
    }
    if (method === 'PATCH') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only edit your own listings.');
      const b = await readBody(req);
      const update = {};
      if (b.price != null) {
        const price = money(b.price);
        if (price < 100) return fail(res, 400, 'Enter a price of at least ₦100.');
        update.price = price;
      }
      if (b.status === 'sold' || b.status === 'available') update.status = b.status;
      if (b.title) update.title = String(b.title).trim().slice(0, 90);
      if (typeof b.description === 'string') update.description = String(b.description).trim().slice(0, 1500);
      update.updatedAt = new Date(now()).toISOString();
      await dbUpdate(TABLES.items, `id=eq.${item.id}`, update);
      if (update.status === 'sold') {
        const activeBookings = await dbFind(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`);
        for (const bk of (activeBookings || [])) {
          await dbUpdate(TABLES.bookings, `id=eq.${bk.id}`, { status: 'declined', closedAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() });
        }
      }
      return ok(res, { item: await itemOut(await dbFindOne(TABLES.items, `id=eq.${item.id}`)) });
    }
    if (method === 'DELETE') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only delete your own listings.');
      await dbDelete(TABLES.items, `id=eq.${item.id}`);
      const itemBookings = await dbFind(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`);
      for (const bk of (itemBookings || [])) {
        await dbUpdate(TABLES.bookings, `id=eq.${bk.id}`, { status: 'cancelled', closedAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() });
      }
      return ok(res, { ok: true });
    }
  }

  /* ---- user profile summary ---- */
  if ((m = /^\/api\/users\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    const listings = await dbFind(TABLES.items, `sellerId=eq.${u.id}&status=eq.available`);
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
    const update = {};
    if (b.name) update.name = String(b.name).trim().slice(0, 60);
    if (typeof b.bio === 'string') update.bio = String(b.bio).trim().slice(0, 300);
    if (typeof b.phone === 'string') update.phone = String(b.phone).trim().slice(0, 25);
    if (b.avatar !== undefined) {
      try {
        update.avatar = b.avatar ? await saveDataUrl(b.avatar) : null;
      } catch (e) { return fail(res, 400, e.message); }
    }
    if (b.newPassword) {
      if (!verifyPassword(b.currentPassword || '', me.salt, me.hash)) return fail(res, 400, 'Your current password is incorrect.');
      if (String(b.newPassword).length < 6) return fail(res, 400, 'New password must be at least 6 characters.');
      const { salt, hash } = hashPassword(b.newPassword);
      update.salt = salt;
      update.hash = hash;
    }
    update.updatedAt = new Date(now()).toISOString();
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, update);
    const updated = await dbFindOne(TABLES.profiles, `id=eq.${me.id}`);
    return ok(res, { user: await publicUser(updated, true) });
  }

  /* ---- messages ---- */
  if (pathname === '/api/messages/threads' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const rows = await dbFind(TABLES.messages, `or(fromId=eq.${me.id},toId=eq.${me.id})&order=created_at.desc`);
    const map = {};
    for (const msg of (rows || [])) {
      const other = msg.toId === me.id ? msg.fromId : msg.toId;
      if (!map[other] || new Date(msg.createdAt) > new Date(map[other].createdAt)) map[other] = msg;
    }
    const threads = await Promise.all(Object.entries(map).map(async ([otherId, last]) => {
      const u = await dbFindOne(TABLES.profiles, `id=eq.${otherId}`);
      const unreadRows = await dbFind(TABLES.messages, `fromId=eq.${otherId}&toId=eq.${me.id}&read=eq.false`);
      return {
        userId: otherId,
        name: u ? u.name : 'Deleted user',
        avatar: u ? u.avatar : null,
        last,
        unread: (unreadRows || []).length
      };
    }));
    threads.sort((a, b) => new Date(b.last.createdAt).getTime() - new Date(a.last.createdAt).getTime());
    return ok(res, { threads });
  }

  if (pathname === '/api/conversation' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const withId = query.get('with');
    const other = await dbFindOne(TABLES.profiles, `id=eq.${withId}`);
    if (!other) return fail(res, 404, 'User not found.');
    const convo = await dbFind(TABLES.messages, `or(and(fromId=eq.${me.id},toId=eq.${withId}),and(fromId=eq.${withId},toId=eq.${me.id}))&order=created_at.asc`);
    await dbUpdate(TABLES.messages, `fromId=eq.${withId}&toId=eq.${me.id}&read=eq.false`, { read: true });
    return ok(res, { messages: convo, user: await publicUser(other) });
  }

  if (pathname === '/api/messages' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const to = await dbFindOne(TABLES.profiles, `id=eq.${b.toId}`);
    if (!to) return fail(res, 404, 'That user no longer exists.');
    if (to.id === me.id) return fail(res, 400, 'You cannot message yourself.');
    const body = String(b.body || '').trim().slice(0, 800);
    if (!body) return fail(res, 400, 'Type a message first.');
    let itemId = null;
    if (b.itemId) {
      const itemExists = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      if (itemExists) itemId = b.itemId;
    }
    const nowIso = new Date(now()).toISOString();
    const inserted = await dbInsert(TABLES.messages, {
      id: uid('m'), fromId: me.id, toId: to.id, itemId, body,
      createdAt: nowIso,
      read: false
    });
    return ok(res, { message: inserted[0] });
  }

  /* ---- bookings (24-hour hold) ---- */
  if (pathname === '/api/bookings' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    await expireStaleBookings();
    const rows = await dbFind(TABLES.bookings, `or(buyerId=eq.${me.id},sellerId=eq.${me.id})&order=created_at.desc`);
    const out = await Promise.all((rows || []).map(async (b) => {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      const buyer = await dbFindOne(TABLES.profiles, `id=eq.${b.buyerId}`);
      const seller = await dbFindOne(TABLES.profiles, `id=eq.${b.sellerId}`);
      return {
        ...b,
        remaining: b.status === 'active' ? Math.max(0, new Date(b.expiresAt).getTime() - now()) : 0,
        deliveryDetails: b.deliveryDetails || null,
        deliveryDeadline: b.deliveryDeadline || null,
        overdue: b.status === 'overdue',
        itemTitle: item ? item.title : 'Removed item',
        itemPhotos: item ? item.photos : [],
        paymentNote: item ? (item.paymentNote || '') : '',
        buyer: await publicUser(buyer),
        seller: await publicUser(seller)
      };
    }));
    return ok(res, { bookings: out });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in to book an item.');
    await expireStaleBookings();
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    if (!item) return fail(res, 404, 'Item not found.');
    if (item.sellerId === me.id) return fail(res, 400, 'This is your own listing.');
    if (item.status === 'sold') return fail(res, 400, 'Sorry, this item has already been sold.');
    if (item.status === 'booked') return fail(res, 400, 'This item is already booked by another student.');
    const seller = await dbFindOne(TABLES.profiles, `id=eq.${item.sellerId}`);
    if (!seller) return fail(res, 400, 'The seller is no longer on the market.');
    if (seller.suspended) return fail(res, 400, 'This seller is currently suspended — bookings are disabled.');
    const existingBooking = await dbFindOne(TABLES.bookings, `itemId=eq.${item.id}&buyerId=eq.${me.id}&status=eq.active`);
    if (existingBooking) {
      return fail(res, 409, 'You already have an active booking on this item.');
    }
    const commission = Math.round(item.price * item.commissionRate / 100);
    const nowIso = new Date(now()).toISOString();
    const expiresAt = new Date(now() + BOOKING_MS).toISOString();
    const inserted = await dbInsert(TABLES.bookings, {
      id: uid('b'), itemId: item.id, buyerId: me.id, sellerId: item.sellerId,
      price: item.price, commissionRate: item.commissionRate, commission, total: item.price + commission,
      status: 'active', createdAt: nowIso, expiresAt, paidAt: null, closedAt: null
    });
    await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'booked', updatedAt: nowIso });
    await logVicx(me.id, me.email, 'booking_created', req); // VICX: booking trail
    return ok(res, { booking: inserted[0] });
  }

  if ((m = /^\/api\/bookings\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    await expireStaleBookings();
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${m[1]}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    const isBuyer = booking.buyerId === me.id;
    const isSeller = booking.sellerId === me.id;
    if (!isBuyer && !isSeller && me.role !== 'admin') return fail(res, 403, 'Not your booking.');
    const body = await readBody(req);
    const action = body.action;
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    const caseOpen = await dbFindOne(TABLES.fraudCases, `bookingId=eq.${booking.id}&status=in.(open,reviewing)`);
    if (action === 'paid' && isBuyer && booking.status === 'active') {
      // buyer's payment goes into ESCROW — the seller sees it but cannot withdraw it
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'paid',
        paidAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString()
      });
    } else if (action === 'delivered' && isSeller && booking.status === 'paid' && !caseOpen) {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'delivered',
        deliveredAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString()
      });
    } else if (action === 'release' && isBuyer && (booking.status === 'paid' || booking.status === 'delivered') && !caseOpen) {
      if (caseOpen) return fail(res, 400, 'This payment is frozen while a fraud case is open.');
      await releaseEscrow(booking.id, 'buyer_confirmed');
      await logVicx(booking.sellerId, null, 'escrow_released', req, 'Escrow released to seller for booking ' + booking.id + ' (₦' + booking.price + ') — buyer confirmed receipt');
    } else if (action === 'cancel' && isBuyer && (booking.status === 'active' || booking.status === 'paid')) {
      if (booking.status === 'paid') await refundEscrow(booking.id, 'buyer cancelled before delivery');
      else {
        await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
          status: 'cancelled',
          closedAt: new Date(now()).toISOString(),
          updatedAt: new Date(now()).toISOString()
        });
      }
      if (item && item.status === 'booked') {
        await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date(now()).toISOString() });
      }
    } else if (action === 'decline' && isSeller && booking.status === 'active') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'declined',
        closedAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString()
      });
      if (item && item.status === 'booked') {
        await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date(now()).toISOString() });
      }
    } else if (action === 'provide_delivery_details' && isSeller && booking.status === 'paid') {
      const phone = String(body.phone || '').trim().slice(0, 25);
      const time = String(body.time || '').trim().slice(0, 80);
      const location = String(body.location || '').trim().slice(0, 200);
      if (!phone || !time || !location) {
        return fail(res, 400, 'Please provide phone, delivery time, and location.');
      }
      const nowIso = new Date(now()).toISOString();
      const update = {
        deliveryDetails: { phone, time, location, providedAt: nowIso },
        updatedAt: nowIso
      };
      if (!booking.deliveryDeadline) {
        update.deliveryDeadline = new Date(now() + 24 * 3600 * 1000).toISOString();
      }
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, update);
      await logVicx(booking.sellerId, null, 'location_shared', req, 'Seller provided delivery details for booking ' + booking.id);
    } else if (action === 'request_refund' && isBuyer && booking.status === 'overdue') {
      // buyer asks admin to refund after 24h non-delivery — admin must authorize
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'refund_requested',
        refundRequestedAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString()
      });
      await logVicx(booking.buyerId, null, 'escrow_refunded', req, 'Buyer requested refund for overdue booking ' + booking.id);
    } else {
      return fail(res, 400, 'That action is not allowed for this booking.');
    }
    return ok(res, { booking: await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`) });
  }

  /* ---- fraud cases (paid but not delivered) ---- */
  if (pathname === '/api/fraud-cases' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${b.bookingId}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    if (booking.buyerId !== me.id) return fail(res, 403, 'Only the buyer on this booking can open a case.');
    if (booking.status !== 'paid' && booking.status !== 'delivered') {
      return fail(res, 400, 'You can report a seller only while your payment is held in escrow (after recording payment).');
    }
    const existingCase = await dbFindOne(TABLES.fraudCases, `bookingId=eq.${booking.id}&status=in.(open,reviewing)`);
    if (existingCase) return fail(res, 409, 'A case is already open for this booking.');
    const statement = String(b.statement || '').trim().slice(0, 1000);
    if (statement.length < 10) return fail(res, 400, 'Please describe what happened (at least 10 characters).');
    // ---- VICX evidence snapshot: survives even if the seller deletes their account ----
    const accused = await dbFindOne(TABLES.profiles, `id=eq.${booking.sellerId}`);
    const ev = await dbFind(TABLES.vicxEvents, `profileId=eq.${booking.sellerId}`);
    const ips = [...new Set((ev || []).map(v => v.ip).filter(Boolean))];
    const ipMap = {};
    for (const v of (ev || [])) { if (v.ip) (ipMap[v.ip] = ipMap[v.ip] || new Set()).add(v.profileId); }
    const linked = new Set();
    ips.forEach(ip => (ipMap[ip] || new Set()).forEach(id => { if (id !== booking.sellerId) linked.add(id); }));
    const sellerMsgs = await dbFind(TABLES.messages, `fromId=eq.${booking.sellerId}&toId=eq.${me.id}`);
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    // locations for the evidence file: GPS (if voluntarily shared) + IP geolocations
    const ipLocs = {};
    for (const ip of ips) {
      const loc = await dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`) || await lookupIp(ip);
      if (loc) ipLocs[ip] = loc;
    }
    const nowIso = new Date(now()).toISOString();
    const inserted = await dbInsert(TABLES.fraudCases, {
      id: uid('fc'), bookingId: booking.id,
      reporterId: me.id, accusedId: booking.sellerId,
      itemId: booking.itemId, itemTitle: item ? item.title : 'Removed item',
      amount: booking.total, paidAt: booking.paidAt || booking.createdAt,
      statement, status: 'open', createdAt: nowIso, resolvedAt: null, resolution: null
    });
    const kase = inserted[0];
    await dbInsert(TABLES.fraudCaseEvidence, {
      caseId: kase.id,
      accusedName: accused ? accused.name : 'Deleted account',
      accusedEmail: accused ? accused.email : (ev.length ? ev[ev.length - 1].email : 'unknown'),
      accusedPhone: accused ? (accused.phone || '') : '',
      accusedSuspended: accused ? !!accused.suspended : false,
      ips,
      ipLocations: ipLocs,
      gpsLocation: accused && accused.location ? accused.location : null,
      devices: [...new Set((ev || []).map(v => v.device).filter(Boolean))],
      deviceIds: [...new Set((ev || []).map(v => v.deviceId).filter(Boolean))],
      linkedAccounts: [...linked],
      lastSellerMessageAt: sellerMsgs.length ? Math.max(...sellerMsgs.map(m => new Date(m.createdAt).getTime())) : null,
      messagesFromSeller: sellerMsgs.length,
      messagesFromBuyer: (await dbFind(TABLES.messages, `fromId=eq.${me.id}&toId=eq.${booking.sellerId}`)).length
    });
    await logVicx(me.id, me.email, 'fraud_reported', req, 'Case ' + kase.id + ': reported ' + (accused ? accused.name : 'Deleted account') + ' for non-delivery of "' + (item ? item.title : 'Removed item') + '"');
    return ok(res, { case: kase });
  }

  if (pathname === '/api/fraud-cases' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const casesRows = await dbFind(TABLES.fraudCases, `reporterId=eq.${me.id}&order=created_at.desc`);
    const cases = await Promise.all((casesRows || []).map(async (c) => {
      const reporter = await dbFindOne(TABLES.profiles, `id=eq.${c.reporterId}`);
      return { ...c, reporterName: reporter ? reporter.name : 'Deleted account' };
    }));
    return ok(res, { cases });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = await dbFindOne(TABLES.fraudCases, `id=eq.${m[1]}`);
    if (!kase) return fail(res, 404, 'Case not found.');
    const body = await readBody(req);
    const action = body.action;
    const nowIso = new Date(now()).toISOString();
    if (action === 'confirm_fraud') {
      const kaseUpdate = {
        status: 'confirmed',
        resolvedAt: nowIso,
        resolution: 'Confirmed fraud — devices/IPs blacklisted, seller suspended, escrow refunded to the buyer',
        updatedAt: nowIso
      };
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, kaseUpdate);
      // blacklist every device + IP the accused ever used
      const evidence = await dbFindOne(TABLES.fraudCaseEvidence, `caseId=eq.${kase.id}`);
      if (evidence) {
        for (const d of (evidence.deviceIds || [])) {
          const exists = await dbFindOne(TABLES.blacklist, `kind=eq.device&value=eq.${encodeURIComponent(d)}`);
          if (!exists) {
            await dbInsert(TABLES.blacklist, { id: uid('bl'), kind: 'device', value: d, reason: 'Fraud case ' + kase.id, caseId: kase.id, createdAt: nowIso });
          }
        }
        for (const ip of (evidence.ips || [])) {
          const exists = await dbFindOne(TABLES.blacklist, `kind=eq.ip&value=eq.${encodeURIComponent(ip)}`);
          if (!exists) {
            await dbInsert(TABLES.blacklist, { id: uid('bl'), kind: 'ip', value: ip, reason: 'Fraud case ' + kase.id, caseId: kase.id, createdAt: nowIso });
          }
        }
      }
      // refund the buyer's escrow
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${kase.bookingId}`);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) {
        await refundEscrow(booking.id, 'fraud case ' + kase.id + ' confirmed');
        await logVicx(booking.buyerId, null, 'escrow_refunded', req, 'Escrow refunded to buyer — case ' + kase.id);
      }
      // suspend the accused
      const accused = await dbFindOne(TABLES.profiles, `id=eq.${kase.accusedId}`);
      if (accused) {
        await dbUpdate(TABLES.profiles, `id=eq.${kase.accusedId}`, { suspended: true, fraudFlag: true, updatedAt: nowIso });
        await logVicx(accused.id, accused.email, 'account_suspended', req, 'Confirmed fraud case ' + kase.id + ' — devices blacklisted');
      } else {
        await logVicx(null, kase.evidence ? kase.evidence.accusedEmail : 'unknown', 'account_suspended', req, 'Fraud case ' + kase.id + ': account already deleted — devices remain blacklisted');
      }
    } else if (action === 'dismiss') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'dismissed', resolvedAt: nowIso, resolution: 'Dismissed — no fraud established', updatedAt: nowIso });
    } else if (action === 'resolve') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'resolved', resolvedAt: nowIso, resolution: 'Resolved — item delivered; escrow released to the seller', updatedAt: nowIso });
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${kase.bookingId}`);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) {
        await releaseEscrow(booking.id, 'case_resolved');
        await logVicx(booking.sellerId, null, 'escrow_released', req, 'Escrow released after case resolved — booking ' + booking.id);
      }
    } else {
      return fail(res, 400, 'Unknown action.');
    }
    return ok(res, { case: await dbFindOne(TABLES.fraudCases, `id=eq.${kase.id}`) });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    // full case file for the printable law-enforcement report (admins only)
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = await dbFindOne(TABLES.fraudCases, `id=eq.${m[1]}`);
    if (!kase) return fail(res, 404, 'Case not found.');
    const evidence = await dbFindOne(TABLES.fraudCaseEvidence, `caseId=eq.${kase.id}`);
    const reporter = await dbFindOne(TABLES.profiles, `id=eq.${kase.reporterId}`);
    const accused = await dbFindOne(TABLES.profiles, `id=eq.${kase.accusedId}`);
    const ipLocs = {};
    if (evidence && evidence.ips) {
      for (const ip of evidence.ips) {
        const loc = await dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`);
        if (loc) ipLocs[ip] = loc;
      }
    }
    return ok(res, {
      case: kase,
      reporter: reporter ? await publicUser(reporter, true) : { name: 'Deleted account', email: evidence ? evidence.accusedEmail : '' },
      accusedNow: accused ? await publicUser(accused, true) : null,
      accusedNowLocation: accused && accused.location ? accused.location : null,
      ipLocations: ipLocs
    });
  }

  /* ---- admin: pay out or deny a withdrawal ---- */
  if ((m = /^\/api\/admin\/withdrawals\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const w = await dbFindOne(TABLES.withdrawals, `id=eq.${m[1]}`);
    if (!w) return fail(res, 404, 'Withdrawal not found.');
    const body = await readBody(req);
    const action = body.action;
    const nowIso = new Date(now()).toISOString();
    if (action === 'mark_paid' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'paid', paidAt: nowIso, updatedAt: nowIso });
      await logVicx(w.userId, w.email, 'withdrawal_paid', req, 'Withdrawal of ₦' + w.amount + ' paid out by administrator');
    } else if (action === 'deny' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'denied', updatedAt: nowIso });
      await ledgerAdd(w.userId, 'withdrawal_denied', w.amount, 'Withdrawal denied — amount returned to your wallet');
    } else {
      return fail(res, 400, 'That action is not allowed.');
    }
    return ok(res, { withdrawal: await dbFindOne(TABLES.withdrawals, `id=eq.${w.id}`) });
  }

  /* ---- admin: authorize or deny a refund after 24h non-delivery ---- */
  if ((m = /^\/api\/admin\/refunds\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${m[1]}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    if (booking.status !== 'refund_requested') {
      return fail(res, 400, 'No refund request pending for this booking.');
    }
    const body = await readBody(req);
    const action = body.action;
    const nowIso = new Date(now()).toISOString();
    if (action === 'authorize_refund') {
      await refundEscrow(booking.id, 'Admin authorized refund after 24h non-delivery');
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'refunded',
        closedAt: nowIso,
        refundResolvedBy: me.id,
        refundResolvedAt: nowIso,
        updatedAt: nowIso
      });
      await logVicx(booking.buyerId, null, 'escrow_refunded', req, 'Admin authorized refund for booking ' + booking.id);
    } else if (action === 'deny_refund') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        status: 'refund_denied',
        refundDeniedBy: me.id,
        refundDeniedAt: nowIso,
        updatedAt: nowIso
      });
      await logVicx(booking.buyerId, null, 'vicx_alert', req, 'Admin denied refund request for booking ' + booking.id);
      logVicx(booking.buyerId, null, 'vicx_alert', req, 'Admin denied refund request for booking ' + booking.id);
    } else {
      return fail(res, 400, 'Unknown action.');
    }
    return ok(res, { booking });
  }

  /* ---- admin: suspend / restore a member ---- */
  if ((m = /^\/api\/admin\/users\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    const body = await readBody(req);
    const action = body.action;
    const nowIso = new Date(now()).toISOString();
    if (action === 'suspend') {
      await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: true, updatedAt: nowIso });
      await dbDelete(TABLES.sessions, `profileId=eq.${u.id}`);
      await logVicx(u.id, u.email, 'account_suspended', req, 'Suspended by administrator');
      return ok(res, { ok: true, suspended: true });
    } else if (action === 'restore') {
      await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: false, updatedAt: nowIso });
      await logVicx(u.id, u.email, 'account_restored', req, 'Restored by administrator');
      return ok(res, { ok: true, suspended: false });
    }
    return fail(res, 400, 'Unknown action.');
  }

  /* ---- VICX anti-fraud tracking ---- */
  if (pathname === '/api/vicx/me' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const eventsRows = await dbFind(TABLES.vicxEvents, `profileId=eq.${me.id}&order=created_at.desc&limit=30`);
    const events = (eventsRows || []).map(v => ({ ...v, at: v.createdAt }));
    return ok(res, { events, phone: me.phone || '', tnc: me.tncVersion || null, location: me.location || null });
  }

  if (pathname === '/api/vicx/location' && method === 'POST') {
    // precise GPS location, shared voluntarily via the browser prompt (T&C 1.2)
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const lat = Number(b.lat), lon = Number(b.lon), accuracy = Number(b.accuracy) || 0;
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return fail(res, 400, 'Invalid location data.');
    }
    const loc = { lat, lon, accuracy: Math.round(accuracy), at: new Date(now()).toISOString() };
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, { location: loc, updatedAt: new Date(now()).toISOString() });
    await logVicx(me.id, me.email, 'location_shared', req, 'Precise location shared: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + ' (±' + Math.round(accuracy) + 'm)');
    return ok(res, { location: loc });
  }

  /* ---- wallet & withdrawals ---- */
  if (pathname === '/api/wallet' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const w = await walletOf(me.id);
    const escrowBookings = await dbFind(TABLES.bookings, `sellerId=eq.${me.id}&status=in.(paid,delivered)`);
    const escrowIncoming = (escrowBookings || []).reduce((s, b) => s + (b.price || 0), 0);
    const escrowHeldBookings = await Promise.all((escrowBookings || []).map(async (b) => {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      return { id: b.id, title: item ? item.title : 'Removed item', price: b.price, status: b.status };
    }));
    const withdrawals = await dbFind(TABLES.withdrawals, `userId=eq.${me.id}&order=requested_at.desc`);
    return ok(res, {
      balance: w ? w.walletBalance : 0,
      ledger: (await dbFind(TABLES.walletLedger, `profileId=eq.${me.id}&order=created_at.desc&limit=30`)) || [],
      escrowIncoming,
      escrowHeldBookings,
      withdrawals: withdrawals || []
    });
  }

  if (pathname === '/api/wallet/withdraw' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const w = await walletOf(me.id);
    const amount = money((await readBody(req)).amount);
    if (amount < 500) return fail(res, 400, 'Minimum withdrawal is ₦500.');
    if (amount > (w ? w.walletBalance : 0)) return fail(res, 400, 'You cannot withdraw more than your wallet balance.');
    const nowIso = new Date(now()).toISOString();
    await ledgerAdd(me.id, 'withdrawal_requested', -amount, 'Withdrawal requested — the administrator will pay it out');
    const inserted = await dbInsert(TABLES.withdrawals, {
      id: uid('wd'), userId: me.id, userName: me.name, email: me.email, amount,
      status: 'pending', requestedAt: nowIso, paidAt: null
    });
    await logVicx(me.id, me.email, 'withdrawal_requested', req, 'Withdrawal of ₦' + amount + ' requested');
    const newBalance = (w ? w.walletBalance : 0) - amount;
    return ok(res, { withdrawal: inserted[0], balance: newBalance });
  }

  if (pathname === '/api/vicx/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    // map every IP to the accounts seen from it (detects linked/duplicate accounts)
    const vicxRows = await dbFind(TABLES.vicxEvents, '');
    const ipMap = {};
    for (const v of (vicxRows || [])) {
      if (!v.ip) continue;
      (ipMap[v.ip] = ipMap[v.ip] || new Set()).add(v.profileId);
    }
    const profiles = await dbFind(TABLES.profiles, '');
    const users = await Promise.all(profiles.map(async (u) => {
      const ev = (vicxRows || []).filter(v => v.profileId === u.id);
      const ips = [...new Set(ev.map(v => v.ip).filter(Boolean))];
      const linked = new Set();
      for (const ip of ips) (ipMap[ip] || new Set()).forEach(id => { if (id !== u.id) linked.add(id); });
      const sorted = ev.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const last = sorted[0] || null;
      const first = sorted[sorted.length - 1] || null;
      const locs = {};
      for (const ip of ips) {
        const loc = await dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`);
        if (loc) locs[ip] = loc;
      }
      return {
        id: u.id, name: u.name, email: u.email, phone: u.phone || '', avatar: u.avatar,
        role: u.role, createdAt: u.createdAt, tnc: u.tncVersion || null,
        suspended: !!u.suspended, flagged: !!u.flagged,
        walletBalance: u.walletBalance || 0,
        gpsLocation: u.location || null,
        ipLocations: locs,
        signupIp: first ? first.ip : null,
        lastIp: last ? last.ip : null,
        lastAt: last ? last.createdAt : null,
        devices: [...new Set(ev.map(v => v.device).filter(Boolean))],
        deviceIds: [...new Set(ev.map(v => v.deviceId).filter(Boolean))],
        linked: [...linked].map(id => { const x = profiles.find(p => p.id === id); return x ? x.name : 'Deleted user'; }),
        failed: ev.filter(v => v.event === 'signin_failed').length,
        eventsCount: ev.length
      };
    }));
    const events = (vicxRows || []).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 120);
    const eventsWithNames = await Promise.all(events.map(async (v) => {
      const u = await dbFindOne(TABLES.profiles, `id=eq.${v.profileId}`);
      return { ...v, userName: u ? u.name : (v.email || 'Unknown account') };
    }));
    const casesRows = await dbFind(TABLES.fraudCases, '');
    const cases = await Promise.all(casesRows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).map(async (c) => {
      const reporter = await dbFindOne(TABLES.profiles, `id=eq.${c.reporterId}`);
      return { ...c, reporterName: reporter ? reporter.name : 'Deleted account' };
    }));
    const adminDefault = await adminUsesDefaultPassword();
    const blacklistRows = await dbFind(TABLES.blacklist, '');
    const cWallet = await companyWallet();
    return ok(res, {
      stats: {
        tracked: profiles.length,
        events: (vicxRows || []).length,
        failed: (vicxRows || []).filter(v => v.event === 'signin_failed').length,
        flagged: users.filter(u => u.linked.length > 0 || u.failed >= 3 || u.flagged || u.suspended).length,
        openCases: (casesRows || []).filter(c => c.status === 'open' || c.status === 'reviewing').length,
        blacklisted: (blacklistRows || []).length
      },
      users, events: eventsWithNames, cases,
      adminDefaultPassword: adminDefault,
      blacklist: (blacklistRows || []).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      finance: {
        commissionBalance: cWallet.commissionBalance || 0,
        companyLedger: (cWallet.ledger || []).slice(0, 25),
        escrowHeld: await escrowHeld(),
        withdrawals: (await dbFind(TABLES.withdrawals, 'order=requested_at.desc')).sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime())
      }
    });
  }

  /* ---- admin ---- */
  if (pathname === '/api/admin/settings' && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const rate = money(b.commissionRate);
    if (!(rate >= 0 && rate <= 50)) return fail(res, 400, 'Commission rate must be between 0 and 50 percent.');
    await dbUpdate(TABLES.settings, `key=eq.commission_rate`, { value: { rate }, updatedAt: new Date(now()).toISOString() });
    return ok(res, { commissionRate: rate });
  }

  if (pathname === '/api/admin/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    await expireStaleBookings();
    const commissionEarned = (await dbFind(TABLES.bookings, `status=eq.confirmed`, 'commission')).reduce((s, b) => s + (b.commission || 0), 0);
    const refundRequests = await dbFind(TABLES.bookings, `status=eq.refund_requested`);
    const refundRequestsOut = await Promise.all((refundRequests || []).map(async (b) => {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      const buyer = await dbFindOne(TABLES.profiles, `id=eq.${b.buyerId}`);
      const seller = await dbFindOne(TABLES.profiles, `id=eq.${b.sellerId}`);
      return {
        id: b.id,
        itemId: b.itemId,
        itemTitle: item ? item.title : 'Removed item',
        buyerId: b.buyerId,
        buyerName: buyer ? buyer.name : 'Deleted account',
        buyerEmail: buyer ? buyer.email : '',
        sellerId: b.sellerId,
        sellerName: seller ? seller.name : 'Deleted account',
        price: b.price,
        commission: b.commission,
        total: b.total,
        paidAt: b.paidAt,
        refundRequestedAt: b.refundRequestedAt,
        deliveryDeadline: b.deliveryDeadline,
        deliveryDetails: b.deliveryDetails || null
      };
    }));
    const users = await dbFind(TABLES.profiles, '');
    const items = await dbFind(TABLES.items, '');
    return ok(res, {
      stats: {
        users: (users || []).length,
        items: (items || []).length,
        available: (items || []).filter(i => i.status === 'available').length,
        booked: (items || []).filter(i => i.status === 'booked').length,
        sold: (items || []).filter(i => i.status === 'sold').length,
        bookings: (await dbFind(TABLES.bookings, '')).length,
        confirmed: (await dbFind(TABLES.bookings, `status=eq.confirmed`)).length,
        commissionEarned
      },
      users: await Promise.all((users || []).map(u => publicUser(u, true))),
      items: await Promise.all((items || []).map(i => itemOut(i))),
      refundRequests: refundRequestsOut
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
async function seedBase() {
  const existing = await dbFindOne(TABLES.profiles, 'limit=1');
  if (existing) return;
  const mk = async (name, email, password, role) => {
    const { salt, hash } = hashPassword(password);
    const nowIso = new Date(now()).toISOString();
    const inserted = await dbInsert(TABLES.profiles, {
      id: uid('u'), name, email, salt, hash, role, bio: '', phone: '', avatar: null,
      createdAt: nowIso,
      updatedAt: nowIso
    });
    return inserted[0];
  };
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    // production: single admin from environment, no demo accounts
    await mk('Market Admin', String(process.env.ADMIN_EMAIL), String(process.env.ADMIN_PASSWORD), 'admin');
    console.log('Seeded admin account from ADMIN_EMAIL environment variable.');
    return;
  }
  await mk('Market Admin', 'admin@cri.ng', 'admin1234', 'admin');
  await mk('Ada Obi', 'ada@cri.ng', 'demo1234', 'user');
  await mk('Tunde Bello', 'tunde@cri.ng', 'demo1234', 'user');
  await dbInsert(TABLES.settings, { key: 'commission_rate', value: { rate: 10 }, createdAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() });
  await dbInsert(TABLES.settings, { key: 'company_wallet', value: { commissionBalance: 0, ledger: [] }, createdAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() });
  console.log('Seeded base accounts (admin@cri.ng / ada@cri.ng / tunde@cri.ng).');
}

async function initServer() {
  await seedBase();
  fsp.mkdir(UP_DIR, { recursive: true }).catch(() => {});
  const defaultAdmin = await adminUsesDefaultPassword();
  if (defaultAdmin) {
    console.warn('!! SECURITY WARNING: the admin account still uses the default password.');
    console.warn('!! Change it in Admin -> Settings before going live, or set ADMIN_EMAIL/ADMIN_PASSWORD env vars.');
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CRI Campus Thrift Hub running at http://localhost:${PORT}`);
  });
}

initServer().catch(e => {
  console.error('Failed to start server:', e);
  process.exit(1);
});

// flush pending writes on shutdown so no data is lost on restarts
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
