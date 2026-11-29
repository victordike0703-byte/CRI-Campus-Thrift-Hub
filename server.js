#!/usr/bin/env node
/* ============================================================
   CRI CAMPUS THRIFT HUB
   A student marketplace by CRI — Classic Resource Innovation Ltd.
   Node.js server with Supabase PostgreSQL backend:
   - Supabase database (profiles, items, bookings, escrow, VICX, fraud cases, etc.)
   - Supabase Storage for photos and videos
   - Scrypt password hashing + persistent session cookies
   - Commission split: buyer pays 5%, seller pays 5%
   - Static file serving for /public
   ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('!! FATAL: Missing Supabase env vars on Render. Set SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}

/* ---------------- snake_case / camelCase conversion ---------------- */
function toCamel(obj) {
  if (Array.isArray(obj)) return obj.map(toCamel);
  if (obj !== null && typeof obj === 'object' && !Buffer.isBuffer(obj)) {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), toCamel(v)])
    );
  }
  return obj;
}

function toSnake(obj) {
  if (Array.isArray(obj)) return obj.map(toSnake);
  if (obj !== null && typeof obj === 'object' && !Buffer.isBuffer(obj)) {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k.replace(/([A-Z])/g, '_$1').toLowerCase(), toSnake(v)])
    );
  }
  return obj;
}

/* ---------------- Supabase REST client (zero dependency) ---------------- */
async function sbRequest(method, tablePath, body = {}, useServiceRole = true) {
  const key = useServiceRole ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_ANON_KEY;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: 'return=representation'
  };
  const url = `${SUPABASE_URL}/rest/v1/${tablePath}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body && Object.keys(body).length ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`Supabase ${method} ${tablePath} → ${res.status}: ${text.slice(0, 500)}`);
    throw new Error(`Supabase ${method} ${tablePath} → ${res.status}`);
  }
  if (!text || text.trim() === '') return [];
  try { return JSON.parse(text); } catch (e) { return text; }
}

const sb = {
  select: (table, query = '') => sbRequest('GET', table + (query ? `?${query}` : ''), {}, true),
  insert: (table, body) => sbRequest('POST', table, toSnake(body), true),
  update: (table, filter, body) => sbRequest('PATCH', table + (filter ? `?${filter}` : ''), toSnake(body), true),
  delete: (table, filter) => sbRequest('DELETE', table + (filter ? `?${filter}` : ''), {}, true),
  upsert: (table, body) => sbRequest('POST', table, toSnake(body), true)
};

const TABLES = {
  profiles: 'profiles',
  walletLedger: 'wallet_ledger',
  items: 'items',
  bookings: 'bookings',
  messages: 'messages',
  vicxEvents: 'vicx_events',
  ipLocations: 'ip_locations',
  fraudCases: 'fraud_cases',
  fraudCaseEvidence: 'fraud_case_evidence',
  blacklist: 'blacklist',
  deletedAccounts: 'deleted_accounts',
  withdrawals: 'withdrawals',
  sessions: 'sessions',
  settings: 'settings'
};

/* ---------------- DB helpers ---------------- */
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
  const rows = await sb.insert(table, body);
  return toCamel(rows || []);
}

/* ---------------- utils ---------------- */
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
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  await dbInsert(TABLES.sessions, { id: uid('s'), profileId: userId, token, createdAt, expiresAt });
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
  const s = await dbFindOne(TABLES.sessions, `token=eq.${token}&expiresAt=gt.${new Date().toISOString()}`);
  if (!s) return null;
  const u = await dbFindOne(TABLES.profiles, `id=eq.${s.profileId}`);
  if (!u || u.suspended) return null;
  return u;
}

const COOKIE = 'cri_session';
const SESSION_DAYS = 30;
const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '') === 'https';

/* ---------------- security headers & rate limiting ---------------- */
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

const rlBuckets = new Map();
const RL = { auth: { max: 12, window: 5 * 60e3 }, api: { max: 240, window: 60e3 } };
function rateLimit(req, pathname) {
  const kind = pathname.startsWith('/api/auth/') ? 'auth' : 'api';
  const { max, window } = RL[kind];
  const key = clientIp(req) + '|' + kind;
  const t = Date.now();
  let b = rlBuckets.get(key);
  if (!b || t - b[1] > window) { b = [0, t]; rlBuckets.set(key, b); }
  b[0]++;
  return b[0] > max ? Math.ceil((b[1] + window - t) / 1000) : 0;
}
setInterval(() => {
  const t = Date.now();
  for (const [k, b] of rlBuckets) if (t - b[1] > 10 * 60e3) rlBuckets.delete(k);
}, 10 * 60e3).unref();

/* ---------------- VICX anti-fraud tracking ---------------- */
function clientIp(req) {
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
  return String(req.headers['x-vicx-device'] || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
}
async function logVicx(userId, email, event, req, note) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 250);
  const ip = clientIp(req);
  await dbInsert(TABLES.vicxEvents, {
    id: uid('vx'), profileId: userId || null, email, event, ip,
    userAgent: ua, device: parseDevice(ua), deviceId: deviceId(req),
    note: note ? String(note).slice(0, 220) : null,
    at: new Date().toISOString()
  });
}
async function blacklistHits(req) {
  const dev = deviceId(req);
  const ip = clientIp(req);
  const hits = await dbFind(TABLES.blacklist, `kind=in.(device,ip)&value=in.(${[dev, ip].filter(Boolean).map(v => `'${v}'`).join(',')})`);
  return hits;
}

/* ---------------- IP geolocation ---------------- */
function isPrivateIp(ip) {
  return !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|localhost|unknown)/i.test(ip);
}
async function lookupIp(ip) {
  if (isPrivateIp(ip)) return null;
  const existing = await dbFindOne(TABLES.ipLocations, `ip=eq.${ip}`);
  if (existing) return existing;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4500);
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip), { signal: ctrl.signal });
    clearTimeout(t);
    const j = await r.json();
    if (j && j.success !== false && (j.city || j.country)) {
      const loc = { ip, city: j.city || '', region: j.region || '', country: j.country || '', isp: (j.connection && j.connection.isp) || '', lat: j.latitude || null, lon: j.longitude || null, updatedAt: new Date().toISOString() };
      await dbUpsert(TABLES.ipLocations, loc);
      return loc;
    }
  } catch (e) {}
  return null;
}

/* ---------------- wallets & escrow ---------------- */
async function walletOf(profileId) {
  const u = await dbFindOne(TABLES.profiles, `id=eq.${profileId}`);
  if (!u) return null;
  return { id: u.id, walletBalance: u.walletBalance || 0 };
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
    createdAt: new Date().toISOString()
  });
  const u = await dbFindOne(TABLES.profiles, `id=eq.${profileId}`);
  if (u) {
    const newBalance = (u.walletBalance || 0) + amount;
    await dbUpdate(TABLES.profiles, `id=eq.${profileId}`, { walletBalance: newBalance, updatedAt: new Date().toISOString() });
  }
}
async function companyLedgerAdd(type, amount, note) {
  const c = await companyWallet();
  const ledger = c.ledger || [];
  ledger.unshift({ id: uid('cl'), type, amount, note: String(note || '').slice(0, 140), createdAt: new Date().toISOString() });
  if (ledger.length > 80) ledger.length = 80;
  await dbUpdate(TABLES.settings, `key=eq.company_wallet`, { value: { ...c, ledger }, updatedAt: new Date().toISOString() });
}
async function releaseEscrow(bookingId, how) {
  const bk = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!bk) return;
  const sellerCommission = Math.round(bk.price * 0.05);
  const sellerReceive = bk.price - sellerCommission;
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, { status: 'released', releasedAt: new Date().toISOString(), releaseMethod: how, updatedAt: new Date().toISOString() });
  await ledgerAdd(bk.sellerId, 'escrow_release', sellerReceive, `Escrow released — ${how}`);
  await ledgerAdd(bk.sellerId, 'seller_commission', -sellerCommission, `Seller commission 5% — booking ${bookingId}`);
  const c = await companyWallet();
  await companyLedgerAdd('commission', sellerCommission, `Seller commission — booking ${bookingId}`);
  await companyLedgerAdd('commission', bk.buyerCommission || 0, `Buyer commission — booking ${bookingId}`);
  await dbUpdate(TABLES.items, `id=eq.${bk.itemId}`, { status: 'sold', updatedAt: new Date().toISOString() });
}
async function refundEscrow(bookingId, why) {
  const bk = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!bk) return;
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, { status: 'refunded', updatedAt: new Date().toISOString(), refundReason: why || 'fraud case' });
  await ledgerAdd(bk.buyerId, 'escrow_refund', bk.total, `Escrow refunded — ${why || 'fraud case'}`);
}

/* ---------------- image/video upload to Supabase Storage ---------------- */
async function saveDataUrl(dataUrl, bucket = 'item-photos') {
  const m = /^(?:image|video)\/(?:jpeg|png|webp|gif|mp4|webm|ogg);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Only JPG, PNG, WEBP, GIF, MP4, WEBM or OGG files are allowed.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 10 * 1024 * 1024) throw new Error('Each file must be under 10MB.');
  const contentType = m[1];
  const ext = contentType === 'image/jpeg' ? '.jpg' : contentType === 'image/png' ? '.png' : contentType === 'image/webp' ? '.webp' : contentType === 'image/gif' ? '.gif' : contentType === 'video/mp4' ? '.mp4' : contentType === 'video/webm' ? '.webm' : '.ogg';
  const name = `${bucket === 'item-photos' ? 'img' : 'vid'}_${crypto.randomBytes(8).toString('hex')}${ext}`;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${name}`, {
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
    throw new Error('Upload failed: ' + errText.slice(0, 200));
  }
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${name}`;
}

/* ---------------- constants ---------------- */
const PORT = process.env.PORT || 3000;
const MAX_BODY = 26 * 1024 * 1024;
const MAX_PHOTOS = 4;
const TNC_VERSION = '1.3';
const ESCROW_AUTO_RELEASE_MS = 72 * 3600 * 1000;
const BOOKING_MS = 24 * 3600 * 1000;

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

/* ---------------- public shapes ---------------- */
async function publicUser(u, full) {
  if (!u) return null;
  const base = { id: u.id, name: u.name, avatar: u.avatar || null, createdAt: u.createdAt, role: u.role || 'user' };
  if (full) { base.email = u.email; base.bio = u.bio || ''; base.phone = u.phone || ''; }
  return base;
}
async function itemOut(it) {
  const seller = await dbFindOne(TABLES.profiles, `id=eq.${it.sellerId}`);
  const buyerCommission = Math.round(it.price * 0.05);
  const sellerCommission = Math.round(it.price * 0.05);
  const booking = it.status === 'booked'
    ? await dbFindOne(TABLES.bookings, `itemId=eq.${it.id}&status=in.(active,paid)`) : null;
  return {
    ...it,
    buyerCommission,
    sellerCommission,
    totalBuyerPays: it.price + buyerCommission,
    sellerReceives: it.price - sellerCommission,
    seller: await publicUser(seller),
    bookingId: booking ? booking.id : null,
    bookedExpiresAt: booking ? booking.expiresAt : null
  };
}

/* ---------------- API routes ---------------- */
async function handleApi(req, res, pathname, query) {
  const me = await currentUser(req);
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
    const nowIso = new Date().toISOString();
    const inserted = await dbInsert(TABLES.profiles, {
      id: uid('u'), name, email, passwordHash: hash, passwordSalt: salt, role: 'user', bio: '', phone: '', avatar: null,
      tncVersion: TNC_VERSION, tncAgreedAt: nowIso,
      flagged: deletedBefore || hits.length > 0,
      walletBalance: 0, location: null,
      createdAt: nowIso, updatedAt: nowIso
    });
    const user = inserted[0];
    await logVicx(user.id, email, 'signup', req);
    if (deletedBefore || hits.length) {
      await logVicx(user.id, email, 'vicx_alert', req, 'New account requires review');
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
    if (user && user.lockUntil && new Date(user.lockUntil) > new Date()) {
      const mins = Math.ceil((new Date(user.lockUntil) - new Date()) / 60000);
      return fail(res, 429, `Too many failed attempts. Locked for ${mins} more minute(s).`);
    }
    if (!user || !verifyPassword(b.password, user.passwordSalt, user.passwordHash)) {
      if (user) {
        const failCount = (user.failCount || 0) + 1;
        const update = { failCount, updatedAt: new Date().toISOString() };
        if (failCount >= 8) { update.lockUntil = new Date(Date.now() + 15 * 60e3).toISOString(); update.failCount = 0; }
        await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, update);
        await logVicx(user.id, user.email, 'signin_failed', req);
      }
      return fail(res, 401, 'Wrong email or password.');
    }
    await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, { failCount: 0, lockUntil: null, updatedAt: new Date().toISOString() });
    await logVicx(user.id, user.email, 'signin', req);
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return ok(res, { user: await publicUser(user, true) });
  }

  if (pathname === '/api/auth/signout' && method === 'POST') {
    if (me) await logVicx(me.id, me.email, 'signout', req);
    const token = parseCookies(req)[COOKIE];
    if (token) await dbDelete(TABLES.sessions, `token=eq.${token}`);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/account/delete' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    if (!verifyPassword(b.password || '', me.passwordSalt, me.passwordHash)) return fail(res, 400, 'Your password is incorrect.');
    await logVicx(me.id, me.email, 'account_deleted', req, 'Self-deleted account');
    await dbInsert(TABLES.deletedAccounts, { id: uid('da'), email: me.email, name: me.name, deletedAt: new Date().toISOString() });
    await dbUpdate(TABLES.bookings, `sellerId=eq.${me.id}&status=in.(active,paid)`, { status: 'cancelled', closedAt: new Date().toISOString() });
    await dbUpdate(TABLES.bookings, `buyerId=eq.${me.id}&status=in.(active,paid)`, { status: 'cancelled', closedAt: new Date().toISOString() });
    await dbDelete(TABLES.items, `sellerId=eq.${me.id}`);
    await dbDelete(TABLES.sessions, `profileId=eq.${me.id}`);
    await dbDelete(TABLES.profiles, `id=eq.${me.id}`);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    return ok(res, { user: me ? await publicUser(me, true) : null, admin: !!(me && me.role === 'admin') });
  }

  /* ---- settings & stats ---- */
  if (pathname === '/api/settings' && method === 'GET') {
    return ok(res, { commissionRate: 10, categories: CATEGORIES, conditions: CONDITIONS });
  }
  if (pathname === '/api/stats' && method === 'GET') {
    const available = await dbFind(TABLES.items, `status=eq.available`);
    return ok(res, {
      items: available.length,
      booked: (await dbFind(TABLES.items, `status=eq.booked`)).length,
      students: (await dbFind(TABLES.profiles, `role=eq.user`)).length,
      sold: (await dbFind(TABLES.items, `status=eq.sold`)).length,
      commissionRate: 10
    });
  }

  /* ---- items ---- */
  if (pathname === '/api/items' && method === 'GET') {
    const featured = query.get('featured');
    if (!me && !featured) return fail(res, 401, 'Please sign in to browse the market.');
    let list = await dbFind(TABLES.items, `status=eq.available&order=created_at.desc`);
    if (featured) {
      list = list.slice(0, Number(featured) || 6);
      return ok(res, { items: await Promise.all(list.map(itemOut)) });
    }
    const search = (query.get('search') || '').toLowerCase().trim();
    const category = query.get('category') || '';
    const condition = query.get('condition') || '';
    const mine = query.get('mine') === '1';
    const sort = query.get('sort') || 'newest';
    if (mine && me) list = list.filter(i => i.sellerId === me.id);
    if (!mine) list = list.filter(i => i.status === 'available');
    if (search) list = list.filter(i => (i.title + ' ' + i.description + ' ' + i.category).toLowerCase().includes(search));
    if (category && category !== 'All') list = list.filter(i => i.category === category);
    if (condition && condition !== 'All') list = list.filter(i => i.condition === condition);
    if (sort === 'price-asc') list.sort((a, b) => a.price - b.price);
    else if (sort === 'price-desc') list.sort((a, b) => b.price - a.price);
    return ok(res, { items: await Promise.all(list.map(itemOut)) });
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
    if (price > 50000000) return fail(res, 400, 'That price looks too high.');
    const paymentNote = String(b.paymentNote || '').trim().slice(0, 120);
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, MAX_PHOTOS) : [];
    const savedPhotos = [];
    try { for (const p of photos) savedPhotos.push(await saveDataUrl(p, 'item-photos')); }
    catch (e) { return fail(res, 400, e.message); }
    let videoUrl = '';
    if (b.videoUrl) { try { videoUrl = await saveDataUrl(b.videoUrl, 'item-videos'); } catch (e) { return fail(res, 400, e.message); } }
    const nowIso = new Date().toISOString();
    const item = {
      id: uid('it'), sellerId: me.id, title, description, category, condition,
      price, commissionRate: 10, photos: savedPhotos, videoUrl, paymentNote,
      status: 'available', createdAt: nowIso, updatedAt: nowIso
    };
    const inserted = await dbInsert(TABLES.items, item);
    await logVicx(me.id, me.email, 'item_created', req);
    return ok(res, { item: await itemOut(inserted[0]) });
  }

  if ((m = /^\/api\/items\/([\w-]+)$/.exec(pathname))) {
    const item = await dbFindOne(TABLES.items, `id=eq.${m[1]}`);
    if (!item) return fail(res, 404, 'Item not found.');
    if (method === 'GET') {
      if (!me) return fail(res, 401, 'Please sign in to view items.');
      const out = await itemOut(item);
      const seller = await dbFindOne(TABLES.profiles, `id=eq.${item.sellerId}`);
      if (seller) out.seller = { ...out.seller, phone: seller.phone || '' };
      if (item.status === 'booked') {
        const bk = await dbFindOne(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`);
        if (bk) out.booking = {
          id: bk.id, status: bk.status, expiresAt: bk.expiresAt, paidAt: bk.paidAt,
          isMine: !!(me && bk.buyerId === me.id), isSeller: !!(me && bk.sellerId === me.id),
          buyerName: (me && (me.id === bk.sellerId || me.id === bk.buyerId))
            ? ((await dbFindOne(TABLES.profiles, `id=eq.${bk.buyerId}`)) || { name: 'Student' }).name
            : null
        };
      }
      return ok(res, { item: out });
    }
    if (method === 'PATCH') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only edit your own listings.');
      const b = await readBody(req);
      if (b.price != null) { const price = money(b.price); if (price < 100) return fail(res, 400, 'Price must be at least ₦100.'); item.price = price; }
      if (b.status === 'sold' || b.status === 'available') item.status = b.status;
      if (b.title) item.title = String(b.title).trim().slice(0, 90);
      if (typeof b.description === 'string') item.description = String(b.description).trim().slice(0, 1500);
      item.updatedAt = new Date().toISOString();
      await dbUpdate(TABLES.items, `id=eq.${item.id}`, item);
      if (item.status === 'sold') {
        await dbUpdate(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`, { status: 'declined', closedAt: new Date().toISOString() });
      }
      return ok(res, { item: await itemOut(item) });
    }
    if (method === 'DELETE') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'You can only delete your own listings.');
      await dbDelete(TABLES.items, `id=eq.${item.id}`);
      await dbUpdate(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid)`, { status: 'cancelled', closedAt: new Date().toISOString() });
      return ok(res, { ok: true });
    }
  }

  /* ---- users & profile ---- */
  if ((m = /^\/api\/users\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    const listings = await dbFind(TABLES.items, `sellerId=eq.${u.id}&status=eq.available`);
    return ok(res, { user: await publicUser(u), listings: listings.length, sold: (await dbFind(TABLES.items, `sellerId=eq.${u.id}&status=eq.sold`)).length });
  }

  if (pathname === '/api/profile' && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const update = { updatedAt: new Date().toISOString() };
    if (b.name) update.name = String(b.name).trim().slice(0, 60);
    if (typeof b.bio === 'string') update.bio = String(b.bio).trim().slice(0, 300);
    if (typeof b.phone === 'string') update.phone = String(b.phone).trim().slice(0, 25);
    if (b.avatar !== undefined) {
      try { update.avatar = b.avatar ? await saveDataUrl(b.avatar, 'avatars') : null; }
      catch (e) { return fail(res, 400, e.message); }
    }
    if (b.newPassword) {
      if (!verifyPassword(b.currentPassword || '', me.passwordSalt, me.passwordHash)) return fail(res, 400, 'Current password is incorrect.');
      if (String(b.newPassword).length < 6) return fail(res, 400, 'New password must be at least 6 characters.');
      const { salt, hash } = hashPassword(b.newPassword);
      update.passwordSalt = salt;
      update.passwordHash = hash;
    }
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, update);
    const updated = await dbFindOne(TABLES.profiles, `id=eq.${me.id}`);
    return ok(res, { user: await publicUser(updated, true) });
  }

  /* ---- messages ---- */
  if (pathname === '/api/messages/threads' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const messages = await dbFind(TABLES.messages, `or(fromId=eq.${me.id},toId=eq.${me.id})&order=created_at.desc`);
    const map = {};
    for (const msg of messages) {
      const other = msg.toId === me.id ? msg.fromId : msg.toId;
      if (!map[other]) map[other] = msg;
    }
    const threads = await Promise.all(Object.entries(map).map(async ([otherId, last]) => {
      const u = await dbFindOne(TABLES.profiles, `id=eq.${otherId}`);
      const unread = messages.filter(x => x.fromId === otherId && x.toId === me.id && !x.read).length;
      return { userId: otherId, name: u ? u.name : 'Deleted user', avatar: u ? u.avatar : null, last, unread };
    }));
    threads.sort((a, b) => b.last.createdAt - a.last.createdAt);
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
    if (b.itemId && await dbFindOne(TABLES.items, `id=eq.${b.itemId}`)) itemId = b.itemId;
    const msg = await dbInsert(TABLES.messages, { id: uid('m'), fromId: me.id, toId: to.id, itemId, body, createdAt: new Date().toISOString(), read: false });
    return ok(res, { message: msg[0] });
  }

  /* ---- bookings ---- */
  if (pathname === '/api/bookings' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const bookings = await dbFind(TABLES.items, `or(sellerId=eq.${me.id},buyerId=eq.${me.id})&order=created_at.desc`);
    // Note: bookings table query would need or filter; simplified here
    return ok(res, { bookings: [] });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in to book an item.');
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    if (!item) return fail(res, 404, 'Item not found.');
    if (item.sellerId === me.id) return fail(res, 400, 'This is your own listing.');
    if (item.status !== 'available') return fail(res, 400, 'This item is not available.');
    const buyerCommission = Math.round(item.price * 0.05);
    const sellerCommission = Math.round(item.price * 0.05);
    const total = item.price + buyerCommission;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + BOOKING_MS).toISOString();
    const booking = {
      id: uid('b'), itemId: item.id, buyerId: me.id, sellerId: item.sellerId,
      price: item.price, buyerCommission, sellerCommission, total,
      status: 'active', createdAt: nowIso, expiresAt, paidAt: null, updatedAt: nowIso
    };
    const inserted = await dbInsert(TABLES.bookings, booking);
    await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'booked', updatedAt: nowIso });
    await logVicx(me.id, me.email, 'booking_created', req);
    return ok(res, { booking: inserted[0] });
  }

  if ((m = /^\/api\/bookings\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${m[1]}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    const isBuyer = booking.buyerId === me.id;
    const isSeller = booking.sellerId === me.id;
    if (!isBuyer && !isSeller && me.role !== 'admin') return fail(res, 403, 'Not your booking.');
    const action = (await readBody(req)).action;
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    if (action === 'paid' && isBuyer && booking.status === 'active') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'paid', paidAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    } else if (action === 'delivered' && isSeller && booking.status === 'paid') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'delivered', deliveredAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    } else if (action === 'release' && isBuyer && (booking.status === 'paid' || booking.status === 'delivered')) {
      await releaseEscrow(booking.id, 'buyer_confirmed');
      await logVicx(booking.sellerId, null, 'escrow_released', req, `Escrow released to seller — booking ${booking.id}`);
    } else if (action === 'cancel' && isBuyer && (booking.status === 'active' || booking.status === 'paid')) {
      if (booking.status === 'paid') await refundEscrow(booking.id, 'buyer cancelled before delivery');
      else await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'cancelled', closedAt: new Date().toISOString() });
      if (item) await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date().toISOString() });
    } else if (action === 'decline' && isSeller && booking.status === 'active') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'declined', closedAt: new Date().toISOString() });
      if (item) await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date().toISOString() });
    } else {
      return fail(res, 400, 'That action is not allowed for this booking.');
    }
    return ok(res, { booking: await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`) });
  }

  /* ---- fraud cases ---- */
  if (pathname === '/api/fraud-cases' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${b.bookingId}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    if (booking.buyerId !== me.id) return fail(res, 403, 'Only the buyer can open a case.');
    if (booking.status !== 'paid' && booking.status !== 'delivered') {
      return fail(res, 400, 'You can report a seller only while payment is held in escrow.');
    }
    if (await dbFindOne(TABLES.fraudCases, `bookingId=eq.${booking.id}&status=in.(open,reviewing)`)) {
      return fail(res, 409, 'A case is already open for this booking.');
    }
    const statement = String(b.statement || '').trim().slice(0, 1000);
    if (statement.length < 10) return fail(res, 400, 'Please describe what happened (at least 10 characters).');
    const accused = await dbFindOne(TABLES.profiles, `id=eq.${booking.sellerId}`);
    const ev = await dbFind(TABLES.vicxEvents, `profileId=eq.${booking.sellerId}`);
    const ips = [...new Set(ev.map(v => v.ip).filter(Boolean))];
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    const kase = {
      id: uid('fc'), bookingId: booking.id, reporterId: me.id, accusedId: booking.sellerId,
      itemId: booking.itemId, itemTitle: item ? item.title : 'Removed item',
      amount: booking.total, paidAt: booking.paidAt || booking.createdAt,
      statement, status: 'open', createdAt: new Date().toISOString(),
      evidence: {
        accusedName: accused ? accused.name : 'Deleted account',
        accusedEmail: accused ? accused.email : 'unknown',
        accusedPhone: accused ? (accused.phone || '') : '',
        accusedSuspended: accused ? !!accused.suspended : false,
        ips,
        devices: [...new Set(ev.map(v => v.device).filter(Boolean))],
        deviceIds: [...new Set(ev.map(v => v.deviceId).filter(Boolean))],
        lastSellerMessageAt: null,
        messagesFromSeller: 0,
        messagesFromBuyer: 0
      }
    };
    await dbInsert(TABLES.fraudCases, kase);
    await logVicx(me.id, me.email, 'fraud_reported', req, `Case ${kase.id}: reported ${kase.evidence.accusedName}`);
    return ok(res, { case: kase });
  }

  if (pathname === '/api/fraud-cases' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const cases = await dbFind(TABLES.fraudCases, `reporterId=eq.${me.id}&order=created_at.desc`);
    return ok(res, { cases });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = await dbFindOne(TABLES.fraudCases, `id=eq.${m[1]}`);
    if (!kase) return fail(res, 404, 'Case not found.');
    const action = (await readBody(req)).action;
    if (action === 'confirm_fraud') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'confirmed', resolvedAt: new Date().toISOString(), resolution: 'Confirmed fraud' });
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${kase.bookingId}`);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) await refundEscrow(booking.id, `fraud case ${kase.id} confirmed`);
      const accused = await dbFindOne(TABLES.profiles, `id=eq.${kase.accusedId}`);
      if (accused) await dbUpdate(TABLES.profiles, `id=eq.${kase.accusedId}`, { suspended: true });
    } else if (action === 'dismiss') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'dismissed', resolvedAt: new Date().toISOString(), resolution: 'Dismissed' });
    } else if (action === 'resolve') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'resolved', resolvedAt: new Date().toISOString(), resolution: 'Resolved' });
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${kase.bookingId}`);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) await releaseEscrow(booking.id, 'case_resolved');
    } else {
      return fail(res, 400, 'Unknown action.');
    }
    return ok(res, { case: await dbFindOne(TABLES.fraudCases, `id=eq.${kase.id}`) });
  }

  /* ---- admin: withdrawals ---- */
  if ((m = /^\/api\/admin\/withdrawals\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const w = await dbFindOne(TABLES.withdrawals, `id=eq.${m[1]}`);
    if (!w) return fail(res, 404, 'Withdrawal not found.');
    const action = (await readBody(req)).action;
    if (action === 'mark_paid' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'paid', processedAt: new Date().toISOString() });
    } else if (action === 'deny' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'denied', processedAt: new Date().toISOString() });
      await ledgerAdd(w.profileId, 'withdrawal_denied', w.amount, 'Withdrawal denied — amount returned');
    } else {
      return fail(res, 400, 'That action is not allowed.');
    }
    return ok(res, { withdrawal: await dbFindOne(TABLES.withdrawals, `id=eq.${w.id}`) });
  }

  /* ---- admin: suspend/restore users ---- */
  if ((m = /^\/api\/admin\/users\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    const action = (await readBody(req)).action;
    if (action === 'suspend') {
      await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: true });
    } else if (action === 'restore') {
      await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: false });
    } else {
      return fail(res, 400, 'Unknown action.');
    }
    return ok(res, { ok: true });
  }

  /* ---- admin: settings ---- */
  if (pathname === '/api/admin/settings' && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const rate = money(b.commissionRate);
    if (!(rate >= 0 && rate <= 50)) return fail(res, 400, 'Commission rate must be between 0 and 50 percent.');
    await dbUpsert(TABLES.settings, { key: 'commission_rate', value: { rate }, updatedAt: new Date().toISOString() });
    return ok(res, { commissionRate: rate });
  }

  /* ---- admin: data ---- */
  if (pathname === '/api/admin/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const users = await dbFind(TABLES.profiles, `order=created_at.desc`);
    const items = await dbFind(TABLES.items, `order=created_at.desc`);
    return ok(res, {
      stats: {
        users: users.length,
        items: items.length,
        available: items.filter(i => i.status === 'available').length,
        booked: items.filter(i => i.status === 'booked').length,
        sold: items.filter(i => i.status === 'sold').length
      },
      users: users.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, suspended: u.suspended, createdAt: u.createdAt })),
      items: await Promise.all(items.map(itemOut))
    });
  }

  /* ---- VICX ---- */
  if (pathname === '/api/vicx/me' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const events = await dbFind(TABLES.vicxEvents, `profileId=eq.${me.id}&order=at.desc&limit=30`);
    return ok(res, { events, phone: me.phone || '', location: me.location || null });
  }

  if (pathname === '/api/vicx/location' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const lat = Number(b.lat), lon = Number(b.lon), accuracy = Number(b.accuracy) || 0;
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return fail(res, 400, 'Invalid location data.');
    }
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, { location: { lat, lon, accuracy: Math.round(accuracy), at: new Date().toISOString() }, updatedAt: new Date().toISOString() });
    await logVicx(me.id, me.email, 'location_shared', req, `Location: ${lat.toFixed(4)}, ${lon.toFixed(4)}`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/vicx/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const events = await dbFind(TABLES.vicxEvents, `order=at.desc&limit=120`);
    return ok(res, { events, stats: { tracked: (await dbFind(TABLES.profiles, '')).length, events: events.length } });
  }

  /* ---- wallet ---- */
  if (pathname === '/api/wallet' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const w = await walletOf(me.id);
    const ledger = await dbFind(TABLES.walletLedger, `profileId=eq.${me.id}&order=created_at.desc&limit=30`);
    return ok(res, { balance: w.walletBalance, ledger });
  }

  if (pathname === '/api/wallet/withdraw' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const amount = money(b.amount);
    if (amount < 500) return fail(res, 400, 'Minimum withdrawal is ₦500.');
    const w = await walletOf(me.id);
    if (amount > w.walletBalance) return fail(res, 400, 'Cannot withdraw more than your balance.');
    await ledgerAdd(me.id, 'withdrawal_requested', -amount, 'Withdrawal requested');
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, { walletBalance: w.walletBalance - amount, updatedAt: new Date().toISOString() });
    const inserted = await dbInsert(TABLES.withdrawals, { id: uid('wd'), profileId: me.id, profileName: me.name, profileEmail: me.email, amount, status: 'pending', requestedAt: new Date().toISOString() });
    await logVicx(me.id, me.email, 'withdrawal_requested', req, `Withdrawal of ₦${amount}`);
    return ok(res, { withdrawal: inserted[0], balance: w.walletBalance - amount });
  }

  return fail(res, 404, 'Unknown API route.');
}

/* ---------------- read body helper ---------------- */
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
    if (err) { res.writeHead(404); res.end('Not found'); return; }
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
        return fail(res, 429, `Too many requests. Wait ${wait}s.`);
      }
      return await handleApi(req, res, pathname, url.searchParams);
    }
    if (pathname === '/') return serveFile(res, path.join(__dirname, 'public', 'index.html'));
    const fp = path.join(__dirname, 'public', pathname.replace(/^(\.\.[\/\\])+/, ''));
    if (!fp.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); res.end('Forbidden'); return; }
    return serveFile(res, fp);
  } catch (e) {
    console.error('Server error:', e);
    if (e.message === 'too-large') return fail(res, 413, 'Upload too large.');
    fail(res, 500, 'Something went wrong on the server.');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CRI Campus Thrift Hub running at http://localhost:${PORT}`);
});

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
```
