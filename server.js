#!/usr/bin/env node
/* ============================================================
   CRI CAMPUS THRIFT HUB
   A student marketplace by CRI — Classic Resource Innovation Ltd.
   Node.js server with Supabase PostgreSQL backend
   ============================================================ */
'use strict';

const http = require('http');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
let webPush = null;
try { webPush = require('web-push'); } catch (e) {
  console.warn('web-push is not installed; phone notifications remain disabled until dependencies are installed.');
}

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_ORIGIN = (() => {
  try { return new URL(SUPABASE_URL).origin; } catch (e) { return ''; }
})();
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || '';
// Transfers are deliberately opt-in. A collection secret alone must never
// cause the application to send seller funds to a bank account.
const PAYSTACK_TRANSFERS_ENABLED = String(process.env.PAYSTACK_TRANSFERS_ENABLED || '').toLowerCase() === 'true';
const PAYSTACK_TRANSFER_SOURCE = String(process.env.PAYSTACK_TRANSFER_SOURCE || 'balance').trim() || 'balance';
// Buyer-paid processor fees keep the seller commission attractive without
// making CRI absorb Paystack's collection fee. These are configurable because
// provider pricing can change; existing bookings never get repriced.
const PAYSTACK_COLLECTION_RATE = Math.max(0, Number(process.env.PAYSTACK_COLLECTION_RATE || 1.5));
const PAYSTACK_COLLECTION_FLAT = Math.max(0, Number(process.env.PAYSTACK_COLLECTION_FLAT || 100));
const PAYSTACK_COLLECTION_FLAT_WAIVER_BELOW = Math.max(0, Number(process.env.PAYSTACK_COLLECTION_FLAT_WAIVER_BELOW || 2500));
const PAYSTACK_COLLECTION_CAP = Math.max(0, Number(process.env.PAYSTACK_COLLECTION_CAP || 2000));
const SELLER_MINIMUM_COMMISSION_NGN = Math.max(0, Number(process.env.SELLER_MINIMUM_COMMISSION_NGN || 0));
const PAYSTACK_PASS_FEES_TO_BUYER = String(process.env.PAYSTACK_PASS_FEES_TO_BUYER || 'true').toLowerCase() !== 'false';
// Web Push is opt-in per phone. The public key is safe to expose to browsers;
// the private key must remain only in Render environment variables.
const PUSH_VAPID_PUBLIC_KEY = String(process.env.PUSH_VAPID_PUBLIC_KEY || '').trim();
const PUSH_VAPID_PRIVATE_KEY = String(process.env.PUSH_VAPID_PRIVATE_KEY || '').trim();
const PUSH_VAPID_SUBJECT = String(process.env.PUSH_VAPID_SUBJECT || 'mailto:classicresourceinnovationltd@gmail.com').trim();
let PUSH_CONFIGURED = !!(webPush && PUSH_VAPID_PUBLIC_KEY && PUSH_VAPID_PRIVATE_KEY && PUSH_VAPID_SUBJECT);
if (PUSH_CONFIGURED) {
  try { webPush.setVapidDetails(PUSH_VAPID_SUBJECT, PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY); }
  catch (e) { PUSH_CONFIGURED = false; console.warn('Invalid Web Push VAPID configuration; phone notifications remain disabled.'); }
}

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('!! FATAL: Missing Supabase env vars on Render.');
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

// PostgREST filters are query strings, so convert only field names before "=".
// This keeps values, operators, nested or()/and() expressions and order clauses intact.
function toSnakeFilter(filter) {
  return String(filter || '').replace(/([A-Za-z][A-Za-z0-9_]*)(?==)/g, key =>
    key.replace(/([A-Z])/g, '_$1').toLowerCase()
  );
}

/* ---------------- Supabase REST client (zero dependency) ---------------- */
function supabaseApiHeaders(key, extra = {}) {
  const headers = { apikey: key, ...extra };

  // New Supabase sb_ keys are not JWTs.
  // Only legacy anon/service_role JWTs need Authorization Bearer.
  if (!String(key || '').startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }

  return headers;
}

async function sbRequest(method, tablePath, body = {}, useServiceRole = true) {
  const key = useServiceRole ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_ANON_KEY;
  const headers = supabaseApiHeaders(key, {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: 'return=representation'
  });
  const url = `${SUPABASE_URL}/rest/v1/${tablePath}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body && Object.keys(body).length ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`Supabase ${method} ${tablePath} → ${res.status}: ${text.slice(0, 500)}`);
    const err = new Error(`Supabase ${method} ${tablePath} → ${res.status}`);
    err.status = res.status;
    err.supabaseBody = text;
    try { err.supabaseCode = JSON.parse(text).code; } catch (e) {}
    throw err;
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

async function paystackRequest(method, endpoint, body) {
  if (!PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured on the server.');
  const response = await fetch(`https://api.paystack.co${endpoint}`, {
    method,
    headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === false) {
    const error = new Error(data.message || `Paystack request failed (${response.status}).`);
    error.statusCode = response.status;
    error.providerData = data;
    throw error;
  }
  return data;
}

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
  payoutAccounts: 'payout_accounts',
  payouts: 'payouts',
  payoutEvents: 'payout_events',
  paymentEvents: 'payment_events',
  sessions: 'sessions',
  settings: 'settings',
  institutions: 'institutions',
  needRequests: 'need_requests',
  needResponses: 'need_responses',
  freeInterests: 'free_interests',
  itemSaves: 'item_saves',
  notifications: 'notifications',
  pushSubscriptions: 'push_subscriptions',
  referralEvents: 'referral_events',
  rewardLedger: 'reward_ledger',
  rewardCatalog: 'reward_catalog',
  rewardRedemptions: 'reward_redemptions',
  ambassadors: 'ambassadors',
  reviews: 'reviews',
  offers: 'offers'
};

/* ---------------- DB helpers ---------------- */
async function dbFind(table, filter = '', select = '*') {
  const rows = await sb.select(table, select + (filter ? `&${toSnakeFilter(filter)}` : ''));
  return toCamel(rows || []);
}

async function dbFindOne(table, filter, select = '*') {
  const rows = await sb.select(table, select + `&${toSnakeFilter(filter)}&limit=1`);
  const arr = toCamel(rows || []);
  return arr[0] || null;
}

async function dbInsert(table, body) {
  const rows = await sb.insert(table, body);
  return toCamel(rows || []);
}
function isMissingSchemaColumnError(err) {
  return !!err && (err.supabaseCode === 'PGRST204' || /PGRST204|Could not find the ['\"]?[^'\"]+['\"]? column/i.test(String(err.supabaseBody || err.message || '')));
}

async function dbUpdate(table, filter, body) {
  const rows = await sb.update(table, toSnakeFilter(filter), body);
  return toCamel(rows || []);
}

async function dbDelete(table, filter) {
  await sb.delete(table, toSnakeFilter(filter));
}

// New growth features are deployed with an idempotent SQL migration. These helpers
// keep the public marketplace readable while an administrator is finishing that migration.
async function optionalFind(table, filter = '', select = '*') {
  try { return await dbFind(table, filter, select); }
  catch (e) { console.warn(`Optional table ${table} unavailable: ${e.message}`); return []; }
}
async function optionalFindOne(table, filter, select = '*') {
  try { return await dbFindOne(table, filter, select); }
  catch (e) { return null; }
}
async function optionalInsert(table, body) {
  try { return await dbInsert(table, body); }
  catch (e) { console.warn(`Optional insert ${table} skipped: ${e.message}`); return []; }
}
async function optionalUpdate(table, filter, body) {
  try { return await dbUpdate(table, filter, body); }
  catch (e) { console.warn(`Optional update ${table} skipped: ${e.message}`); return []; }
}

async function dbUpsert(table, body) {
  // The server uses service_role, but PostgREST still needs an explicit conflict
  // strategy. Handle the two keyed records used by this app without relying on
  // a database-specific upsert header.
  const keyField = table === 'settings' ? 'key' : table === 'ip_locations' ? 'ip' : null;
  if (keyField && body && body[keyField] != null) {
    const existing = await dbFindOne(table, `${keyField}=eq.${encodeURIComponent(body[keyField])}`);
    if (existing) return dbUpdate(table, `${keyField}=eq.${encodeURIComponent(body[keyField])}`, body);
  }
  const rows = await sb.insert(table, body);
  return toCamel(rows || []);
}

/* ---------------- utils ---------------- */
const uid = (p) => (p || 'x') + '_' + crypto.randomBytes(9).toString('hex');
const now = () => Date.now();

function writeJson(res, code, data) {
  const body = JSON.stringify(data);
  // API responses can contain sessions, buyer-specific fee tiers, payment state
  // or fraud data. Never let a browser, proxy or service worker cache them.
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Cookie',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
function fail(res, code, msg) { writeJson(res, code, { error: msg }); }
function ok(res, data) { writeJson(res, 200, data); }
function money(n) { return Math.round(Number(n) || 0); }

function paystackCollectionFeeForGross(gross) {
  const amount = Math.max(0, money(gross));
  const flat = amount < PAYSTACK_COLLECTION_FLAT_WAIVER_BELOW ? 0 : PAYSTACK_COLLECTION_FLAT;
  const uncapped = Math.ceil((amount * PAYSTACK_COLLECTION_RATE) / 100 + flat);
  return PAYSTACK_COLLECTION_CAP > 0 ? Math.min(PAYSTACK_COLLECTION_CAP, uncapped) : uncapped;
}

function paymentBreakdown(orderTotal) {
  const net = Math.max(0, money(orderTotal));
  if (!PAYSTACK_PASS_FEES_TO_BUYER || !net) return { orderTotal: net, paymentAmount: net, paymentFee: 0, paymentFeeModel: 'merchant_absorbed', paymentFeeRate: PAYSTACK_COLLECTION_RATE };
  // Gross up until the processor fee calculated on the gross amount leaves
  // the exact CRI order total. The loop is tiny and handles the flat fee/cap.
  let gross = net;
  for (let i = 0; i < 12; i += 1) {
    const next = net + paystackCollectionFeeForGross(gross);
    if (next === gross) break;
    gross = next;
  }
  const fee = Math.max(0, gross - net);
  return { orderTotal: net, paymentAmount: gross, paymentFee: fee, paymentFeeModel: 'buyer_pass_through', paymentFeeRate: PAYSTACK_COLLECTION_RATE };
}

function expectedPaymentAmount(booking) {
  return Math.max(0, money(booking?.paymentAmount ?? booking?.total ?? 0));
}

function providerFeeMismatch(booking, tx) {
  const expected = Number(booking?.paymentFee);
  const actualKobo = Number(tx?.fees);
  if (booking?.paymentFeeModel !== 'buyer_pass_through' || !Number.isFinite(expected) || expected < 0 || !Number.isFinite(actualKobo)) return false;
  // The UI stores whole NGN while Paystack reports kobo; allow one naira of
  // provider rounding, but never silently accept a different pricing model.
  return Math.abs(actualKobo - expected * 100) > 100;
}

async function reservePaymentReference(booking) {
  const existing = String(booking?.paymentReference || '').trim();
  if (existing) return existing;
  const candidate = `cri_${booking.id}_${crypto.randomBytes(5).toString('hex')}`;
  if (!await payoutSchemaAvailable()) return candidate;
  try {
    const claimed = await dbUpdate(TABLES.bookings, `id=eq.${booking.id}&status=eq.active&paymentReference=is.null`, {
      paymentProvider: 'paystack', paymentReference: candidate, paymentStatus: 'pending', updatedAt: new Date().toISOString()
    });
    if (claimed[0]?.paymentReference) return claimed[0].paymentReference;
    const latest = await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`);
    if (latest?.paymentReference) return latest.paymentReference;
  } catch (e) {
    if (!isMissingSchemaColumnError(e)) throw e;
  }
  return candidate;
}

function sellerCommissionFor(price, rate) {
  const value = Math.max(0, money(price));
  if (!value) return 0;
  return Math.max(feeFor(value, rate), Math.ceil(SELLER_MINIMUM_COMMISSION_NGN));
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
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  await dbInsert(TABLES.sessions, { profileId: userId, token, createdAt, expiresAt });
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
function requestSessionToken(req) {
  const cookieToken = parseCookies(req)[COOKIE];
  const headerToken = String(req.headers['x-cri-session'] || '').trim();
  const token = cookieToken || headerToken;
  return /^[a-f0-9]{64}$/i.test(token) ? token : '';
}
async function currentUser(req) {
  const token = requestSessionToken(req);
  if (!token) return null;
  const s = await dbFindOne(TABLES.sessions, `token=eq.${token}&expiresAt=gt.${new Date().toISOString()}`);
  if (!s) return null;
  const u = await dbFindOne(TABLES.profiles, `id=eq.${s.profileId}`);
  if (!u || u.suspended) return null;
  return u;
}

const COOKIE = 'cri_session';
const SESSION_DAYS = 30;
function isHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const forwarded = String(req.headers.forwarded || '').toLowerCase();
  return proto === 'https' || /(?:^|;)\s*proto=https/.test(forwarded) || String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on' || !!(req.socket && req.socket.encrypted);
}
function sessionCookie(token, req, maxAge = SESSION_DAYS * 86400) {
  const secure = isHttps(req);
  // Arena's live preview runs inside an iframe. SameSite=None is required for
  // the HttpOnly session cookie to accompany authenticated POSTs there.
  const sameSite = secure ? 'None' : 'Lax';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/* ---------------- optional Google / Apple OAuth ---------------- */
const oauthStates = new Map();
let oauthProviderCache = null;
function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function oauthOrigin(req) {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = (forwardedHost || String(req.headers.host || '')).replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${isHttps(req) ? 'https' : 'http'}://${host}`;
}
function safeReturnPath(value) {
  const raw = String(value || '/');
  return raw.startsWith('/') && !raw.startsWith('//') ? raw.slice(0, 500) : '/';
}
async function getOAuthProviders() {
  if (oauthProviderCache && oauthProviderCache.expiresAt > Date.now()) return oauthProviderCache.value;
  const value = { google: false, apple: false };
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_ANON_KEY, Accept: 'application/json' } });
    const settings = await response.json().catch(() => ({}));
    value.google = !!(settings.external && settings.external.google);
    value.apple = !!(settings.external && settings.external.apple);
  } catch (e) {}
  oauthProviderCache = { value, expiresAt: Date.now() + 5 * 60 * 1000 };
  return value;
}
function oauthRedirect(req, res, params = {}) {
  const target = new URL('/', oauthOrigin(req));
  for (const [key, value] of Object.entries(params)) if (value) target.searchParams.set(key, String(value));
  res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
  res.end();
}
async function exchangeOAuthCode(code, verifier) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ auth_code: code, code_verifier: verifier })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error(data.error_description || data.msg || 'The social sign-in could not be completed.');
  return data;
}
async function getOAuthUser(accessToken) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
  });
  const user = await response.json().catch(() => ({}));
  if (!response.ok || !user.email) throw new Error('The social provider did not return a usable email address.');
  return user;
}
function oauthProfileName(user) {
  const meta = user.user_metadata || {};
  return String(meta.full_name || meta.name || meta.user_name || String(user.email).split('@')[0] || 'CRI member').trim().slice(0, 60) || 'CRI member';
}

setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [state, record] of oauthStates) if (record.createdAt < cutoff) oauthStates.delete(state);
}, 10 * 60 * 1000).unref();

/* ---------------- security headers & rate limiting ---------------- */
function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    `img-src 'self' data: blob: ${SUPABASE_ORIGIN}`,
    `media-src 'self' data: blob: ${SUPABASE_ORIGIN}`,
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
const MAX_RATE_LIMIT_BUCKETS = 20000;
const RL = { auth: { max: 12, window: 5 * 60e3 }, api: { max: 240, window: 60e3 } };
function rateLimit(req, pathname) {
  const kind = pathname.startsWith('/api/auth/') ? 'auth' : 'api';
  const { max, window } = RL[kind];
  const key = clientIp(req) + '|' + kind;
  const t = Date.now();
  let b = rlBuckets.get(key);
  if (!b || t - b[1] > window) {
    if (!b && rlBuckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldest = rlBuckets.keys().next().value;
      if (oldest) rlBuckets.delete(oldest);
    }
    b = [0, t]; rlBuckets.set(key, b);
  }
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
    profileId: userId || null, email, event, ip,
    userAgent: ua, device: parseDevice(ua), deviceId: deviceId(req),
    note: note ? String(note).slice(0, 220) : null,
    at: new Date().toISOString()
  });
}
async function blacklistHits(req) {
  const checks = [['device', deviceId(req)], ['ip', clientIp(req)]].filter(([, value]) => value);
  if (!checks.length) return [];
  const hits = [];
  for (const [kind, value] of checks) {
    try {
      const rows = await dbFind(TABLES.blacklist, `kind=eq.${kind}&value=eq.${encodeURIComponent(value)}`);
      hits.push(...rows);
    } catch (e) {
      // A temporary VICX read failure should not turn every sign-in into a 500.
      console.warn('VICX blacklist lookup skipped:', e.message);
    }
  }
  return hits;
}

async function rejectBlacklisted(req, email) {
  const hits = await blacklistHits(req);
  if (!hits.length) return false;
  try { await logVicx(null, email || 'unknown', 'vicx_alert', req, 'Blacklisted device or IP attempted access'); } catch (e) {}
  return true;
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
    const loc = { ip, city: '', region: '', country: '', isp: '', lat: null, lon: null, updatedAt: new Date().toISOString() };
    await dbUpsert(TABLES.ipLocations, loc);
    return loc;
  } catch (e) { return null; }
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
    profileId, type, amount,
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
let payoutSchemaState = null;

async function payoutSchemaAvailable() {
  if (payoutSchemaState !== null) return payoutSchemaState;
  try {
    await dbFind(TABLES.payouts, '', 'id');
    await dbFind(TABLES.payoutEvents, '', 'id');
    payoutSchemaState = true;
  } catch (e) {
    payoutSchemaState = false;
    console.warn('Payout migration not applied; legacy wallet compatibility remains active.');
  }
  return payoutSchemaState;
}

function safeProviderPayload(data) {
  const x = data && typeof data === 'object' ? data : {};
  const recipient = x.recipient && typeof x.recipient === 'object' ? x.recipient : null;
  return {
    id: x.id || null,
    reference: x.reference || null,
    status: x.status || null,
    amount: x.amount == null ? null : Number(x.amount),
    currency: x.currency || null,
    transferCode: x.transfer_code || x.transferCode || null,
    recipientCode: recipient && (recipient.recipient_code || recipient.recipientCode) || x.recipient_code || null,
    recipientName: recipient && (recipient.name || recipient.account_name) || null,
    recipientAccountLast4: recipient && String(recipient.account_number || '').slice(-4) || null
  };
}

function safePaymentPayload(tx) {
  const x = tx && typeof tx === 'object' ? tx : {};
  return {
    id: x.id || null,
    reference: x.reference || null,
    status: x.status || null,
    amount: x.amount == null ? null : Number(x.amount),
    fees: x.fees == null ? null : Number(x.fees),
    currency: x.currency || null,
    channel: x.channel || null,
    paidAt: x.paid_at || x.paidAt || null,
    createdAt: x.created_at || x.createdAt || null,
    metadata: x.metadata && typeof x.metadata === 'object' ? x.metadata : {}
  };
}

function safeRefundPayload(data) {
  const x = data && typeof data === 'object' ? data : {};
  const transaction = x.transaction && typeof x.transaction === 'object' ? x.transaction : {};
  return {
    id: x.id == null ? null : String(x.id),
    reference: x.reference || null,
    status: x.status || null,
    amount: x.amount == null ? null : Number(x.amount),
    deductedAmount: x.deducted_amount == null ? null : Number(x.deducted_amount),
    currency: x.currency || transaction.currency || null,
    transactionReference: transaction.reference || (typeof x.transaction === 'string' ? x.transaction : null),
    expectedAt: x.expected_at || null,
    refundedAt: x.refunded_at || null,
    reason: x.reason || null
  };
}

function normalizedRefundStatus(value) {
  const status = String(value || '').toLowerCase();
  return ['pending', 'processing', 'needs-attention', 'processed', 'failed'].includes(status) ? status : 'manual_review';
}

function safeProviderError(error) {
  return String(error && error.message || 'Provider request did not return a conclusive result.')
    .replace(/Bearer\s+[^\s]+/ig, 'Bearer [redacted]')
    .slice(0, 300);
}

async function payoutEventOnce({ payoutId = null, bookingId = null, providerEventId = null, eventType, status = 'received', payload = {}, actorId = null }) {
  if (!await payoutSchemaAvailable()) return null;
  if (providerEventId) {
    const existing = await optionalFindOne(TABLES.payoutEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`);
    if (existing) return existing;
  }
  try {
    const rows = await dbInsert(TABLES.payoutEvents, {
      payoutId, bookingId, providerEventId: providerEventId ? String(providerEventId).slice(0, 180) : null,
      eventType: String(eventType || 'application.event').slice(0, 80), status,
      payload: payload && typeof payload === 'object' ? payload : {}, actorId,
      createdAt: new Date().toISOString(), processedAt: status === 'processed' ? new Date().toISOString() : null
    });
    return rows[0] || null;
  } catch (e) {
    // A concurrent webhook can win the unique provider-event insert. Read the
    // winner rather than creating a second audit entry.
    if (providerEventId) return optionalFindOne(TABLES.payoutEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`);
    throw e;
  }
}

async function payoutEventProcessed(providerEventId, status = 'processed') {
  if (!providerEventId || !await payoutSchemaAvailable()) return;
  await optionalUpdate(TABLES.payoutEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`, { status, processedAt: new Date().toISOString() });
}

async function paymentEventOnce({ bookingId = null, providerEventId, eventType, reference = null, providerTransactionId = null, status = 'received', amount = null, currency = null, payload = {} }) {
  if (!await payoutSchemaAvailable()) return null;
  const existing = await optionalFindOne(TABLES.paymentEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`);
  if (existing) return existing;
  try {
    const rows = await dbInsert(TABLES.paymentEvents, {
      bookingId, provider: 'paystack', providerEventId: String(providerEventId).slice(0, 180),
      eventType: String(eventType || 'charge.event').slice(0, 80), reference,
      providerTransactionId: providerTransactionId == null ? null : String(providerTransactionId), status,
      amount: amount == null ? null : Number(amount), currency, payload: payload || {}, createdAt: new Date().toISOString()
    });
    return rows[0] || null;
  } catch (e) {
    return optionalFindOne(TABLES.paymentEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`);
  }
}

async function paymentEventProcessed(providerEventId, status = 'processed') {
  if (!providerEventId || !await payoutSchemaAvailable()) return;
  await optionalUpdate(TABLES.paymentEvents, `providerEventId=eq.${encodeURIComponent(String(providerEventId))}`, { status, processedAt: new Date().toISOString() });
}

function payoutBookingPatch(status, at, reason = null) {
  const patch = { payoutStatus: status, updatedAt: at };
  if (status === 'queued' || status === 'action_required') patch.escrowStatus = 'release_requested';
  if (['pending', 'otp', 'manual_review'].includes(status)) {
    patch.escrowStatus = 'release_requested';
    patch.payoutInitiatedAt = at;
  }
  if (['failed', 'reversed'].includes(status)) {
    patch.escrowStatus = 'release_requested';
    patch.payoutFailedAt = at;
    patch.payoutFailureReason = reason || null;
  }
  if (status === 'successful') {
    patch.status = 'released';
    patch.escrowStatus = 'released';
    patch.releasedAt = at;
    patch.releaseMethod = 'paystack_transfer_success';
    patch.payoutCompletedAt = at;
    patch.completionAt = at;
    patch.payoutFailureReason = null;
  }
  return patch;
}

async function companyLedgerAddOnce(type, amount, note, key = null) {
  const c = await companyWallet();
  const ledger = c.ledger || [];
  if (key && ledger.some(entry => String(entry.note || '').includes(String(key)))) return;
  ledger.unshift({ id: uid('cl'), type, amount, note: String(note || '').slice(0, 140), createdAt: new Date().toISOString() });
  if (ledger.length > 80) ledger.length = 80;
  await dbUpdate(TABLES.settings, `key=eq.company_wallet`, { value: { ...c, ledger }, updatedAt: new Date().toISOString() });
}

async function settleSuccessfulPayout(payout, providerData, eventType = 'transfer.success', providerEventId = null, actorId = null) {
  const current = await dbFindOne(TABLES.payouts, `id=eq.${payout.id}`);
  if (!current) return null;
  const bookingBeforeSettlement = await dbFindOne(TABLES.bookings, `id=eq.${current.bookingId}`);
  const refundOpen = current.status === 'refunded' || (bookingBeforeSettlement && ['pending', 'processing', 'needs-attention', 'processed', 'failed', 'manual_review'].includes(String(bookingBeforeSettlement.refundStatus || '')));
  if (refundOpen) {
    const at = new Date().toISOString();
    const reason = 'A provider transfer success arrived while a provider refund was open or inconclusive; manual reconciliation is required.';
    await dbUpdate(TABLES.payouts, `id=eq.${current.id}&status=neq.successful`, { status: 'manual_review', providerStatus: 'success', providerResponse: safeProviderPayload(providerData), failureCode: 'refund_race', failureMessage: reason, lastCheckedAt: at, updatedAt: at });
    await dbUpdate(TABLES.bookings, `id=eq.${current.bookingId}&status=neq.refunded`, { payoutStatus: 'manual_review', payoutFailureReason: reason, updatedAt: at });
    await payoutEventOnce({ payoutId: current.id, bookingId: current.bookingId, providerEventId, eventType: 'transfer.success.refund_race', status: 'processed', payload: { ...safeProviderPayload(providerData), reason }, actorId });
    if (providerEventId) await payoutEventProcessed(providerEventId);
    await notifyAdmins('payment', 'Transfer/refund race requires review', `Paystack reported transfer success for payout ${current.id} while booking ${current.bookingId} had a refund in progress. No automatic completion was applied.`, { bookingId: current.bookingId, payoutId: current.id, dedupeKey: `transfer-refund-race:${current.id}:${providerEventId || 'unknown'}` });
    return await dbFindOne(TABLES.payouts, `id=eq.${current.id}`);
  }
  if (current.status === 'successful' && current.completedAt) {
    if (providerEventId) await payoutEventProcessed(providerEventId);
    return current;
  }
  const at = new Date().toISOString();
  const safe = safeProviderPayload(providerData);
  const claimed = await dbUpdate(TABLES.payouts, `id=eq.${current.id}&completedAt=is.null`, {
    status: 'successful', providerStatus: 'success', providerResponse: safe,
    providerTransferId: safe.id, providerTransferCode: safe.transferCode || current.providerTransferCode,
    completedAt: at, lastCheckedAt: at, failureCode: null, failureMessage: null, updatedAt: at
  });
  if (!claimed.length) {
    if (providerEventId) await payoutEventProcessed(providerEventId);
    return await dbFindOne(TABLES.payouts, `id=eq.${current.id}`);
  }
  await dbUpdate(TABLES.bookings, `id=eq.${current.bookingId}`, payoutBookingPatch('successful', at));
  await dbUpdate(TABLES.items, `id=eq.${(await dbFindOne(TABLES.bookings, `id=eq.${current.bookingId}`))?.itemId || ''}&status=eq.booked`, { status: 'sold', updatedAt: at });
  const booking = await dbFindOne(TABLES.bookings, `id=eq.${current.bookingId}`);
  if (booking) {
    await companyLedgerAddOnce('commission', Number(booking.sellerCommission || 0), `Seller commission — booking ${booking.id}`, booking.id);
    const policy = await getRewardPolicy();
    await rewardAdd(booking.sellerId, policy.completedSale, 'completed_sale', 'Successful sale — provider payout confirmed');
    await notify(booking.sellerId, 'payment', 'Bank payout successful', `Paystack confirmed your ${nairaForServer(current.amount)} seller payout for booking ${booking.id}.`, { bookingId: booking.id, payoutId: current.id, dedupeKey: `payout-success:${current.id}` });
    await notify(booking.buyerId, 'transaction', 'Transaction completed', 'Your receipt was confirmed and the seller payout was confirmed by the payment provider.', { bookingId: booking.id, payoutId: current.id, dedupeKey: `transaction-completed:${booking.id}` });
  }
  await payoutEventOnce({ payoutId: current.id, bookingId: current.bookingId, providerEventId, eventType, status: 'processed', payload: safe, actorId });
  if (providerEventId) await payoutEventProcessed(providerEventId);
  return await dbFindOne(TABLES.payouts, `id=eq.${current.id}`);
}

async function markPayoutState(payout, status, reason = null, providerData = {}, eventType = 'application.payout_status', providerEventId = null, actorId = null) {
  const at = new Date().toISOString();
  const safe = safeProviderPayload(providerData);
  const patch = {
    status, providerStatus: safe.status || status, providerResponse: safe,
    providerTransferId: safe.id || payout.providerTransferId,
    providerTransferCode: safe.transferCode || payout.providerTransferCode,
    lastCheckedAt: at, updatedAt: at
  };
  if (status === 'pending' || status === 'otp' || status === 'manual_review') patch.initiatedAt = payout.initiatedAt || at;
  if (status === 'failed' || status === 'reversed' || status === 'action_required') {
    patch.failureMessage = reason || null;
    patch.failureCode = status === 'action_required' ? 'configuration' : (safe.status || status);
    if (status === 'failed' || status === 'reversed') patch.failedAt = at;
  }
  await dbUpdate(TABLES.payouts, `id=eq.${payout.id}`, patch);
  await dbUpdate(TABLES.bookings, `id=eq.${payout.bookingId}`, payoutBookingPatch(status, at, reason));
  await payoutEventOnce({ payoutId: payout.id, bookingId: payout.bookingId, providerEventId, eventType, status: providerEventId ? 'processed' : 'processed', payload: { ...safe, reason: reason || null }, actorId });
  if (providerEventId) await payoutEventProcessed(providerEventId);
  return await dbFindOne(TABLES.payouts, `id=eq.${payout.id}`);
}

async function markPayoutActionRequired(payout, reason, actorId = null) {
  const updated = await markPayoutState(payout, 'action_required', reason, {}, 'payout.action_required', null, actorId);
  const booking = await dbFindOne(TABLES.bookings, `id=eq.${payout.bookingId}`);
  if (booking) {
    await notify(booking.sellerId, 'payment', 'Payout needs setup', `Your receipt was confirmed, but the bank payout for booking ${booking.id} has not been sent. ${reason}`, { bookingId: booking.id, payoutId: payout.id, dedupeKey: `payout-action-required:${payout.id}` });
    await notifyAdmins('payment', 'Seller payout needs review', `Booking ${booking.id} has a ${nairaForServer(payout.amount)} payout waiting for setup or administrator action. ${reason}`, { bookingId: booking.id, payoutId: payout.id, dedupeKey: `payout-admin-action-required:${payout.id}` });
  }
  return updated;
}

async function initiatePaystackPayout(payout, account, actorId = null, retry = false) {
  if (!PAYSTACK_SECRET_KEY || !PAYSTACK_TRANSFERS_ENABLED) {
    return markPayoutActionRequired(payout, 'Paystack Transfers are not enabled. No bank transfer was attempted.', actorId);
  }
  if (!account || !account.recipientCode) {
    return markPayoutActionRequired(payout, 'The seller has not saved a verified Paystack bank recipient.', actorId);
  }
  if (['successful', 'pending', 'otp'].includes(payout.status) && !retry) return payout;
  const accountPatch = { recipientCode: account.recipientCode, accountName: account.accountName || null, accountNumberLast4: account.accountNumberLast4 || null, updatedAt: new Date().toISOString() };
  await dbUpdate(TABLES.payouts, `id=eq.${payout.id}`, accountPatch);
  const attemptCount = Number(payout.attemptCount || 0) + 1;
  try {
    const result = await paystackRequest('POST', '/transfer', {
      source: PAYSTACK_TRANSFER_SOURCE,
      amount: Number(payout.amount) * 100,
      recipient: account.recipientCode,
      reason: `CRI seller payout ${payout.bookingId}`,
      reference: payout.reference
    });
    const data = result.data || {};
    const providerStatus = String(data.status || '').toLowerCase();
    const safe = safeProviderPayload(data);
    const next = providerStatus === 'success' ? 'successful'
      : providerStatus === 'pending' ? 'pending'
      : providerStatus === 'otp' ? 'otp'
      : providerStatus === 'failed' ? 'failed'
      : providerStatus === 'reversed' ? 'reversed'
      : 'manual_review';
    const at = new Date().toISOString();
    const patch = { status: next, providerStatus: providerStatus || null, providerResponse: safe, providerTransferId: safe.id, providerTransferCode: safe.transferCode, initiatedAt: at, attemptCount, lastCheckedAt: at, updatedAt: at, failureCode: null, failureMessage: null };
    await dbUpdate(TABLES.payouts, `id=eq.${payout.id}`, patch);
    await dbUpdate(TABLES.bookings, `id=eq.${payout.bookingId}`, payoutBookingPatch(next, at, providerStatus || null));
    await payoutEventOnce({ payoutId: payout.id, bookingId: payout.bookingId, providerEventId: `app:transfer-init:${payout.id}:${attemptCount}`, eventType: 'transfer.initiated', status: 'processed', payload: safe, actorId });
    const refreshed = await dbFindOne(TABLES.payouts, `id=eq.${payout.id}`);
    if (next === 'successful') return settleSuccessfulPayout(refreshed, data, 'transfer.success', `app:transfer-init:${payout.id}:${attemptCount}`, actorId);
    if (next === 'failed' || next === 'reversed') {
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${payout.bookingId}`);
      if (booking) {
        await notify(booking.sellerId, 'payment', 'Bank payout needs attention', `The provider returned ${providerStatus} for booking ${booking.id}. Your funds remain protected; CRI must verify the provider status before retrying.`, { bookingId: booking.id, payoutId: payout.id, dedupeKey: `payout-status:${payout.id}:${providerStatus}` });
        await notifyAdmins('payment', 'Seller payout failed', `Paystack returned ${providerStatus} for payout ${payout.id}, booking ${booking.id}. Verify before retrying.`, { bookingId: booking.id, payoutId: payout.id, dedupeKey: `payout-admin-failed:${payout.id}:${providerStatus}` });
      }
    }
    return refreshed;
  } catch (e) {
    // A lost HTTP response is not proof that no transfer was created. Keep it
    // in manual review and require provider verification before any retry.
    const reviewed = await markPayoutState(payout, 'manual_review', safeProviderError(e), {}, 'transfer.request_unknown', null, actorId);
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${payout.bookingId}`);
    if (booking) await notifyAdmins('payment', 'Payout provider response is inconclusive', `Verify payout ${payout.id} in Paystack before retrying. Booking ${booking.id} remains protected.`, { bookingId: booking.id, payoutId: payout.id, dedupeKey: `payout-admin-unknown:${payout.id}` });
    return reviewed;
  }
}

async function queuePayoutForBooking(bookingId, how, actorId = null) {
  if (!await payoutSchemaAvailable()) return null;
  const booking = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!booking) return null;
  const sellerCommission = Number(booking.sellerCommission ?? sellerCommissionFor(booking.price, Number(booking.commissionRate ?? DEFAULT_PRICING.sellerRate)));
  const amount = Math.max(0, Number(booking.price || 0) - sellerCommission);
  if (!amount) throw new Error('This booking has no payable seller amount.');
  const account = await dbFindOne(TABLES.payoutAccounts, `profileId=eq.${booking.sellerId}&provider=eq.paystack&status=eq.active`);
  let payout = await dbFindOne(TABLES.payouts, `bookingId=eq.${booking.id}`);
  if (!payout) {
    const reference = `cri_payout_${crypto.randomUUID().replace(/-/g, '')}`;
    const rows = await dbInsert(TABLES.payouts, {
      bookingId: booking.id, sellerId: booking.sellerId, provider: 'paystack', currency: 'NGN', amount,
      status: 'queued', reference, idempotencyKey: reference,
      recipientCode: account?.recipientCode || null, accountName: account?.accountName || null, accountNumberLast4: account?.accountNumberLast4 || null,
      requestedAt: new Date().toISOString(), createdBy: actorId, updatedAt: new Date().toISOString()
    });
    payout = rows[0];
    await payoutEventOnce({ payoutId: payout.id, bookingId: booking.id, providerEventId: `app:release-request:${booking.id}`, eventType: 'buyer.confirmed_receipt', status: 'processed', payload: { method: how, amount }, actorId });
  }
  if (payout.status === 'successful') {
    return payout.completedAt ? payout : settleSuccessfulPayout(payout, payout.providerResponse || {}, 'application.payout.reconcile', `app:transfer-reconcile:${payout.id}`, actorId);
  }
  const requestedAt = new Date().toISOString();
  await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { escrowStatus: 'release_requested', payoutStatus: payout.status || 'queued', payoutRequestedAt: requestedAt, releaseRequestedAt: requestedAt, updatedAt: requestedAt });
  if (['pending', 'otp', 'manual_review', 'failed', 'reversed', 'action_required'].includes(payout.status)) return payout;
  if (!PAYSTACK_SECRET_KEY || !PAYSTACK_TRANSFERS_ENABLED) return markPayoutActionRequired(payout, 'Paystack Transfers are not enabled. No bank transfer was attempted.', actorId);
  if (!account) return markPayoutActionRequired(payout, 'The seller must save a verified Paystack bank recipient before the payout can be sent.', actorId);
  return initiatePaystackPayout(payout, account, actorId, false);
}

async function legacyReleaseEscrow(bookingId, how) {
  const bk = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!bk) return;
  // Compatibility path used only before SUPABASE_PAYOUTS_MIGRATION.sql is applied.
  const sellerCommission = Number(bk.sellerCommission ?? sellerCommissionFor(bk.price, Number(bk.commissionRate ?? DEFAULT_PRICING.sellerRate)));
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, { status: 'released', releasedAt: new Date().toISOString(), releaseMethod: how, updatedAt: new Date().toISOString() });
  await ledgerAdd(bk.sellerId, 'escrow_release', Number(bk.price || 0), `Escrow released — ${how}`);
  if (sellerCommission) await ledgerAdd(bk.sellerId, 'seller_commission', -sellerCommission, `Seller commission — booking ${bookingId}`);
  await companyLedgerAdd('commission', sellerCommission, `Seller commission — booking ${bookingId}`);
  const buyerCommission = Number(bk.buyerCommission ?? bk.commission ?? Math.round(Number(bk.price || 0) * 0.05));
  if (buyerCommission) await companyLedgerAdd('commission', buyerCommission, `Buyer commission — booking ${bookingId}`);
  const policy = await getRewardPolicy();
  await rewardAdd(bk.sellerId, policy.completedSale, 'completed_sale', 'Successful sale — buyer confirmed receipt');
  await notify(bk.sellerId, 'payment', 'Your payout is now in your CRI wallet', `The buyer confirmed receipt. Your payout for booking ${bookingId} is now available in your CRI wallet.`, { bookingId, itemId: bk.itemId, dedupeKey: `escrow-release-seller:${bookingId}` });
  await notify(bk.buyerId, 'transaction', 'Transaction completed', 'Your receipt was confirmed and escrow was released to the seller.', { bookingId, itemId: bk.itemId, dedupeKey: `escrow-release-buyer:${bookingId}` });
  await dbUpdate(TABLES.items, `id=eq.${bk.itemId}`, { status: 'sold', updatedAt: new Date().toISOString() });
}

async function releaseEscrow(bookingId, how, actorId = null) {
  if (await payoutSchemaAvailable()) return queuePayoutForBooking(bookingId, how, actorId);
  return legacyReleaseEscrow(bookingId, how);
}

async function markBookingPaidFromPaystack(booking, tx, reference, req = null, providerEventId = null, eventType = 'charge.success') {
  if (!booking) return null;
  const providerReference = String(reference || tx?.reference || '').slice(0, 180);
  const blockedTerminal = ['refunded', 'cancelled', 'declined'].includes(String(booking.status || '').toLowerCase()) || booking.paymentStatus === 'refunded';
  const alreadyPaid = ['paid', 'delivered', 'released', 'confirmed', 'refunded', 'cancelled', 'declined'].includes(booking.status) || ['paid', 'refunded'].includes(booking.paymentStatus);
  const paidAt = tx && (tx.paid_at || tx.paidAt) ? new Date(tx.paid_at || tx.paidAt) : new Date();
  const paidIso = Number.isNaN(paidAt.getTime()) ? new Date().toISOString() : paidAt.toISOString();
  const ready = await payoutSchemaAvailable();
  const patch = {
    status: alreadyPaid ? booking.status : 'paid',
    paidAt: booking.paidAt || (blockedTerminal ? null : paidIso),
    deliveryDeadline: booking.deliveryDeadline || (blockedTerminal ? null : new Date(new Date(booking.paidAt || paidIso).getTime() + 24 * 3600 * 1000).toISOString()),
    updatedAt: paidIso
  };
  if (ready) Object.assign(patch, {
    paymentProvider: booking.paymentProvider || 'paystack',
    paymentReference: booking.paymentReference || providerReference,
    paymentStatus: booking.paymentStatus === 'refunded' ? 'refunded' : 'paid',
    paymentVerifiedAt: booking.paymentVerifiedAt || paidIso,
    escrowStatus: booking.escrowStatus || (blockedTerminal ? 'payment_received_after_closure' : 'held'),
    payoutStatus: booking.payoutStatus || null
  });
  if (ready && await supportsPaymentFeeColumns() && booking.paymentAmount == null && tx.amount != null) {
    patch.paymentAmount = Math.round(Number(tx.amount) / 100);
  }
  let newlyPaid = !alreadyPaid && !blockedTerminal;
  if (newlyPaid) {
    const claimed = await dbUpdate(TABLES.bookings, `id=eq.${booking.id}&status=eq.active`, patch);
    newlyPaid = claimed.length > 0;
  } else {
    await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, patch);
  }
  if (ready) {
    const eventId = providerEventId || `verify:${String(providerReference || booking.id).slice(0, 160)}`;
    await paymentEventOnce({
      bookingId: booking.id, providerEventId: eventId, eventType,
      reference: providerReference,
      providerTransactionId: tx.id == null ? null : String(tx.id), status: 'processed',
      amount: tx.amount == null ? null : Number(tx.amount), currency: tx.currency || 'NGN',
      payload: safePaymentPayload(tx)
    });
    await paymentEventProcessed(eventId, 'processed');
  }
  if (newlyPaid) {
    await notify(booking.sellerId, 'payment', 'Payment received in escrow', 'The buyer completed payment for your listing. Provide safe delivery details and mark the item delivered when ready.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `payment:${booking.id}` });
    await notify(booking.buyerId, 'payment', 'Payment received', 'Your payment was verified and is protected in CRI escrow until you confirm receipt.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `payment-buyer:${booking.id}` });
    if (req) await logVicx(booking.buyerId, (await dbFindOne(TABLES.profiles, `id=eq.${booking.buyerId}`))?.email || 'unknown', 'payment_verified', req, `Paystack ${providerReference}`);
  }
  if (blockedTerminal || (booking.paymentReference && providerReference && booking.paymentReference !== providerReference)) {
    await notifyAdmins('payment', 'Paystack payment needs reconciliation', `A successful Paystack charge ${providerReference || 'without a reference'} was received for booking ${booking.id}, but the booking is already closed or has another payment reference. No additional release was created.`, { bookingId: booking.id, dedupeKey: `payment-reconciliation:${booking.id}:${providerReference}` });
  }
  return await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`);
}

function validPaystackSignature(raw, signature) {
  if (!PAYSTACK_SECRET_KEY || !signature) return false;
  const expected = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(raw).digest('hex');
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handlePaystackWebhook(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'Method not allowed.');
  if (!PAYSTACK_SECRET_KEY) return fail(res, 503, 'Paystack webhook verification is not configured.');
  const raw = await readRawBody(req);
  if (!validPaystackSignature(raw, req.headers['x-paystack-signature'])) return fail(res, 401, 'Invalid Paystack signature.');
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return fail(res, 400, 'Invalid webhook payload.'); }
  if (!await payoutSchemaAvailable()) return fail(res, 503, 'Payout audit migration is not applied.');
  const type = String(event.event || '').slice(0, 80);
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  const eventId = `${type}:${data.id || data.transfer_code || data.reference || crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)}`.slice(0, 180);

  if (type === 'charge.success' || type === 'charge.failed') {
    const reference = String(data.reference || '').slice(0, 180);
    const bookingId = data.metadata && data.metadata.booking_id ? String(data.metadata.booking_id) : '';
    const booking = bookingId ? await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`) : (reference ? await dbFindOne(TABLES.bookings, `paymentReference=eq.${encodeURIComponent(reference)}`) : null);
    const prior = await optionalFindOne(TABLES.paymentEvents, `providerEventId=eq.${encodeURIComponent(eventId)}`);
    if (prior && prior.processedAt) return ok(res, { received: true, duplicate: true });
    const validAmount = booking && Number(data.amount) === expectedPaymentAmount(booking) * 100 && String(data.currency || 'NGN') === 'NGN';
    const feeMismatch = validAmount && providerFeeMismatch(booking, data);
    await paymentEventOnce({
      bookingId: booking?.id || null, providerEventId: eventId, eventType: type, reference,
      providerTransactionId: data.id == null ? null : String(data.id), status: validAmount && !feeMismatch ? 'received' : feeMismatch ? 'fee_mismatch' : 'rejected',
      amount: data.amount == null ? null : Number(data.amount), currency: data.currency || null,
      payload: safePaymentPayload(data)
    });
    if (type === 'charge.success' && validAmount && !feeMismatch) {
      await markBookingPaidFromPaystack(booking, data, reference, null, eventId, type);
      await paymentEventProcessed(eventId, 'processed');
    } else {
      await paymentEventProcessed(eventId, feeMismatch ? 'fee_mismatch' : type === 'charge.failed' ? 'failed' : validAmount ? 'processed' : 'rejected');
      if (feeMismatch) await notifyAdmins('payment', 'Paystack fee mismatch requires review', `Paystack reported a collection fee different from the stored checkout fee for booking ${booking.id}. Payment was not released into the normal escrow flow.`, { bookingId: booking.id, dedupeKey: `payment-fee-mismatch:${booking.id}:${eventId}` });
    }
    return ok(res, { received: true });
  }

  if (['refund.pending', 'refund.processing', 'refund.needs-attention', 'refund.processed', 'refund.failed'].includes(type)) {
    const refundData = { ...data, status: data.status || type.slice('refund.'.length) };
    const safe = safeRefundPayload(refundData);
    let bookingByRefund = null;
    if (safe.reference && await supportsRefundColumns()) bookingByRefund = await dbFindOne(TABLES.bookings, `refundReference=eq.${encodeURIComponent(String(safe.reference))}`);
    const booking = bookingByRefund || (safe.transactionReference
      ? await dbFindOne(TABLES.bookings, `paymentReference=eq.${encodeURIComponent(String(safe.transactionReference))}`)
      : null);
    const prior = await optionalFindOne(TABLES.paymentEvents, `providerEventId=eq.${encodeURIComponent(eventId)}`);
    if (prior && prior.processedAt) return ok(res, { received: true, duplicate: true });
    await paymentEventOnce({ bookingId: booking?.id || null, providerEventId: eventId, eventType: type, reference: safe.reference || safe.transactionReference, providerTransactionId: safe.transactionReference, status: normalizedRefundStatus(safe.status), amount: safe.amount, currency: safe.currency || 'NGN', payload: safe });
    if (booking && await supportsRefundColumns()) {
      await applyProviderRefundState(booking, refundData, booking.refundReason || 'Provider refund update');
      await paymentEventProcessed(eventId, normalizedRefundStatus(safe.status));
      return ok(res, { received: true, matched: true });
    }
    await paymentEventProcessed(eventId, 'unmatched');
    await notifyAdmins('payment', 'Unmatched Paystack refund webhook', `Paystack sent ${type} for refund ${safe.reference || safe.id || 'unknown'}, but CRI has no reconciled booking/refund record.`, { dedupeKey: `unmatched-refund:${eventId}` });
    return ok(res, { received: true, matched: false });
  }

  if (['transfer.success', 'transfer.failed', 'transfer.reversed'].includes(type)) {
    const reference = String(data.reference || '').slice(0, 180);
    const transferCode = String(data.transfer_code || '').slice(0, 120);
    const prior = await optionalFindOne(TABLES.payoutEvents, `providerEventId=eq.${encodeURIComponent(eventId)}`);
    if (prior && prior.processedAt) return ok(res, { received: true, duplicate: true });
    const payout = reference
      ? await dbFindOne(TABLES.payouts, `reference=eq.${encodeURIComponent(reference)}`)
      : (transferCode ? await dbFindOne(TABLES.payouts, `providerTransferCode=eq.${encodeURIComponent(transferCode)}`) : null);
    await payoutEventOnce({ payoutId: payout?.id || null, bookingId: payout?.bookingId || null, providerEventId: eventId, eventType: type, status: 'received', payload: safeProviderPayload(data) });
    if (!payout) {
      await payoutEventProcessed(eventId, 'unmatched');
      await notifyAdmins('payment', 'Unmatched Paystack transfer webhook', `Paystack sent ${type} for reference ${reference || transferCode || 'unknown'}, but CRI has no matching payout.`, { dedupeKey: `unmatched-transfer:${eventId}` });
      return ok(res, { received: true, matched: false });
    }
    const next = type === 'transfer.success' ? 'successful' : type === 'transfer.reversed' ? 'reversed' : 'failed';
    if (next === 'successful') await settleSuccessfulPayout(payout, data, type, eventId);
    else await markPayoutState(payout, next, String(data.reason || data.message || type).slice(0, 300), data, type, eventId);
    return ok(res, { received: true, matched: true });
  }

  return ok(res, { received: true, ignored: true });
}

function payoutAccountOut(account) {
  if (!account) return null;
  return {
    id: account.id, provider: account.provider, recipientCode: account.recipientCode,
    bankCode: account.bankCode, bankName: account.bankName, accountName: account.accountName,
    accountNumberLast4: account.accountNumberLast4, currency: account.currency,
    status: account.status, createdAt: account.createdAt, updatedAt: account.updatedAt
  };
}

async function savePayoutAccount(profileId, body) {
  if (!PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured on the server.');
  const accountNumber = String(body.accountNumber || '').replace(/\D/g, '');
  const bankCode = String(body.bankCode || '').trim().slice(0, 40);
  const bankName = String(body.bankName || '').trim().slice(0, 120);
  if (!/^\d{10}$/.test(accountNumber)) throw new Error('Enter a valid 10-digit Nigerian bank account number.');
  if (!bankCode) throw new Error('Select a bank.');
  const resolved = await paystackRequest('GET', `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`);
  const resolvedData = resolved.data || {};
  const accountName = String(resolvedData.account_name || '').trim().slice(0, 160);
  if (!accountName) throw new Error('Paystack could not verify that bank account.');
  const recipient = await paystackRequest('POST', '/transferrecipient', {
    type: 'nuban', name: accountName, account_number: accountNumber, bank_code: bankCode, currency: 'NGN'
  });
  const recipientData = recipient.data || {};
  const recipientCode = String(recipientData.recipient_code || '').trim();
  if (!recipientCode) throw new Error('Paystack did not return a recipient code.');
  const payload = {
    profileId, provider: 'paystack', recipientCode, bankCode, bankName,
    accountName, accountNumberLast4: accountNumber.slice(-4), currency: 'NGN', status: 'active',
    providerData: { recipientCode, accountName, accountNumberLast4: accountNumber.slice(-4), bankCode, bankName },
    updatedAt: new Date().toISOString()
  };
  const existing = await dbFindOne(TABLES.payoutAccounts, `profileId=eq.${profileId}&provider=eq.paystack`);
  const saved = existing
    ? (await dbUpdate(TABLES.payoutAccounts, `id=eq.${existing.id}`, payload))[0]
    : (await dbInsert(TABLES.payoutAccounts, { ...payload, createdAt: new Date().toISOString() }))[0];
  return payoutAccountOut(saved || { ...existing, ...payload });
}

async function verifyProviderPayout(payout, actorId = null) {
  if (!PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured on the server.');
  try {
    const result = await paystackRequest('GET', `/transfer/verify/${encodeURIComponent(payout.reference)}`);
    const data = result.data || {};
    const providerStatus = String(data.status || '').toLowerCase();
    const next = providerStatus === 'success' ? 'successful'
      : providerStatus === 'pending' ? 'pending'
      : providerStatus === 'otp' ? 'otp'
      : providerStatus === 'failed' ? 'failed'
      : providerStatus === 'reversed' ? 'reversed'
      : 'manual_review';
    if (next === 'successful') return settleSuccessfulPayout(payout, data, 'admin.transfer.verify.success', `admin:verify:${payout.id}:${Date.now()}`, actorId);
    return markPayoutState(payout, next, String(data.reason || data.message || 'Provider status checked by administrator').slice(0, 300), data, 'admin.transfer.verify', `admin:verify:${payout.id}:${Date.now()}`, actorId);
  } catch (e) {
    // A provider 404/"not found" is evidence that this reference has no
    // transfer record. It is the only condition that permits a safe retry.
    const message = safeProviderError(e);
    if (e.statusCode === 404 || /not found|does not exist|invalid transfer/i.test(message)) {
      return markPayoutState(payout, 'manual_review', 'Paystack returned no transfer record for this reference; administrator review is required before retry.', { status: 'not_found', reference: payout.reference }, 'admin.transfer.verify.not_found', `admin:verify:${payout.id}:${Date.now()}`, actorId);
    }
    throw e;
  }
}

async function retryPayoutAfterProviderCheck(payout, actorId = null) {
  if (!PAYSTACK_SECRET_KEY || !PAYSTACK_TRANSFERS_ENABLED) throw new Error('Paystack Transfers are not enabled.');
  if (payout.status === 'successful') throw new Error('This payout is already successful; no retry is allowed.');
  let result;
  try {
    result = await paystackRequest('GET', `/transfer/verify/${encodeURIComponent(payout.reference)}`);
  } catch (e) {
    const message = safeProviderError(e);
    if (!(e.statusCode === 404 || /not found|does not exist|invalid transfer/i.test(message))) throw new Error(`Paystack status could not be verified: ${message}`);
    result = { data: { status: 'not_found', reference: payout.reference } };
  }
  const providerData = result.data || {};
  const providerStatus = String(providerData.status || '').toLowerCase();
  if (providerStatus === 'success') return settleSuccessfulPayout(payout, providerData, 'admin.retry.verify.success', `admin:retry-verify:${payout.id}:${Date.now()}`, actorId);
  if (!['failed', 'reversed', 'abandoned', 'not_found'].includes(providerStatus)) {
    await markPayoutState(payout, providerStatus === 'pending' ? 'pending' : providerStatus === 'otp' ? 'otp' : 'manual_review', 'Provider status is not conclusive; no retry was sent.', providerData, 'admin.retry.blocked', `admin:retry-blocked:${payout.id}:${Date.now()}`, actorId);
    throw new Error(`Retry blocked: Paystack status is ${providerStatus || 'unknown'}.`);
  }
  const checked = await markPayoutState(payout, providerStatus === 'reversed' ? 'reversed' : 'failed', `Administrator verified provider status ${providerStatus}; retrying with the same reference.`, providerData, 'admin.retry.verified_failure', `admin:retry-verified:${payout.id}:${Date.now()}`, actorId);
  const account = await dbFindOne(TABLES.payoutAccounts, `profileId=eq.${checked.sellerId}&provider=eq.paystack&status=eq.active`);
  if (!account) throw new Error('The seller has no active verified Paystack recipient.');
  return initiatePaystackPayout(checked, account, actorId, true);
}

async function adminPayoutMonitor() {
  const bookings = await dbFind(TABLES.bookings, 'order=created_at.desc&limit=500');
  const users = await dbFind(TABLES.profiles, 'limit=2000', 'id,name,email');
  const userMap = Object.fromEntries(users.map(u => [u.id, u]));
  const rows = [];
  const ready = await payoutSchemaAvailable();
  const ledger = await dbFind(TABLES.walletLedger, 'order=created_at.asc&limit=5000');
  const paymentEvents = await dbFind(TABLES.vicxEvents, 'event=eq.payment_verified&order=at.desc&limit=500');
  if (ready) {
    const payouts = await dbFind(TABLES.payouts, 'order=updated_at.desc&limit=500');
    const accounts = await dbFind(TABLES.payoutAccounts, 'status=eq.active&limit=2000');
    const accountMap = Object.fromEntries(accounts.map(a => [a.profileId, a]));
    for (const p of payouts) {
      const b = bookings.find(x => x.id === p.bookingId);
      const seller = userMap[p.sellerId] || {};
      rows.push({
        ...p, bookingStatus: b?.status || null, itemId: b?.itemId || null, itemTitle: null,
        paymentReference: b?.paymentReference || null, paymentProvider: b?.paymentProvider || null,
        sellerName: seller.name || 'Deleted account', sellerEmail: seller.email || 'unknown',
        payoutAccount: payoutAccountOut(accountMap[p.sellerId] || null),
        explanation: p.status === 'successful' ? 'Provider-confirmed bank payout.' : p.status === 'action_required' ? (p.failureMessage || 'Payout is waiting for setup or administrator action.') : p.status === 'manual_review' ? (p.failureMessage || 'Provider response is inconclusive; verify before retrying.') : null
      });
    }
    const known = new Set(payouts.map(p => p.bookingId));
    for (const b of bookings.filter(x => x.status === 'released' && !known.has(x.id))) {
      const seller = userMap[b.sellerId] || {};
      const release = ledger.find(x => x.profileId === b.sellerId && x.type === 'escrow_release' && (String(x.note || '').includes(b.id) || (Number(x.amount) === Number(b.price) && b.releasedAt && Math.abs(new Date(x.createdAt).getTime() - new Date(b.releasedAt).getTime()) <= 60 * 60 * 1000)));
      const paymentEvent = paymentEvents.find(x => String(x.note || '').includes(b.id));
      const collectionReference = paymentEvent ? (String(paymentEvent.note || '').match(/Paystack\s+(\S+)/) || [])[1] || null : b.paymentReference || null;
      rows.push({ id: `legacy:${b.id}`, bookingId: b.id, sellerId: b.sellerId, amount: Number(b.price || 0) - Number(b.sellerCommission || 0), status: release ? 'wallet_credited_legacy' : 'legacy_untracked', bookingStatus: b.status, sellerName: seller.name || 'Deleted account', sellerEmail: seller.email || 'unknown', collectionReference, transferReference: null, ledgerReleaseId: release?.id || null, explanation: release ? 'Historical release credited the seller internal wallet before normalized payouts existed. No withdrawal or provider bank transfer is evidenced.' : 'Historical released booking has no normalized payout row. Inspect the wallet ledger and provider dashboard before treating it as a bank payout.' });
    }
    return { migrationApplied: true, rows, transfersEnabled: PAYSTACK_TRANSFERS_ENABLED, secretConfigured: !!PAYSTACK_SECRET_KEY };
  }

  for (const b of bookings) {
    const seller = userMap[b.sellerId] || {};
    const release = ledger.find(x => x.profileId === b.sellerId && x.type === 'escrow_release' && (String(x.note || '').includes(b.id) || (Number(x.amount) === Number(b.price) && b.releasedAt && Math.abs(new Date(x.createdAt).getTime() - new Date(b.releasedAt).getTime()) <= 60 * 60 * 1000)));
    const commission = ledger.find(x => x.profileId === b.sellerId && x.type === 'seller_commission' && String(x.note || '').includes(b.id));
    const paymentEvent = paymentEvents.find(x => String(x.note || '').includes(b.id));
    const collectionReference = paymentEvent ? (String(paymentEvent.note || '').match(/Paystack\s+(\S+)/) || [])[1] || null : null;
    rows.push({
      id: `legacy:${b.id}`, bookingId: b.id, sellerId: b.sellerId,
      amount: Number(b.price || 0) - Number(b.sellerCommission || 0), status: release ? 'wallet_credited' : (b.status === 'paid' || b.status === 'delivered' || b.status === 'overdue' ? 'escrow_held' : b.status),
      bookingStatus: b.status, sellerName: seller.name || 'Deleted account', sellerEmail: seller.email || 'unknown',
      collectionReference, transferReference: null, withdrawalId: null,
      ledgerReleaseId: release?.id || null, ledgerCommissionId: commission?.id || null,
      explanation: release ? 'Legacy flow credited the seller internal wallet. No withdrawal row or provider bank transfer exists; this is not evidence of a bank credit.' : b.status === 'released' ? 'Booking is released but the legacy payout trail is incomplete; do not mark the seller paid.' : 'Payment/escrow is still in the legacy booking flow.'
    });
  }
  return { migrationApplied: false, rows, transfersEnabled: false, secretConfigured: !!PAYSTACK_SECRET_KEY };
}

async function preparePayoutForRefund(bookingId) {
  if (!await payoutSchemaAvailable()) return;
  const payout = await dbFindOne(TABLES.payouts, `bookingId=eq.${bookingId}`);
  if (!payout) return;
  if (payout.status === 'successful') {
    const error = new Error('This booking already has a provider-confirmed payout; do not issue an automatic refund.');
    error.statusCode = 409; throw error;
  }
  if (['pending', 'otp', 'manual_review'].includes(payout.status)) {
    const error = new Error('The payout provider status is not conclusive. Verify the transfer before authorizing a refund.');
    error.statusCode = 409; throw error;
  }
  if (['queued', 'action_required', 'failed', 'reversed'].includes(payout.status)) {
    const at = new Date().toISOString();
    await dbUpdate(TABLES.payouts, `id=eq.${payout.id}`, { status: 'refunded', providerStatus: payout.providerStatus || null, failureMessage: 'Payout cancelled before a provider-confirmed success; escrow refund authorized.', updatedAt: at });
    await payoutEventOnce({ payoutId: payout.id, bookingId, eventType: 'payout.cancelled_for_refund', status: 'processed', payload: { previousStatus: payout.status } });
  }
}

async function completeProviderRefund(booking, refundData, resolvedBy = null) {
  if (!booking || !await supportsRefundColumns()) return null;
  const current = await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`);
  if (!current) return null;
  if (current.paymentStatus === 'refunded' && current.refundStatus === 'processed') return current;
  const safe = safeRefundPayload(refundData);
  const at = new Date().toISOString();
  const patch = {
    status: 'refunded', paymentStatus: 'refunded', escrowStatus: 'refund_completed', payoutStatus: null,
    refundStatus: 'processed', refundProviderId: safe.id || current.refundProviderId || null,
    refundReference: current.refundReference || safe.reference || null,
    refundCompletedAt: current.refundCompletedAt || at, refundFailureReason: null,
    refundReason: current.refundReason || 'Provider refund processed', updatedAt: at
  };
  if (resolvedBy) { patch.refundResolvedBy = resolvedBy; patch.refundResolvedAt = at; }
  const claimed = await dbUpdate(TABLES.bookings, `id=eq.${current.id}&status=neq.refunded`, patch);
  if (!claimed.length) return await dbFindOne(TABLES.bookings, `id=eq.${current.id}`);
  const eventId = `refund:processed:${safe.id || safe.reference || current.id}`.slice(0, 180);
  await paymentEventOnce({ bookingId: current.id, providerEventId: eventId, eventType: 'refund.processed', reference: safe.reference || current.refundReference || current.paymentReference, providerTransactionId: safe.transactionReference, status: 'processed', amount: safe.amount, currency: safe.currency || 'NGN', payload: safe });
  await paymentEventProcessed(eventId, 'processed');
  await notify(current.buyerId, 'payment', 'Paystack refund processed', 'Your authorized refund was processed by Paystack. The provider or your bank may take additional time to return the funds to the original payment method.', { bookingId: current.id, itemId: current.itemId, dedupeKey: `provider-refund-processed:${current.id}` });
  await notify(current.sellerId, 'transaction', 'Booking refunded', 'This booking was refunded under the CRI dispute process. No seller payout was completed.', { bookingId: current.id, itemId: current.itemId, dedupeKey: `escrow-refund-seller:${current.id}` });
  return await dbFindOne(TABLES.bookings, `id=eq.${current.id}`);
}

async function applyProviderRefundState(booking, refundData, why, resolvedBy = null) {
  if (!booking || !await supportsRefundColumns()) return null;
  const safe = safeRefundPayload(refundData);
  const state = normalizedRefundStatus(safe.status);
  if (state === 'processed') return completeProviderRefund(booking, refundData, resolvedBy);
  const at = new Date().toISOString();
  const paymentStatus = ['pending', 'processing', 'needs-attention'].includes(state) ? 'refund_pending' : booking.paymentStatus || 'paid';
  const escrowStatus = ['failed', 'needs-attention', 'manual_review'].includes(state) ? 'refund_review' : 'refund_requested';
  const patch = {
    status: booking.status === 'refunded' ? booking.status : 'refund_requested',
    paymentStatus, escrowStatus, payoutStatus: null,
    refundStatus: state, refundProviderId: safe.id || booking.refundProviderId || null,
    refundReference: booking.refundReference || safe.reference || null,
    refundRequestedAt: booking.refundRequestedAt || at,
    refundFailureReason: state === 'failed' || state === 'needs-attention' || state === 'manual_review' ? (safe.reason || why || 'Provider refund requires review') : null,
    refundReason: why || booking.refundReason || 'Authorized provider refund', updatedAt: at
  };
  if (resolvedBy) { patch.refundResolvedBy = resolvedBy; patch.refundResolvedAt = at; }
  await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, patch);
  const eventId = `refund:${state}:${safe.id || safe.reference || booking.id}`.slice(0, 180);
  await paymentEventOnce({ bookingId: booking.id, providerEventId: eventId, eventType: `refund.${state}`, reference: safe.reference || booking.refundReference || booking.paymentReference, providerTransactionId: safe.transactionReference, status: state, amount: safe.amount, currency: safe.currency || 'NGN', payload: safe });
  await paymentEventProcessed(eventId, state);
  if (['pending', 'processing'].includes(state)) {
    await notify(booking.buyerId, 'payment', 'Refund requested from Paystack', 'Your authorized refund is with Paystack. The funds will return to the original payment method after provider processing.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `provider-refund-status:${booking.id}:${state}` });
  }
  if (state === 'failed' || state === 'needs-attention' || state === 'manual_review') {
    await notifyAdmins('payment', 'Paystack refund needs review', `Paystack refund for booking ${booking.id} is ${state}. No wallet credit was created and no seller payout was completed.`, { bookingId: booking.id, dedupeKey: `provider-refund-review:${booking.id}:${state}` });
    await notify(booking.buyerId, 'payment', 'Refund needs CRI review', 'Paystack could not complete the refund automatically. CRI support must reconcile the provider status before any retry.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `provider-refund-buyer-review:${booking.id}:${state}` });
  }
  return await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`);
}

async function requestProviderRefund(booking, why, resolvedBy = null) {
  if (!await supportsRefundColumns()) throw new Error('Provider refunds require SUPABASE_REFUNDS_MIGRATION.sql before any refund is authorized.');
  if (!PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured; no provider refund was attempted.');
  if (!booking.paymentReference) throw new Error('The Paystack collection reference is missing; provider refund requires administrator reconciliation.');
  const refundReference = booking.refundReference || `cri_refund_${String(booking.id).replace(/-/g, '')}`;
  const rawExistingState = String(booking.refundStatus || '').toLowerCase();
  const existingState = rawExistingState ? normalizedRefundStatus(rawExistingState) : null;
  if (['pending', 'processing', 'needs-attention'].includes(existingState)) return await applyProviderRefundState(booking, { reference: refundReference, status: existingState }, why, resolvedBy);
  if (['failed', 'manual_review', 'processed'].includes(existingState)) throw new Error(`Refund ${refundReference} is ${existingState}; verify the provider record before any retry.`);
  const requestAt = new Date().toISOString();
  await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: booking.status === 'refunded' ? booking.status : 'refund_requested', escrowStatus: 'refund_review', payoutStatus: null, refundReference, refundStatus: 'manual_review', refundFailureReason: 'Refund request started; awaiting provider response.', refundReason: why || 'Authorized provider refund', updatedAt: requestAt });
  await preparePayoutForRefund(booking.id);
  await paymentEventOnce({ bookingId: booking.id, providerEventId: `refund:request:${refundReference}`.slice(0, 180), eventType: 'refund.requested', reference: refundReference, status: 'received', amount: expectedPaymentAmount(booking) * 100, currency: 'NGN', payload: { reference: refundReference, transactionReference: booking.paymentReference, reason: why || 'Authorized provider refund' } });
  let result;
  try {
    result = await paystackRequest('POST', '/refund', {
      transaction: booking.paymentReference,
      amount: expectedPaymentAmount(booking) * 100,
      currency: 'NGN',
      reference: refundReference,
      customer_note: 'CRI Campus Thrift Hub authorized refund',
      merchant_note: String(why || 'CRI authorized refund').slice(0, 180)
    });
  } catch (e) {
    // A timeout or 409 is not proof that no refund exists. A deterministic
    // reference allows a later administrator reconciliation without creating a
    // second refund request.
    if (e.statusCode === 409 || /already exists/i.test(String(e.message || ''))) {
      const lookup = await paystackRequest('GET', `/refund?reference=${encodeURIComponent(refundReference)}`);
      const row = Array.isArray(lookup.data) ? lookup.data[0] : lookup.data;
      if (row) return applyProviderRefundState(booking, { ...row, reference: row.reference || refundReference }, why, resolvedBy);
    }
    if (await supportsRefundColumns()) {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'refund_requested', escrowStatus: 'refund_review', refundStatus: 'manual_review', refundReference, refundFailureReason: safeProviderError(e), refundReason: why || 'Authorized provider refund', updatedAt: new Date().toISOString() });
      await paymentEventOnce({ bookingId: booking.id, providerEventId: `refund:request-unknown:${refundReference}`.slice(0, 180), eventType: 'refund.request_unknown', reference: refundReference, status: 'manual_review', amount: expectedPaymentAmount(booking) * 100, currency: 'NGN', payload: { reason: safeProviderError(e) } });
    }
    throw new Error(`Provider refund response is inconclusive; verify refund ${refundReference} in Paystack before retrying.`);
  }
  return applyProviderRefundState(booking, { ...(result.data || {}), reference: (result.data && result.data.reference) || refundReference }, why, resolvedBy);
}

async function verifyProviderRefund(booking, actorId = null) {
  if (!booking || !await supportsRefundColumns()) throw new Error('Provider refund audit migration is not applied.');
  if (!PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured on the server.');
  if (!booking.refundReference) throw new Error('No provider refund reference exists for this booking.');
  const result = await paystackRequest('GET', `/refund?reference=${encodeURIComponent(booking.refundReference)}`);
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!row) {
    const at = new Date().toISOString();
    await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { refundStatus: 'manual_review', escrowStatus: 'refund_review', refundFailureReason: 'Paystack returned no refund record for the stored reference.', updatedAt: at });
    await paymentEventOnce({ bookingId: booking.id, providerEventId: `refund:verify:not-found:${booking.refundReference}`.slice(0, 180), eventType: 'refund.verify.not_found', reference: booking.refundReference, status: 'manual_review', amount: expectedPaymentAmount(booking) * 100, currency: 'NGN', payload: { reference: booking.refundReference, status: 'not_found' } });
    throw new Error('Paystack returned no refund record for the stored reference; manual reconciliation is required.');
  }
  return applyProviderRefundState(booking, row, booking.refundReason || 'Administrator verified provider refund', actorId);
}

async function refundEscrow(bookingId, why, resolvedBy = null) {
  const bk = await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
  if (!bk) return null;
  const providerPayment = String(bk.paymentProvider || '').toLowerCase() === 'paystack' && !!bk.paymentReference;
  // Provider refunds claim the booking before touching a local payout row. This
  // closes the transfer/refund race window: a concurrent transfer webhook sees
  // refundStatus=manual_review and fails closed instead of settling the seller.
  if (providerPayment) return requestProviderRefund(bk, why, resolvedBy);
  await preparePayoutForRefund(bookingId);
  const patch = { status: 'refunded', updatedAt: new Date().toISOString(), refundReason: why || 'fraud case' };
  if (await payoutSchemaAvailable()) Object.assign(patch, { paymentStatus: 'refunded', escrowStatus: 'refund_completed', payoutStatus: null });
  if (resolvedBy) { patch.refundResolvedBy = resolvedBy; patch.refundResolvedAt = new Date().toISOString(); }
  await dbUpdate(TABLES.bookings, `id=eq.${bookingId}`, patch);
  await ledgerAdd(bk.buyerId, 'escrow_refund', expectedPaymentAmount(bk), `Escrow released to buyer wallet — ${why || 'fraud case'}`);
  await notify(bk.buyerId, 'payment', 'Escrow refunded to CRI wallet', 'This compatibility-flow refund was credited to your CRI wallet. Paystack payments are returned through Paystack, not an internal wallet.', { bookingId, itemId: bk.itemId, dedupeKey: `escrow-refund-buyer:${bookingId}` });
  await notify(bk.sellerId, 'transaction', 'Booking refunded', 'This booking was refunded under the CRI dispute process. Contact support if you need help reviewing it.', { bookingId, itemId: bk.itemId, dedupeKey: `escrow-refund-seller:${bookingId}` });
  return await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`);
}

/* ---------------- image/video upload to Supabase Storage ---------------- */
async function saveDataUrl(dataUrl, bucket = 'item-photos') {
  const m = /^data:(image\/(?:jpeg|png|webp|gif)|video\/(?:mp4|webm|ogg|quicktime));base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!m) throw new Error('Only JPG, PNG, WEBP, GIF, MP4, WEBM or MOV files are allowed.');
  const contentType = m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  const isVideo = contentType.startsWith('video/');
  const maxBytes = isVideo ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
  if (buf.length > maxBytes) throw new Error(`Each ${isVideo ? 'video' : 'image'} must be under ${isVideo ? 50 : 10}MB.`);
  const ext = contentType === 'image/jpeg' ? '.jpg' : contentType === 'image/png' ? '.png' : contentType === 'image/webp' ? '.webp' : contentType === 'image/gif' ? '.gif' : contentType === 'video/mp4' ? '.mp4' : contentType === 'video/webm' ? '.webm' : contentType === 'video/quicktime' ? '.mov' : '.ogg';
  const name = `${bucket === 'item-photos' ? 'img' : 'vid'}_${crypto.randomBytes(8).toString('hex')}${ext}`;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${name}`, {
    method: 'POST',
    headers: supabaseApiHeaders(SUPABASE_SERVICE_ROLE_KEY, {
  'Content-Type': contentType,
  'x-upsert': 'true'
}),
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
const MAX_BODY = 100 * 1024 * 1024;
const MAX_PHOTOS = 4;
const TNC_VERSION = '3.0';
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
const DEFAULT_PRICING = { buyerRate: 1, sellerRate: 2.5, buyerFreePurchases: 3, currency: 'NGN' };
const SUPPORT_CONTACT = Object.freeze({
  phone: '07040755204',
  email: 'classicresourceinnovationltd@gmail.com',
  whatsapp: '2347040755204'
});
const SETTINGS_CACHE_MS = 30 * 1000;
const DIRECTORY_CACHE_MS = 60 * 1000;
let pricingCache = null;
let pricingLoad = null;
let directoryCache = null;
let directoryLoad = null;
const NIGERIAN_STATES = ['Abia','Adamawa','Akwa Ibom','Anambra','Bauchi','Bayelsa','Benue','Borno','Cross River','Delta','Ebonyi','Edo','Ekiti','Enugu','Gombe','Imo','Jigawa','Kaduna','Kano','Katsina','Kebbi','Kogi','Kwara','Lagos','Nasarawa','Niger','Ogun','Ondo','Osun','Oyo','Plateau','Rivers','Sokoto','Taraba','Yobe','Zamfara','Federal Capital Territory'];
const STATIC_INSTITUTIONS = [
  { name: 'Chukwuemeka Odumegwu Ojukwu University (COOU)', state: 'Anambra', type: 'university', campuses: ['Igbariam Campus', 'Awka Campus', 'Uli Campus'] },
  { name: 'Nnamdi Azikiwe University (UNIZIK)', state: 'Anambra', type: 'university', campuses: ['Awka Campus', 'Nnewi Campus'] },
  { name: 'Federal Polytechnic Oko', state: 'Anambra', type: 'polytechnic', campuses: ['Oko Campus', 'Umunze Campus'] },
  { name: 'Nwafor Orizu College of Education', state: 'Anambra', type: 'college_of_education', campuses: ['Nsugbe Campus'] },
  { name: 'Anambra State Polytechnic', state: 'Anambra', type: 'polytechnic', campuses: ['Mgbakwu Campus'] },
  { name: 'Tansian University', state: 'Anambra', type: 'university', campuses: ['Umunya Campus'] }
];

async function getPricing() {
  const nowMs = Date.now();
  if (pricingCache && pricingCache.expiresAt > nowMs) return { ...pricingCache.value };
  if (pricingLoad) return pricingLoad;
  pricingLoad = (async () => {
    // The current CRI policy is intentionally fixed: a buyer's first three
    // qualifying purchases are fee-free, then buyer commission is 1%; sellers
    // pay exactly 2.5%. The settings row is still read for migration health, but
    // stale values must never leak into a new transaction.
    let policy = { ...DEFAULT_PRICING };
    try {
      const row = await dbFindOne(TABLES.settings, 'key=eq.pricing');
      const value = row && row.value ? row.value : null;
      if (value && Number(value.buyerRate) === DEFAULT_PRICING.buyerRate && Number(value.sellerRate) === DEFAULT_PRICING.sellerRate && Number(value.buyerFreePurchases) === DEFAULT_PRICING.buyerFreePurchases) {
        policy = { ...DEFAULT_PRICING };
      }
    } catch (e) {}
    pricingCache = { value: policy, expiresAt: Date.now() + SETTINGS_CACHE_MS };
    return { ...policy };
  })().finally(() => { pricingLoad = null; });
  return pricingLoad;
}

let bookingPurchaseNumberSupported = null;
let paymentFeeColumnsSupported = null;
let refundColumnsSupported = null;
async function supportsPaymentFeeColumns() {
  if (paymentFeeColumnsSupported !== null) return paymentFeeColumnsSupported;
  try {
    await sb.select(TABLES.bookings, 'select=payment_amount,payment_fee,payment_fee_model,payment_fee_rate&limit=1');
    paymentFeeColumnsSupported = true;
  } catch (e) {
    paymentFeeColumnsSupported = false;
  }
  return paymentFeeColumnsSupported;
}
async function supportsRefundColumns() {
  if (refundColumnsSupported !== null) return refundColumnsSupported;
  try {
    await sb.select(TABLES.bookings, 'select=refund_status,refund_reference,refund_provider_id,refund_requested_at,refund_completed_at,refund_failure_reason&limit=1');
    refundColumnsSupported = true;
  } catch (e) {
    refundColumnsSupported = false;
  }
  return refundColumnsSupported;
}
async function supportsBookingPurchaseNumber() {
  if (bookingPurchaseNumberSupported !== null) return bookingPurchaseNumberSupported;
  try {
    await sb.select(TABLES.bookings, 'select=buyer_purchase_number&limit=1');
    bookingPurchaseNumberSupported = true;
  } catch (e) {
    // The additive migration may not be applied on an old preview. Fee splits
    // still work there; production migration adds the audit column.
    bookingPurchaseNumberSupported = false;
  }
  return bookingPurchaseNumberSupported;
}

const PURCHASE_SLOT_STATUSES = 'active,paid,delivered,overdue,refund_requested,released,confirmed';
async function buyerPurchaseCount(profileId) {
  if (!profileId) return 0;
  try {
    const rows = await dbFind(TABLES.bookings, `buyerId=eq.${profileId}&status=in.(${PURCHASE_SLOT_STATUSES})`, 'id,status');
    return rows.length;
  } catch (e) { return 0; }
}
async function getBuyerPricing(profileId) {
  const pricing = await getPricing();
  const purchasesMade = await buyerPurchaseCount(profileId);
  const purchasesRemaining = Math.max(0, pricing.buyerFreePurchases - purchasesMade);
  return {
    ...pricing,
    buyerPurchaseCount: purchasesMade,
    buyerPurchasesRemaining: purchasesRemaining,
    buyerRate: purchasesRemaining > 0 ? 0 : pricing.buyerRate
  };
}

function feeFor(price, rate) { return Math.round(Number(price || 0) * Number(rate || 0) / 100); }

async function getDirectory() {
  if (directoryCache && directoryCache.expiresAt > Date.now()) return directoryCache.value;
  if (directoryLoad) return directoryLoad;
  directoryLoad = (async () => {
    const rows = await optionalFind(TABLES.institutions, 'active=eq.true&order=name.asc');
    const institutions = rows.length ? rows.map(x => ({ ...x, campuses: Array.isArray(x.campuses) ? x.campuses : [] })) : STATIC_INSTITUTIONS;
    const value = { country: 'Nigeria', states: NIGERIAN_STATES, institutions };
    directoryCache = { value, expiresAt: Date.now() + DIRECTORY_CACHE_MS };
    return value;
  })().finally(() => { directoryLoad = null; });
  return directoryLoad;
}

function makeReferralCode(name) {
  const stem = String(name || 'CRI').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 5) || 'CRI';
  return `${stem}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  messages: true,
  transactions: true,
  offers: true,
  newItems: true,
  freeCorner: true,
  needs: true,
  rewards: true,
  appUpdates: true,
  browser: false,
  quietStart: '22:00',
  quietEnd: '07:00'
});
const NOTIFICATION_PREFERENCE_BY_TYPE = {
  message: 'messages',
  messages: 'messages',
  booking: 'transactions',
  payment: 'transactions',
  transaction: 'transactions',
  withdrawal: 'transactions',
  offer: 'offers',
  new_item: 'newItems',
  free_corner: 'freeCorner',
  need_request: 'needs',
  reward: 'rewards',
  review: 'rewards',
  announcement: 'appUpdates',
  ambassador: 'rewards'
};
const NOTIFICATION_COOLDOWN_MS = {
  message: 10 * 60 * 1000,
  // Market activity is immediate; only app announcements/tips are limited
  // to a 48-hour cadence.
  new_item: 0,
  announcement: 48 * 60 * 60 * 1000,
  reward: 15 * 60 * 1000,
  need_request: 10 * 60 * 1000
};
const APP_TIPS = [
  'Keep buyer and seller conversations inside CRI Messages so there is a clear record if you need support.',
  'Meet at a public campus landmark, inspect an item carefully, and confirm receipt only when you are satisfied.',
  'Complete your state, institution and campus in your profile to receive more relevant market alerts.',
  'Use the poster button on your listing to download a branded share image without exposing private contact details.',
  'The first three qualifying purchases have 0% buyer commission; later purchases carry the displayed buyer fee.',
  'For a safer sale, describe condition honestly, agree the meetup in Messages and never share your password or OTP.'
];
const notificationPreferenceCache = new Map();
let notificationTableAvailable = null;

function boolPreference(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1' || value === 1) return true;
  if (value === 'false' || value === '0' || value === 0) return false;
  return fallback;
}
function validQuietTime(value, fallback) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '')) ? String(value) : fallback;
}
function normalizeNotificationPreferences(value) {
  const source = value && typeof value === 'object' ? value : {};
  const legacyMarketing = source.marketing;
  return {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    messages: boolPreference(source.messages, DEFAULT_NOTIFICATION_PREFERENCES.messages),
    transactions: boolPreference(source.transactions, DEFAULT_NOTIFICATION_PREFERENCES.transactions),
    offers: boolPreference(source.offers, DEFAULT_NOTIFICATION_PREFERENCES.offers),
    newItems: boolPreference(source.newItems, legacyMarketing === undefined ? DEFAULT_NOTIFICATION_PREFERENCES.newItems : boolPreference(legacyMarketing, true)),
    freeCorner: boolPreference(source.freeCorner, DEFAULT_NOTIFICATION_PREFERENCES.freeCorner),
    needs: boolPreference(source.needs, DEFAULT_NOTIFICATION_PREFERENCES.needs),
    rewards: boolPreference(source.rewards, DEFAULT_NOTIFICATION_PREFERENCES.rewards),
    appUpdates: boolPreference(source.appUpdates, DEFAULT_NOTIFICATION_PREFERENCES.appUpdates),
    browser: boolPreference(source.browser, DEFAULT_NOTIFICATION_PREFERENCES.browser),
    quietStart: validQuietTime(source.quietStart, DEFAULT_NOTIFICATION_PREFERENCES.quietStart),
    quietEnd: validQuietTime(source.quietEnd, DEFAULT_NOTIFICATION_PREFERENCES.quietEnd)
  };
}
function sanitizeNotificationPreferences(value, existing = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const current = normalizeNotificationPreferences(existing);
  return normalizeNotificationPreferences({
    ...current,
    ...source,
    messages: source.messages === undefined ? current.messages : boolPreference(source.messages, current.messages),
    transactions: source.transactions === undefined ? current.transactions : boolPreference(source.transactions, current.transactions),
    offers: source.offers === undefined ? current.offers : boolPreference(source.offers, current.offers),
    newItems: source.newItems === undefined ? current.newItems : boolPreference(source.newItems, current.newItems),
    freeCorner: source.freeCorner === undefined ? current.freeCorner : boolPreference(source.freeCorner, current.freeCorner),
    needs: source.needs === undefined ? current.needs : boolPreference(source.needs, current.needs),
    rewards: source.rewards === undefined ? current.rewards : boolPreference(source.rewards, current.rewards),
    appUpdates: source.appUpdates === undefined ? current.appUpdates : boolPreference(source.appUpdates, current.appUpdates),
    browser: source.browser === undefined ? current.browser : boolPreference(source.browser, current.browser),
    quietStart: validQuietTime(source.quietStart, current.quietStart),
    quietEnd: validQuietTime(source.quietEnd, current.quietEnd)
  });
}
function notificationPreferenceKey(type) { return NOTIFICATION_PREFERENCE_BY_TYPE[type] || null; }
function missingNotificationTable(err) {
  return !!err && (err.supabaseCode === 'PGRST205' || /PGRST205|relation .*notifications.* does not exist|Could not find the table ['\"]?public\.notifications/i.test(String(err.supabaseBody || err.message || '')));
}
async function notificationFind(filter = '', select = '*') {
  if (notificationTableAvailable === false) return [];
  try {
    const rows = await dbFind(TABLES.notifications, filter, select);
    notificationTableAvailable = true;
    return rows;
  } catch (e) {
    if (missingNotificationTable(e)) {
      notificationTableAvailable = false;
      if (!notificationFind.warned) { console.warn('Notifications are unavailable until the notifications migration is applied.'); notificationFind.warned = true; }
      return [];
    }
    console.warn('Notification read skipped:', e.message);
    return [];
  }
}
async function notificationInsert(body) {
  if (notificationTableAvailable === false) return [];
  try {
    const rows = await dbInsert(TABLES.notifications, body);
    notificationTableAvailable = true;
    return rows;
  } catch (e) {
    if (missingNotificationTable(e)) {
      notificationTableAvailable = false;
      if (!notificationInsert.warned) { console.warn('Notifications are unavailable until the notifications migration is applied.'); notificationInsert.warned = true; }
    } else console.warn('Notification insert skipped:', e.message);
    return [];
  }
}
async function notificationUpdate(filter, body) {
  if (notificationTableAvailable === false) return [];
  try {
    const rows = await dbUpdate(TABLES.notifications, filter, body);
    notificationTableAvailable = true;
    return rows;
  } catch (e) {
    if (missingNotificationTable(e)) notificationTableAvailable = false;
    else console.warn('Notification update skipped:', e.message);
    return [];
  }
}
let pushSubscriptionTableAvailable = null;
function missingPushSubscriptionTable(err) {
  return !!err && (err.supabaseCode === 'PGRST205' || /PGRST205|relation .*push_subscriptions.* does not exist|Could not find the table ['\"]?public\.push_subscriptions/i.test(String(err.supabaseBody || err.message || '')));
}
async function pushSubscriptionSchemaAvailable() {
  if (pushSubscriptionTableAvailable !== null) return pushSubscriptionTableAvailable;
  try {
    await dbFind(TABLES.pushSubscriptions, 'limit=1', 'id');
    pushSubscriptionTableAvailable = true;
  } catch (e) {
    if (missingPushSubscriptionTable(e)) {
      pushSubscriptionTableAvailable = false;
      return false;
    }
    throw e;
  }
  return pushSubscriptionTableAvailable;
}
function normalizePushSubscription(input, req) {
  const source = input && typeof input === 'object' ? input : {};
  const endpoint = String(source.endpoint || '').trim();
  if (!endpoint || endpoint.length > 2048) throw new Error('Push subscription endpoint is invalid.');
  let parsed;
  try { parsed = new URL(endpoint); } catch (e) { throw new Error('Push subscription endpoint is invalid.'); }
  const hostname = String(parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  const privateEndpoint = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1)$/.test(hostname) || /^10\./.test(hostname) || /^192\.168\./.test(hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || privateEndpoint) {
    throw new Error('Push subscription endpoint is not allowed.');
  }
  const keys = source.keys && typeof source.keys === 'object' ? source.keys : {};
  const p256dh = String(keys.p256dh || '').trim();
  const auth = String(keys.auth || '').trim();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,120}$/.test(auth)) throw new Error('Push subscription keys are invalid.');
  const expirationTime = source.expirationTime == null ? null : Number(source.expirationTime);
  if (expirationTime !== null && (!Number.isFinite(expirationTime) || expirationTime < 0)) throw new Error('Push subscription expiry is invalid.');
  return {
    endpoint, p256dh, auth, expirationTime,
    userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 250),
    updatedAt: new Date().toISOString()
  };
}
function pushTargetUrl(data = {}) {
  if (data.itemId) return `/#/item/${encodeURIComponent(String(data.itemId))}`;
  if (data.messageId || data.fromId) return data.fromId ? `/#/messages/${encodeURIComponent(String(data.fromId))}` : '/#/messages';
  if (data.bookingId || data.offerId) return '/#/bookings';
  if (data.requestId || data.responseId) return '/#/need';
  return '/#/';
}
function pushPayloadFor(notification) {
  const data = notification && notification.data && typeof notification.data === 'object' ? notification.data : {};
  const type = String(notification?.type || 'notification').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'notification';
  const identity = String(data.bookingId || data.itemId || data.requestId || notification?.id || crypto.randomBytes(4).toString('hex')).replace(/[^a-z0-9_-]/gi, '').slice(0, 48);
  return {
    title: String(notification?.title || 'CRI Campus Thrift Hub').replace(/[<>]/g, '').slice(0, 120),
    body: String(notification?.body || '').replace(/[<>]/g, '').slice(0, 500),
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
    tag: `cri-${type}-${identity}`.slice(0, 100),
    data: { url: pushTargetUrl(data), notificationId: notification?.id || null, type }
  };
}
async function sendPushNotifications(profileId, notification) {
  if (!PUSH_CONFIGURED || !webPush || !notification?.id || !await pushSubscriptionSchemaAvailable()) return;
  const subscriptions = await dbFind(TABLES.pushSubscriptions, `profileId=eq.${encodeURIComponent(profileId)}&enabled=eq.true&limit=20`);
  if (!subscriptions.length) return;
  const payload = JSON.stringify(pushPayloadFor(notification));
  const urgency = ['payment', 'transaction', 'booking'].includes(String(notification.type)) ? 'high' : 'normal';
  await Promise.all(subscriptions.map(async subscription => {
    const browserSubscription = {
      endpoint: subscription.endpoint,
      expirationTime: subscription.expirationTime || null,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth }
    };
    try {
      await webPush.sendNotification(browserSubscription, payload, { TTL: 86400, urgency });
      await dbUpdate(TABLES.pushSubscriptions, `id=eq.${encodeURIComponent(subscription.id)}`, {
        lastSuccessAt: new Date().toISOString(), lastErrorAt: null, lastError: null, enabled: true, updatedAt: new Date().toISOString()
      });
    } catch (e) {
      const status = Number(e.statusCode || e.status || 0);
      const expired = status === 404 || status === 410;
      await dbUpdate(TABLES.pushSubscriptions, `id=eq.${encodeURIComponent(subscription.id)}`, {
        enabled: !expired, lastErrorAt: new Date().toISOString(), lastError: (expired ? 'Push subscription expired.' : `Push delivery failed${status ? ` (${status})` : ''}.`).slice(0, 240), updatedAt: new Date().toISOString()
      }).catch(() => {});
      if (!expired) console.warn(`Push delivery failed for subscription ${subscription.id}:`, status || e.message);
    }
  }));
}

async function notificationPreferencesFor(profileId, supplied) {
  if (supplied !== undefined) return normalizeNotificationPreferences(supplied);
  const key = String(profileId || '');
  const hit = notificationPreferenceCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  try {
    const profile = await dbFindOne(TABLES.profiles, `id=eq.${profileId}`, 'id,notification_preferences');
    const value = normalizeNotificationPreferences(profile && profile.notificationPreferences);
    notificationPreferenceCache.set(key, { value, expiresAt: Date.now() + 60 * 1000 });
    return value;
  } catch (e) {
    return normalizeNotificationPreferences();
  }
}
function invalidateNotificationPreferences(profileId) {
  if (profileId) notificationPreferenceCache.delete(String(profileId));
}
async function maybeNotifyAppTip(profile) {
  if (!profile || !profile.id) return;
  const slot = Math.floor(Date.now() / NOTIFICATION_COOLDOWN_MS.announcement);
  const tip = APP_TIPS[slot % APP_TIPS.length];
  await notify(profile.id, 'announcement', 'A useful CRI tip', tip, {
    announcementId: `tip-${slot}`, dedupeKey: 'app-updates-digest', cooldownMs: NOTIFICATION_COOLDOWN_MS.announcement
  }, { preferences: profile.notificationPreferences });
}
function notificationDigestBody(items) {
  const clean = (items || []).map(x => String(x.title || '').replace(/[<>]/g, '').slice(0, 70)).filter(Boolean);
  if (clean.length <= 1) return clean[0] ? `“${clean[0]}” is now available near you.` : 'A new item is now available near you.';
  const shown = clean.slice(0, 3).map(x => `“${x}”`).join(', ');
  return `${clean.length} new items are available near you: ${shown}${clean.length > 3 ? ' and more.' : '.'}`;
}

async function notify(profileId, type, title, body, data = {}, options = {}) {
  if (!profileId) return [];
  try {
    const prefs = await notificationPreferencesFor(profileId, options.preferences);
    const preferenceKey = notificationPreferenceKey(type);
    // Security/account notices without a category cannot be muted. All ordinary
    // activity categories respect the user's notification choices.
    if (preferenceKey && prefs[preferenceKey] === false) return [];
    const nowIso = new Date().toISOString();
    const recordData = { ...(data || {}) };
    const dedupeKey = recordData.dedupeKey || null;
    const cooldownMs = Math.max(0, Number(recordData.cooldownMs || NOTIFICATION_COOLDOWN_MS[type] || 0));
    delete recordData.cooldownMs;
    if (dedupeKey && cooldownMs) {
      const since = new Date(Date.now() - cooldownMs).toISOString();
      const recent = await notificationFind(`profileId=eq.${encodeURIComponent(profileId)}&type=eq.${encodeURIComponent(type)}&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=12`, 'id,title,body,data,read,created_at');
      const existing = recent.find(row => row.data && row.data.dedupeKey === dedupeKey);
      if (existing && type === 'announcement') {
        // App tips and product announcements share one 48-hour quiet window,
        // even when an administrator posts different copy during that window.
        return [existing];
      }
      if (existing && recordData.digest && recordData.item) {
        if (!existing.read) {
          const previousItems = Array.isArray(existing.data.items) ? existing.data.items : [];
          const items = previousItems.concat([recordData.item]).filter((item, index, all) => item && item.id && all.findIndex(x => x.id === item.id) === index).slice(-8);
          recordData.items = items;
          recordData.item = items[items.length - 1];
          return notificationUpdate(`id=eq.${existing.id}&profileId=eq.${encodeURIComponent(profileId)}`, {
            title: 'Your CRI marketplace digest', body: notificationDigestBody(items), data: recordData, read: false, createdAt: nowIso
          });
        }
        // A read marketplace digest suppresses another digest until the full
        // 48-hour window has passed. Direct transactional alerts are unaffected.
        return [existing];
      }
      if (existing && !existing.read) {
        // One unread non-digest notice is enough inside its cooldown; the
        // notification centre still contains the underlying conversation.
        return [existing];
      }
    }
    const inserted = await notificationInsert({
      profileId, type, title: String(title || '').slice(0, 120),
      body: String(body || '').slice(0, 500), data: recordData,
      read: false, createdAt: nowIso
    });
    if (inserted.length && inserted[0]) {
      // Push delivery is best-effort and must never delay or reverse the durable
      // in-app notification, payment, payout or refund transaction that created it.
      sendPushNotifications(profileId, inserted[0]).catch(e => console.warn('Phone notification skipped:', e.message));
    }
    return inserted;
  } catch (e) {
    console.warn('Notification skipped:', e.message);
    return [];
  }
}

function sameNotificationLocation(item, profile) {
  const state = String(item.state || '').trim().toLowerCase();
  const institution = String(item.institution || '').trim().toLowerCase();
  const campus = String(item.campus || '').trim().toLowerCase();
  const userState = String(profile.state || '').trim().toLowerCase();
  const userInstitution = String(profile.institution || '').trim().toLowerCase();
  const userCampus = String(profile.campus || '').trim().toLowerCase();
  if (campus) return !!userCampus && userCampus === campus && (!institution || !userInstitution || userInstitution === institution);
  if (institution) return !!userInstitution && userInstitution === institution;
  if (state) return !!userState && userState === state;
  return false;
}
async function notifyNewItem(item, sellerId) {
  if (!item || !item.id || !item.state && !item.institution && !item.campus) return;
  try {
    let profiles;
    try {
      profiles = await dbFind(TABLES.profiles, 'role=eq.user&limit=1000', 'id,state,institution,campus,notification_preferences');
    } catch (e) {
      // Do not broadcast to everyone when the nationwide profile columns are
      // missing. The location migration is what makes low-noise nearby alerts safe.
      return;
    }
    // Market listings are real-time activity: send one in-app notice for every
    // newly published item. Location keeps alerts relevant when available;
    // users without a saved location receive the global market alert. The
    // separate app-announcement channel remains the two-day digest.
    const hasItemLocation = !!(item.state || item.institution || item.campus);
    const recipients = profiles.filter(profile => {
      if (profile.id === sellerId) return false;
      const hasProfileLocation = !!(profile.state || profile.institution || profile.campus);
      return !hasItemLocation || !hasProfileLocation || sameNotificationLocation(item, profile);
    }).slice(0, 2000);
    for (const profile of recipients) {
      await notify(profile.id, 'new_item', 'New item on the market', `“${titleForNotification(item.title)}” has just been posted${item.institution || item.campus || item.state ? ' near you' : ''}.`, {
        itemId: item.id, listingType: item.listingType || 'sale',
        item: { id: item.id, title: titleForNotification(item.title) }
      }, { preferences: profile.notificationPreferences });
    }
  } catch (e) { console.warn('Nearby item notifications skipped:', e.message); }
}
async function notifyAdmins(type, title, body, data = {}) {
  try {
    const admins = await dbFind(TABLES.profiles, 'role=eq.admin&limit=50', 'id,notification_preferences');
    for (const admin of admins) await notify(admin.id, type, title, body, data, { preferences: admin.notificationPreferences });
  } catch (e) { console.warn('Admin notification skipped:', e.message); }
}

async function getRewardPolicy() {
  try {
    const row = await dbFindOne(TABLES.settings, 'key=eq.reward_policy');
    if (row && row.value) return {
      signup: Number(row.value.signup ?? 5), referral: Number(row.value.referral ?? 10),
      completedSale: Number(row.value.completedSale ?? 10), freeCorner: Number(row.value.freeCorner ?? 3)
    };
  } catch (e) {}
  return { signup: 5, referral: 10, completedSale: 10, freeCorner: 3 };
}

async function rewardAdd(profileId, points, type, note, referralEventId = null) {
  points = Math.max(0, Math.floor(Number(points) || 0));
  if (!profileId || !points) return false;
  const rows = await optionalInsert(TABLES.rewardLedger, {
    profileId, points, type, note: String(note || '').slice(0, 180), referralEventId,
    createdAt: new Date().toISOString()
  });
  if (!rows.length) return false;
  const profile = await optionalFindOne(TABLES.profiles, `id=eq.${profileId}`);
  if (profile) await optionalUpdate(TABLES.profiles, `id=eq.${profileId}`, { pointsBalance: Number(profile.pointsBalance || 0) + points, updatedAt: new Date().toISOString() });
  return true;
}

function safeMeetupLocation(value) {
  const location = String(value || '').trim().replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').slice(0, 200);
  if (!location) return '';
  const residential = /(house\s*(number|no\.?|#)?|home\s*address|flat\s*(number|no\.?|#)?|apartment|apt\.?|unit\s*(number|no\.?|#)?|room\s*(number|no\.?|#)?|plot\s*(number|no\.?|#)?|hostel\s*(room|block|number|no\.?|#)?)/i;
  const numberedStreet = /\b\d+\s+[a-z0-9'’-]+(?:\s+[a-z0-9'’-]+){0,4}\s+(street|st\.?|road|rd\.?|avenue|ave\.?|close|lane|crescent|drive|dr\.?)\b/i;
  if (residential.test(location) || numberedStreet.test(location)) return null;
  return location;
}
function titleForNotification(value) { return String(value || 'listing').replace(/[<>]/g, '').slice(0, 90); }
function nairaForServer(value) { return '₦' + Number(value || 0).toLocaleString('en-NG'); }

/* ---------------- configured administrator ---------------- */
async function ensureConfiguredAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!email || !password) {
    console.warn('ADMIN_EMAIL/ADMIN_PASSWORD not set; no admin account was seeded.');
    return;
  }
  const existing = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
  if (existing) {
    if (existing.role !== 'admin') await dbUpdate(TABLES.profiles, `id=eq.${existing.id}`, { role: 'admin', suspended: false, updatedAt: new Date().toISOString() });
    return;
  }
  const { salt, hash } = hashPassword(password);
  await dbInsert(TABLES.profiles, {
    name: 'CRI Administrator', email, passwordHash: hash, passwordSalt: salt,
    role: 'admin', bio: '', phone: '', avatar: null, walletBalance: 0,
    flagged: false, tncVersion: TNC_VERSION, tncAgreedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  console.log('Seeded admin account from ADMIN_EMAIL.');
}

/* ---------------- public shapes ---------------- */
async function publicUser(u, full) {
  if (!u) return null;
  // Location is intentionally limited to broad campus discovery fields. Precise
  // GPS data remains VICX/admin-only and is never included in public profiles.
  const base = {
    id: u.id, name: u.name, avatar: u.avatar || null, createdAt: u.createdAt,
    role: u.role || 'user', verified: !!u.verified,
    verificationStatus: u.verificationStatus || (u.verified ? 'verified' : 'unverified'),
    state: u.state || '', institution: u.institution || '', campus: u.campus || ''
  };
  if (full) {
    base.email = u.email; base.bio = u.bio || ''; base.phone = u.phone || '';
    base.preferredLocation = u.preferredLocation || '';
    base.referralCode = u.referralCode || null;
    base.pointsBalance = Number(u.pointsBalance || 0);
    base.notificationPreferences = normalizeNotificationPreferences(u.notificationPreferences);
  }
  return base;
}
function sellerRateForItem(it, pricing) {
  if ((it.listingType || 'sale') === 'free') return 0;
  const stored = Number(it.commissionRate);
  if (!Number.isFinite(stored)) return pricing.sellerRate;
  // Available rows may still carry 3%/5% from an older deployment. They have
  // not been charged yet, so all new bookings use the fixed 2.5% policy. A
  // booked or sold row retains its stored historical rate for display/audit.
  if (it.status === 'available') return pricing.sellerRate;
  return stored;
}

const profileCache = new Map();
async function cachedProfile(profileId) {
  if (!profileId) return null;
  const key = String(profileId);
  const hit = profileCache.get(key);
  if (hit && hit.expiresAt && hit.expiresAt > Date.now()) return hit.value;
  if (hit && hit.promise) return hit.promise;
  const promise = dbFindOne(TABLES.profiles, `id=eq.${profileId}`).then(value => {
    profileCache.set(key, { value, expiresAt: Date.now() + 60 * 1000 });
    return value;
  }).catch(error => {
    profileCache.delete(key);
    throw error;
  });
  profileCache.set(key, { promise });
  if (profileCache.size > 1000) profileCache.delete(profileCache.keys().next().value);
  return promise;
}

async function itemOut(it, viewer = null, viewerPricing = null, knownBooking = undefined, lean = false) {
  const sellerPromise = cachedProfile(it.sellerId);
  const pricingPromise = getPricing();
  const paymentColumnsPromise = supportsPaymentFeeColumns();
  const buyerPolicyPromise = viewer
    ? (viewerPricing ? Promise.resolve(viewerPricing) : getBuyerPricing(viewer.id))
    : pricingPromise.then(pricing => ({ ...pricing, buyerRate: 0, buyerPurchaseCount: null, buyerPurchasesRemaining: pricing.buyerFreePurchases }));
  const [seller, pricing, paymentColumnsReady, buyerPolicy] = await Promise.all([sellerPromise, pricingPromise, paymentColumnsPromise, buyerPolicyPromise]);
  const listingType = it.listingType || 'sale';
  const isFree = listingType === 'free';
  const sellerRate = sellerRateForItem(it, pricing);
  const buyerRate = isFree ? 0 : buyerPolicy.buyerRate;
  const calculatedBuyerCommission = feeFor(it.price, buyerRate);
  const calculatedSellerCommission = sellerCommissionFor(it.price, sellerRate);
  const booking = knownBooking !== undefined
    ? knownBooking
    : it.status === 'booked'
      ? await dbFindOne(TABLES.bookings, `itemId=eq.${it.id}&status=in.(active,paid,delivered,overdue,refund_requested)`)
      : null;
  // Once an item is booked, the booking is the source of truth. Never
  // recalculate its display from the buyer's now-current tier or the seller's
  // now-current policy; historical and new fee splits remain auditable.
  const buyerCommission = booking ? Number(booking.buyerCommission ?? booking.commission ?? Math.round(Number(it.price || 0) * 0.05)) : calculatedBuyerCommission;
  const sellerCommission = booking ? Number(booking.sellerCommission ?? sellerCommissionFor(it.price, sellerRate)) : calculatedSellerCommission;
  const totalBuyerPays = booking ? Number(booking.total ?? (Number(it.price || 0) + buyerCommission)) : Number(it.price || 0) + buyerCommission;
  const payment = booking
    ? (booking.paymentAmount == null
      ? { paymentAmount: totalBuyerPays, paymentFee: 0, paymentFeeModel: 'legacy_merchant_absorbed', paymentFeeRate: null }
      : { paymentAmount: Number(booking.paymentAmount), paymentFee: Number(booking.paymentFee || 0), paymentFeeModel: booking.paymentFeeModel || 'buyer_pass_through', paymentFeeRate: booking.paymentFeeRate == null ? PAYSTACK_COLLECTION_RATE : Number(booking.paymentFeeRate) })
    : (paymentColumnsReady ? paymentBreakdown(totalBuyerPays) : { paymentAmount: totalBuyerPays, paymentFee: 0, paymentFeeModel: 'legacy_merchant_absorbed', paymentFeeRate: null });
  const sellerReceives = Number(it.price || 0) - sellerCommission;
  const buyerCommissionRate = booking && Number(it.price || 0) ? Number((buyerCommission * 100 / Number(it.price)).toFixed(2)) : buyerRate;
  const sellerCommissionRate = booking && Number(it.price || 0) ? Number((sellerCommission * 100 / Number(it.price)).toFixed(2)) : sellerRate;
  // Bank/payment instructions are private transaction data. The item list and
  // public detail response must never expose them before a booking exists.
  const { paymentNote, ...safeItem } = it;
  const responseItem = lean && Array.isArray(safeItem.photos)
    ? { ...safeItem, photos: safeItem.photos.slice(0, 1), videoUrl: undefined }
    : safeItem;
  return {
    ...responseItem,
    commissionRate: sellerCommissionRate,
    listingType,
    isFree,
    buyerCommission,
    sellerCommission,
    buyerCommissionRate,
    sellerCommissionRate,
    commission: buyerCommission,
    totalBuyerPays,
    total: totalBuyerPays,
    paymentAmount: payment.paymentAmount,
    paymentFee: payment.paymentFee,
    paymentFeeModel: payment.paymentFeeModel,
    paymentFeeRate: payment.paymentFeeRate,
    sellerReceives,
    buyerPolicyKnown: !!viewer,
    buyerPurchasesMade: buyerPolicy.buyerPurchaseCount,
    buyerPurchasesRemaining: buyerPolicy.buyerPurchasesRemaining,
    buyerFreePurchases: pricing.buyerFreePurchases,
    buyerRateAfterFree: pricing.buyerRate,
    seller: await publicUser(seller),
    bookingId: booking ? booking.id : null,
    bookedExpiresAt: booking ? booking.expiresAt : null
  };
}

async function bookingOut(b) {
  const [item, buyer, seller] = await Promise.all([
    dbFindOne(TABLES.items, `id=eq.${b.itemId}`),
    cachedProfile(b.buyerId),
    cachedProfile(b.sellerId)
  ]);
  // Existing bookings retain their stored historical split. New bookings always
  // write both fields explicitly, so no old transaction is silently repriced.
  const commission = Number(b.commission ?? b.buyerCommission ?? Math.round(Number(b.price || 0) * 0.05));
  const total = Number(b.total ?? (Number(b.price || 0) + commission));
  const sellerCommission = Number(b.sellerCommission ?? sellerCommissionFor(b.price, Number(b.commissionRate ?? DEFAULT_PRICING.sellerRate)));
  const payment = b.paymentAmount == null
    ? { paymentAmount: total, paymentFee: 0, paymentFeeModel: 'legacy_merchant_absorbed', paymentFeeRate: null }
    : { paymentAmount: Number(b.paymentAmount), paymentFee: Number(b.paymentFee || 0), paymentFeeModel: b.paymentFeeModel || 'buyer_pass_through', paymentFeeRate: b.paymentFeeRate == null ? PAYSTACK_COLLECTION_RATE : Number(b.paymentFeeRate) };
  const expiresAtMs = b.expiresAt ? new Date(b.expiresAt).getTime() : 0;
  return {
    ...b,
    paymentAmount: payment.paymentAmount,
    paymentFee: payment.paymentFee,
    paymentFeeModel: payment.paymentFeeModel,
    paymentFeeRate: payment.paymentFeeRate,
    commission,
    buyerCommission: Number(b.buyerCommission ?? commission),
    buyerPurchaseNumber: b.buyerPurchaseNumber == null ? null : Number(b.buyerPurchaseNumber),
    sellerCommission,
    sellerReceives: Number(b.price || 0) - sellerCommission,
    total,
    itemTitle: item ? item.title : 'Removed item',
    itemPhotos: item && Array.isArray(item.photos) ? item.photos : [],
    buyer: await publicUser(buyer),
    seller: await publicUser(seller),
    remaining: expiresAtMs ? Math.max(0, expiresAtMs - Date.now()) : 0
  };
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

// Webhook signatures must be calculated over the exact bytes Paystack sent.
// Do not parse and re-stringify the body before verifying the HMAC.
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too-large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ---------------- API routes ---------------- */
async function handleApi(req, res, pathname, query) {
  // Paystack webhooks are unauthenticated by design; the HMAC signature is the
  // authentication mechanism. Handle them before the CRI session lookup.
  if (pathname === '/api/paystack/webhook') return handlePaystackWebhook(req, res);
  const me = await currentUser(req);
  const method = req.method;
  let m; // reusable route-match variable; strict mode requires an explicit declaration

  /* ---- optional social auth ---- */
  if ((m = /^\/api\/auth\/oauth\/(google|apple)$/.exec(pathname)) && method === 'GET') {
    const provider = m[1];
    const mode = query.get('mode') === 'signup' ? 'signup' : 'signin';
    if (mode === 'signup' && query.get('tnc') !== '1') return oauthRedirect(req, res, { oauth_error: 'Please agree to the CRI Terms & Conditions before creating an account.' });
    const providers = await getOAuthProviders();
    if (!providers[provider]) return oauthRedirect(req, res, { oauth_error: `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not enabled yet. An administrator must enable it in Supabase first.` });
    const state = base64Url(crypto.randomBytes(24));
    const verifier = base64Url(crypto.randomBytes(48));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    oauthStates.set(state, { provider, mode, verifier, createdAt: Date.now(), returnTo: safeReturnPath(query.get('returnTo')) });
    const authorize = new URL(`${SUPABASE_URL}/auth/v1/authorize`);
    authorize.searchParams.set('provider', provider);
    authorize.searchParams.set('redirect_to', `${oauthOrigin(req)}/api/auth/oauth/callback`);
    authorize.searchParams.set('code_challenge', challenge);
    authorize.searchParams.set('code_challenge_method', 's256');
    authorize.searchParams.set('state', state);
    res.writeHead(302, { Location: authorize.toString(), 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (pathname === '/api/auth/oauth/callback' && method === 'GET') {
    const state = String(query.get('state') || '');
    const stateRecord = oauthStates.get(state);
    oauthStates.delete(state);
    if (!stateRecord) return oauthRedirect(req, res, { oauth_error: 'This social sign-in link expired. Please try again.' });
    if (query.get('error') || query.get('error_code')) return oauthRedirect(req, res, { oauth_error: query.get('error_description') || query.get('error') || 'Social sign-in was cancelled.' });
    try {
      const authCode = String(query.get('code') || '');
      if (!authCode) throw new Error('The social provider did not return a sign-in code.');
      const tokenData = await exchangeOAuthCode(authCode, stateRecord.verifier);
      const oauthUser = await getOAuthUser(tokenData.access_token);
      const email = String(oauthUser.email || '').trim().toLowerCase().slice(0, 120);
      const existing = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
      if (existing && existing.suspended) throw new Error('This account has been suspended.');
      let profile = existing;
      if (!profile) {
        if (stateRecord.mode !== 'signup') throw new Error('No CRI account exists for this email. Choose Join and agree to the Terms & Conditions first.');
        const nowIso = new Date().toISOString();
        const { salt, hash } = hashPassword(crypto.randomBytes(32).toString('hex'));
        const profileBody = {
          name: oauthProfileName(oauthUser), email, passwordHash: hash, passwordSalt: salt,
          role: 'user', bio: '', phone: '', avatar: null, country: 'Nigeria', state: '', institution: '', campus: '',
          preferredLocation: '', referralCode: makeReferralCode(oauthProfileName(oauthUser)), referredBy: null,
          tncVersion: TNC_VERSION, tncAgreedAt: nowIso, flagged: false, pointsBalance: 0,
          walletBalance: 0, location: null, createdAt: nowIso, updatedAt: nowIso,
          notificationPreferences: normalizeNotificationPreferences()
        };
        try {
          const inserted = await dbInsert(TABLES.profiles, profileBody);
          profile = inserted[0];
        } catch (e) {
          // Older deployments may not yet have the preference column. Social
          // sign-up should still work; the notification migration can be added later.
          if (!isMissingSchemaColumnError(e)) throw e;
          delete profileBody.notificationPreferences;
          const inserted = await dbInsert(TABLES.profiles, profileBody);
          profile = inserted[0];
        }
        await logVicx(profile.id, email, 'oauth_signup', req, stateRecord.provider);
        const policy = await getRewardPolicy();
        await rewardAdd(profile.id, policy.signup, 'signup', 'Welcome points');
      } else {
        await logVicx(profile.id, email, 'oauth_signin', req, stateRecord.provider);
      }
      const sessionToken = await createSession(profile.id);
      res.setHeader('Set-Cookie', sessionCookie(sessionToken, req));
      return oauthRedirect(req, res, { oauth: 'success' });
    } catch (e) {
      console.warn('OAuth callback failed:', e.message);
      return oauthRedirect(req, res, { oauth_error: e.message });
    }
  }

  /* ---- auth ---- */
  if (pathname === '/api/auth/signup' && method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 60);
    const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
    const password = String(b.password || '');
    const state = String(b.state || '').trim().slice(0, 60);
    const institution = String(b.institution || '').trim().slice(0, 160);
    const campus = String(b.campus || '').trim().slice(0, 120);
    const preferredLocation = safeMeetupLocation(b.preferredLocation || '') || '';
    const referralCode = String(b.referralCode || '').trim().toUpperCase().slice(0, 40);
    if (await rejectBlacklisted(req, email)) return fail(res, 403, 'This device or network is blocked for marketplace safety.');
    if (name.length < 2) return fail(res, 400, 'Please enter your full name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, 'Please enter a valid email address.');
    if (password.length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
    if (b.tnc !== true) return fail(res, 400, 'You must agree to the Terms & Conditions.');
    const existing = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
    if (existing) return fail(res, 409, 'An account with this email already exists.');
    const referrer = referralCode
      ? await optionalFindOne(TABLES.profiles, `referralCode=eq.${encodeURIComponent(referralCode)}`)
      : null;
    if (referralCode && !referrer) return fail(res, 400, 'That referral code is not recognised.');
    const { salt, hash } = hashPassword(password);
    const nowIso = new Date().toISOString();
    let generatedCode = makeReferralCode(name);
    // A random code is overwhelmingly unique; retry once if a very rare collision
    // is reported by the unique index.
    const profileBody = {
      name, email, passwordHash: hash, passwordSalt: salt, role: 'user', bio: '', phone: '', avatar: null,
      country: 'Nigeria', state, institution, campus, preferredLocation,
      referralCode: generatedCode, referredBy: referrer ? referrer.id : null,
      tncVersion: TNC_VERSION, tncAgreedAt: nowIso,
      flagged: false, pointsBalance: 0,
      walletBalance: 0, location: null,
      createdAt: nowIso, updatedAt: nowIso
    };
    let inserted;
    try { inserted = await dbInsert(TABLES.profiles, profileBody); }
    catch (e) {
      generatedCode = makeReferralCode(name + Date.now());
      profileBody.referralCode = generatedCode;
      inserted = await dbInsert(TABLES.profiles, profileBody);
    }
    const user = inserted[0];
    await logVicx(user.id, email, 'signup', req);
    const policy = await getRewardPolicy();
    await rewardAdd(user.id, policy.signup, 'signup', 'Welcome points');
    if (referrer && referrer.id !== user.id) {
      const eventRows = await optionalInsert(TABLES.referralEvents, {
        referrerId: referrer.id, referredId: user.id, event: 'signup', points: policy.referral,
        status: 'approved', createdAt: nowIso
      });
      if (eventRows.length) {
        await rewardAdd(referrer.id, policy.referral, 'referral_signup', `Referral signup — ${name}`, eventRows[0].id);
        await notify(referrer.id, 'reward', 'Referral joined', `${name} joined CRI Campus Thrift Hub with your referral code.`, { referredId: user.id });
      }
    }
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, req));
    const freshUser = await dbFindOne(TABLES.profiles, `id=eq.${user.id}`);
    return ok(res, { user: await publicUser(freshUser || user, true), sessionToken: token });
  }

  if (pathname === '/api/auth/signin' && method === 'POST') {
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (await rejectBlacklisted(req, email)) return fail(res, 403, 'This device or network is blocked for marketplace safety.');
    const user = await dbFindOne(TABLES.profiles, `email=eq.${encodeURIComponent(email)}`);
    if (user && user.suspended) return fail(res, 403, 'This account has been suspended.');
    if (user && user.lockUntil && new Date(user.lockUntil) > new Date()) {
      const mins = Math.ceil((new Date(user.lockUntil) - new Date()) / 60000);
      return fail(res, 429, `Locked for ${mins} more minute(s).`);
    }
    if (!user || !verifyPassword(b.password, user.passwordSalt, user.passwordHash)) {
      try { await logVicx(user ? user.id : null, email || 'unknown', 'signin_failed', req, user ? 'Wrong password' : 'Unknown email'); } catch (e) {}
      if (user) {
        const failCount = (user.failCount || 0) + 1;
        const update = { failCount, updatedAt: new Date().toISOString() };
        if (failCount >= 8) { update.lockUntil = new Date(Date.now() + 15 * 60e3).toISOString(); update.failCount = 0; }
        await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, update);
      }
      return fail(res, 401, 'Wrong email or password.');
    }
    await dbUpdate(TABLES.profiles, `id=eq.${user.id}`, { failCount: 0, lockUntil: null, updatedAt: new Date().toISOString() });
    await logVicx(user.id, user.email, 'signin', req);
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, req));
    return ok(res, { user: await publicUser(user, true), sessionToken: token });
  }

  if (pathname === '/api/auth/signout' && method === 'POST') {
    if (me) await logVicx(me.id, me.email, 'signout', req);
    const token = requestSessionToken(req);
    if (token) await dbDelete(TABLES.sessions, `token=eq.${token}`);
    res.setHeader('Set-Cookie', sessionCookie('', req, 0));
    return ok(res, { ok: true });
  }

  if (pathname === '/api/account/delete' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    if (!verifyPassword(b.password || '', me.passwordSalt, me.passwordHash)) return fail(res, 400, 'Password incorrect.');
    await logVicx(me.id, me.email, 'account_deleted', req, 'Self-deleted');
    await dbInsert(TABLES.deletedAccounts, { email: me.email, name: me.name, deletedAt: new Date().toISOString() });
    await dbUpdate(TABLES.bookings, `sellerId=eq.${me.id}&status=in.(active,paid)`, { status: 'cancelled', closedAt: new Date().toISOString() });
    await dbUpdate(TABLES.bookings, `buyerId=eq.${me.id}&status=in.(active,paid)`, { status: 'cancelled', closedAt: new Date().toISOString() });
    await dbDelete(TABLES.items, `sellerId=eq.${me.id}`);
    await dbDelete(TABLES.sessions, `profileId=eq.${me.id}`);
    await dbDelete(TABLES.profiles, `id=eq.${me.id}`);
    res.setHeader('Set-Cookie', sessionCookie('', req, 0));
    return ok(res, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    return ok(res, { user: me ? await publicUser(me, true) : null, admin: !!(me && me.role === 'admin') });
  }

  /* ---- settings, directory & stats ---- */
  if (pathname === '/api/auth/providers' && method === 'GET') {
    return ok(res, await getOAuthProviders());
  }
  if (pathname === '/api/settings' && method === 'GET') {
    const [pricing, buyer] = await Promise.all([
      getPricing(),
      me ? getBuyerPricing(me.id) : Promise.resolve(null)
    ]);
    return ok(res, {
      commissionRate: pricing.sellerRate,
      buyerCommissionRate: buyer ? buyer.buyerRate : 0,
      buyerRateAfterFree: pricing.buyerRate,
      buyerFreePurchases: pricing.buyerFreePurchases,
      buyerPurchasesMade: buyer ? buyer.buyerPurchaseCount : null,
      buyerPurchasesRemaining: buyer ? buyer.buyerPurchasesRemaining : pricing.buyerFreePurchases,
      sellerCommissionRate: pricing.sellerRate, categories: CATEGORIES,
      conditions: CONDITIONS, paystackEnabled: !!PAYSTACK_SECRET_KEY,
      paymentFees: { buyerPaysProcessorFee: PAYSTACK_PASS_FEES_TO_BUYER, collectionRate: PAYSTACK_COLLECTION_RATE, collectionFlat: PAYSTACK_COLLECTION_FLAT, collectionFlatWaiverBelow: PAYSTACK_COLLECTION_FLAT_WAIVER_BELOW, collectionCap: PAYSTACK_COLLECTION_CAP },
      sellerMinimumCommission: SELLER_MINIMUM_COMMISSION_NGN,
      support: SUPPORT_CONTACT,
      listingTypes: ['sale', 'deal', 'clearance', 'free']
    });
  }
  if (pathname === '/api/directory' && method === 'GET') {
    return ok(res, await getDirectory());
  }
  if (pathname === '/api/stats' && method === 'GET') {
    const [available, booked, students, sold, pricing] = await Promise.all([
      dbFind(TABLES.items, `status=eq.available`, 'id,state,institution'),
      dbFind(TABLES.items, `status=eq.booked`, 'id'),
      dbFind(TABLES.profiles, `role=eq.user`, 'id'),
      dbFind(TABLES.items, `status=eq.sold`, 'id'),
      getPricing()
    ]);
    const states = new Set(available.map(i => i.state).filter(Boolean));
    const institutions = new Set(available.map(i => i.institution).filter(Boolean));
    return ok(res, {
      items: available.length, booked: booked.length, students: students.length, sold: sold.length,
      states: states.size, institutions: institutions.size,
      commissionRate: pricing.sellerRate, buyerCommissionRate: 0,
      buyerRateAfterFree: pricing.buyerRate, buyerFreePurchases: pricing.buyerFreePurchases,
      sellerCommissionRate: pricing.sellerRate
    });
  }

  /* ---- notifications ---- */
  if (pathname === '/api/notifications' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const requestedLimit = Math.min(80, Math.max(1, Number(query.get('limit')) || 50));
    await maybeNotifyAppTip(me);
    const rows = await notificationFind(`profileId=eq.${encodeURIComponent(me.id)}&order=created_at.desc&limit=${requestedLimit}`);
    return ok(res, { notifications: rows, unread: rows.filter(x => !x.read).length, preferences: normalizeNotificationPreferences(me.notificationPreferences) });
  }
  if (pathname === '/api/notifications/read' && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const filter = b.id ? `id=eq.${encodeURIComponent(b.id)}&profileId=eq.${encodeURIComponent(me.id)}` : `profileId=eq.${encodeURIComponent(me.id)}&read=eq.false`;
    await notificationUpdate(filter, { read: true });
    return ok(res, { ok: true });
  }

  /* ---- phone lock-screen Web Push notifications ---- */
  if (pathname === '/api/push/config' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    let migrationApplied = false;
    try { migrationApplied = await pushSubscriptionSchemaAvailable(); } catch (e) {}
    return ok(res, { enabled: PUSH_CONFIGURED, migrationApplied, publicKey: PUSH_CONFIGURED ? PUSH_VAPID_PUBLIC_KEY : null });
  }
  if (pathname === '/api/push/status' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    let migrationApplied = false;
    let rows = [];
    try {
      migrationApplied = await pushSubscriptionSchemaAvailable();
      if (migrationApplied) rows = await dbFind(TABLES.pushSubscriptions, `profileId=eq.${encodeURIComponent(me.id)}&enabled=eq.true`, 'id,endpoint,enabled');
    } catch (e) {}
    return ok(res, { enabled: PUSH_CONFIGURED, migrationApplied, subscribed: rows.length > 0, subscriptionCount: rows.length });
  }
  if (pathname === '/api/push/subscribe' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!PUSH_CONFIGURED) return fail(res, 503, 'Phone notifications are not configured yet. An administrator must add the Web Push keys first.');
    if (!await pushSubscriptionSchemaAvailable()) return fail(res, 503, 'Phone notifications need the latest CRI database migration.');
    let subscription;
    try { subscription = normalizePushSubscription(await readBody(req), req); }
    catch (e) { return fail(res, 400, e.message); }
    const fields = { ...subscription, profileId: me.id, enabled: true, lastError: null, lastErrorAt: null, updatedAt: new Date().toISOString() };
    const existing = await dbFindOne(TABLES.pushSubscriptions, `endpoint=eq.${encodeURIComponent(subscription.endpoint)}`);
    if (existing) await dbUpdate(TABLES.pushSubscriptions, `id=eq.${encodeURIComponent(existing.id)}`, fields);
    else await dbInsert(TABLES.pushSubscriptions, { ...fields, createdAt: new Date().toISOString() });
    return ok(res, { ok: true, subscribed: true });
  }
  if (pathname === '/api/push/unsubscribe' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const endpoint = String(b.endpoint || '').trim();
    let parsed;
    try { parsed = new URL(endpoint); } catch (e) { return fail(res, 400, 'Push subscription endpoint is invalid.'); }
    if (parsed.protocol !== 'https:' || endpoint.length > 2048) return fail(res, 400, 'Push subscription endpoint is invalid.');
    if (await pushSubscriptionSchemaAvailable()) await dbDelete(TABLES.pushSubscriptions, `profileId=eq.${encodeURIComponent(me.id)}&endpoint=eq.${encodeURIComponent(endpoint)}`);
    return ok(res, { ok: true, subscribed: false });
  }
  if (pathname === '/api/push/test' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!PUSH_CONFIGURED || !await pushSubscriptionSchemaAvailable()) return fail(res, 503, 'Phone notifications are not ready for testing.');
    const subscriptions = await dbFind(TABLES.pushSubscriptions, `profileId=eq.${encodeURIComponent(me.id)}&enabled=eq.true&limit=20`, 'id');
    if (!subscriptions.length) return fail(res, 400, 'Enable phone notifications on this device first.');
  const rows = await notify(me.id, 'phone_test', 'CRI notification check', 'You asked CRI Campus Thrift Hub to check this phone. Open CRI to review your notification settings.', { dedupeKey: `phone-push-test:${me.id}`, cooldownMs: 5 * 60 * 1000 });
    return ok(res, { ok: true, sent: !!rows.length });
  }

  /* ---- items ---- */
  if (pathname === '/api/items' && method === 'GET') {
    const featured = query.get('featured');
    // Browsing approved, lean listings is public. Authentication remains required
    // for posting, booking, messaging, offers and all private item actions.
    const search = (query.get('search') || '').toLowerCase().trim();
    const category = query.get('category') || '';
    const condition = query.get('condition') || '';
    const listingType = query.get('listingType') || '';
    const state = query.get('state') || '';
    const institution = query.get('institution') || '';
    const campus = query.get('campus') || '';
    const minPriceParam = query.get('minPrice');
    const maxPriceParam = query.get('maxPrice');
    const minPrice = minPriceParam == null || minPriceParam === '' ? null : Number(minPriceParam);
    const maxPrice = maxPriceParam == null || maxPriceParam === '' ? null : Number(maxPriceParam);
    const mine = query.get('mine') === '1';
    const includeSold = query.get('includeSold') === '1';
    const sort = query.get('sort') || 'newest';
    // Sellers must still see their own booked and sold items in My listings.
    // The public market only receives available items.
    const listPromise = mine && me
      ? dbFind(TABLES.items, `sellerId=eq.${me.id}&order=created_at.desc`)
      : dbFind(TABLES.items, `status=eq.available&order=created_at.desc`);
    let [list, viewerPricing] = await Promise.all([
      listPromise,
      me ? getBuyerPricing(me.id) : Promise.resolve(null)
    ]);
    if (featured) {
      list = list.slice(0, Number(featured) || 6);
      return ok(res, { items: await Promise.all(list.map(item => itemOut(item, me, viewerPricing, undefined, true))) });
    }
    if (mine && me && !includeSold) list = list.filter(i => i.status !== 'sold');
    if (!mine) list = list.filter(i => i.status === 'available');
    if (search) list = list.filter(i => (i.title + ' ' + i.description + ' ' + i.category + ' ' + (i.state || '') + ' ' + (i.institution || '') + ' ' + (i.campus || '')).toLowerCase().includes(search));
    if (category && category !== 'All') list = list.filter(i => i.category === category);
    if (condition && condition !== 'All') list = list.filter(i => i.condition === condition);
    if (listingType && listingType !== 'All') list = list.filter(i => (i.listingType || 'sale') === listingType);
    if (state && state !== 'All') list = list.filter(i => i.state === state);
    if (institution && institution !== 'All') list = list.filter(i => i.institution === institution);
    if (campus && campus !== 'All') list = list.filter(i => i.campus === campus);
    if (Number.isFinite(minPrice)) list = list.filter(i => Number(i.price || 0) >= minPrice);
    if (Number.isFinite(maxPrice)) list = list.filter(i => Number(i.price || 0) <= maxPrice);
    if (sort === 'price-asc') list.sort((a, b) => a.price - b.price);
    else if (sort === 'price-desc') list.sort((a, b) => b.price - a.price);
    return ok(res, { items: await Promise.all(list.map(item => itemOut(item, me, viewerPricing, undefined, true))) });
  }

  if (pathname === '/api/items' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const title = String(b.title || '').trim().slice(0, 90);
    const description = String(b.description || '').trim().slice(0, 1500);
    const category = CATEGORIES.includes(b.category) ? b.category : 'Other Items';
    const condition = CONDITIONS.includes(b.condition) ? b.condition : 'Fairly used';
    const listingType = ['free', 'deal', 'clearance'].includes(b.listingType) ? b.listingType : 'sale';
    const price = listingType === 'free' ? 0 : money(b.price);
    const state = String(b.state || me.state || '').trim().slice(0, 60);
    const institution = String(b.institution || me.institution || '').trim().slice(0, 160);
    const campus = String(b.campus || me.campus || '').trim().slice(0, 120);
    const collectionLocation = safeMeetupLocation(b.collectionLocation || me.preferredLocation || '');
    if (collectionLocation === null) return fail(res, 400, 'Use a public campus landmark, not a house, flat or room address.');
    if (title.length < 3) return fail(res, 400, 'Give your item a clear title.');
    if (listingType === 'sale' && price < 100) return fail(res, 400, 'Price must be at least ₦100.');
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, MAX_PHOTOS) : [];
    const savedPhotos = [];
    try { for (const p of photos) savedPhotos.push(await saveDataUrl(p, 'item-photos')); }
    catch (e) { return fail(res, 400, e.message); }
    let videoUrl = '';
    if (b.videoUrl) { try { videoUrl = await saveDataUrl(b.videoUrl, 'item-videos'); } catch (e) { return fail(res, 400, e.message); } }
    const nowIso = new Date().toISOString();
    const pricing = await getPricing();
    const item = {
      sellerId: me.id, title, description, category, condition, listingType,
      price, commissionRate: listingType === 'free' ? 0 : pricing.sellerRate,
      originalPrice: b.originalPrice != null && listingType !== 'sale' ? money(b.originalPrice) : null,
      photos: savedPhotos, videoUrl,
      paymentNote: String(b.paymentNote || '').trim().slice(0, 120),
      state, institution, campus, collectionLocation: collectionLocation || '',
      negotiable: listingType === 'sale' ? !!b.negotiable : false,
      moderationStatus: 'approved', interestsCount: 0, viewsCount: 0,
      status: 'available', createdAt: nowIso, updatedAt: nowIso
    };
    let inserted;
    try {
      inserted = await dbInsert(TABLES.items, item);
    } catch (err) {
      // The additive nationwide migration may not yet be applied to an older
      // Supabase project. Keep normal sale posting functional with the original
      // item columns while making the migration requirement explicit for newer
      // listing types that the legacy schema cannot represent safely.
      if (!isMissingSchemaColumnError(err)) throw err;
      if (listingType !== 'sale') return fail(res, 503, 'This database still needs the CRI nationwide migration before Free Corner or special listings can be posted.');
      console.warn('Nationwide item columns unavailable; using legacy sale insert until migration is applied.');
      inserted = await dbInsert(TABLES.items, {
        sellerId: me.id, title, description, category, condition, price,
        // The pre-migration column is integer-typed; available listings still
        // use the live 2.5% policy in sellerRateForItem before booking.
        commissionRate: Math.round(pricing.sellerRate), photos: savedPhotos, videoUrl,
        paymentNote: String(b.paymentNote || '').trim().slice(0, 120),
        status: 'available', createdAt: nowIso, updatedAt: nowIso
      });
    }
    await logVicx(me.id, me.email, 'item_created', req);
    // Nearby listing alerts run after publication and never block the seller's
    // successful post. They are location-targeted and digest repeated uploads.
    notifyNewItem({ ...item, ...(inserted[0] || {}), id: inserted[0]?.id }, me.id).catch(() => {});
    return ok(res, { item: await itemOut(inserted[0], me, await getBuyerPricing(me.id)) });
  }

  if ((m = /^\/api\/items\/([\w-]+)$/.exec(pathname))) {
    const item = await dbFindOne(TABLES.items, `id=eq.${m[1]}`);
    if (!item) return fail(res, 404, 'Item not found.');
    if (method === 'GET') {
      if (!me) return fail(res, 401, 'Please sign in.');
      const existingBookingPromise = item.status === 'booked'
        ? dbFindOne(TABLES.bookings, `itemId=eq.${item.id}&status=in.(active,paid,delivered,overdue,refund_requested)`)
        : Promise.resolve(null);
      const [viewerPricing, seller, existingBooking] = await Promise.all([
        getBuyerPricing(me.id),
        cachedProfile(item.sellerId),
        existingBookingPromise
      ]);
      const out = await itemOut(item, me, viewerPricing, existingBooking);
      if (seller) {
        const canSeePhone = seller.id === me.id || (existingBooking && existingBooking.buyerId === me.id && ['paid', 'delivered', 'overdue', 'refund_requested'].includes(existingBooking.status));
        if (canSeePhone) out.seller = { ...out.seller, phone: seller.phone || '' };
        const canSeePaymentNote = seller.id === me.id || (existingBooking && existingBooking.buyerId === me.id);
        if (canSeePaymentNote) out.paymentNote = item.paymentNote || '';
      }
      if (existingBooking) {
        const buyerForName = me && (me.id === existingBooking.sellerId || me.id === existingBooking.buyerId)
          ? await cachedProfile(existingBooking.buyerId) : null;
        out.booking = {
          id: existingBooking.id, status: existingBooking.status, expiresAt: existingBooking.expiresAt, paidAt: existingBooking.paidAt,
          isMine: !!(me && existingBooking.buyerId === me.id), isSeller: !!(me && existingBooking.sellerId === me.id),
          buyerName: buyerForName ? buyerForName.name : null
        };
      }
      return ok(res, { item: out });
    }
    if (method === 'PATCH') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'Not your listing.');
      const b = await readBody(req);
      if (b.price != null) {
        if (item.listingType === 'free') return fail(res, 400, 'Free Corner listings do not have a price.');
        const price = money(b.price); if (price < 100) return fail(res, 400, 'Price must be at least ₦100.'); item.price = price;
      }
      if (b.status === 'sold' || b.status === 'available') item.status = b.status;
      if (b.title) item.title = String(b.title).trim().slice(0, 90);
      if (typeof b.description === 'string') item.description = String(b.description).trim().slice(0, 1500);
      item.updatedAt = new Date().toISOString();
      await dbUpdate(TABLES.items, `id=eq.${item.id}`, item);
      return ok(res, { item: await itemOut(item, me, await getBuyerPricing(me.id)) });
    }
    if (method === 'DELETE') {
      if (!me) return fail(res, 401, 'Please sign in.');
      if (item.sellerId !== me.id && me.role !== 'admin') return fail(res, 403, 'Not your listing.');
      await dbDelete(TABLES.items, `id=eq.${item.id}`);
      return ok(res, { ok: true });
    }
  }

  /* ---- saves, Free Corner & I Need It ---- */
  if (pathname === '/api/saves' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const rows = await optionalFind(TABLES.itemSaves, `profileId=eq.${me.id}&order=created_at.desc`);
    return ok(res, { saves: rows });
  }
  if (pathname === '/api/saves' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    if (!item) return fail(res, 404, 'Item not found.');
    const existing = await optionalFindOne(TABLES.itemSaves, `profileId=eq.${me.id}&itemId=eq.${item.id}`);
    if (!existing) await optionalInsert(TABLES.itemSaves, { profileId: me.id, itemId: item.id, createdAt: new Date().toISOString() });
    return ok(res, { ok: true, saved: true, itemId: item.id });
  }
  if ((m = /^\/api\/saves\/([\w-]+)$/.exec(pathname)) && method === 'DELETE') {
    if (!me) return fail(res, 401, 'Please sign in.');
    await optionalUpdate(TABLES.itemSaves, `profileId=eq.${me.id}&itemId=eq.${m[1]}`, { deletedAt: new Date().toISOString() });
    try { await dbDelete(TABLES.itemSaves, `profileId=eq.${me.id}&itemId=eq.${m[1]}`); } catch (e) {}
    return ok(res, { ok: true, saved: false });
  }

  if (pathname === '/api/free-corner' && method === 'GET') {
    let list = await dbFind(TABLES.items, `status=eq.available&order=created_at.desc`);
    list = list.filter(i => (i.listingType || 'sale') === 'free');
    const search = (query.get('search') || '').toLowerCase().trim();
    const state = query.get('state') || '';
    const institution = query.get('institution') || '';
    if (search) list = list.filter(i => `${i.title} ${i.description} ${i.state || ''} ${i.institution || ''} ${i.campus || ''}`.toLowerCase().includes(search));
    if (state && state !== 'All') list = list.filter(i => i.state === state);
    if (institution && institution !== 'All') list = list.filter(i => i.institution === institution);
    return ok(res, { items: await Promise.all(list.map(item => itemOut(item, null, null, undefined, true))) });
  }
  if (pathname === '/api/free-interests' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const itemId = query.get('itemId');
    if (itemId) {
      const item = await dbFindOne(TABLES.items, `id=eq.${itemId}`);
      if (!item || item.sellerId !== me.id) return fail(res, 403, 'Only the giver can view giveaway interests.');
      const rows = await optionalFind(TABLES.freeInterests, `itemId=eq.${itemId}&order=created_at.asc`);
      const interests = await Promise.all(rows.map(async x => ({ ...x, requester: await publicUser(await optionalFindOne(TABLES.profiles, `id=eq.${x.requesterId}`)) })));
      return ok(res, { interests });
    }
    const rows = await optionalFind(TABLES.freeInterests, `requesterId=eq.${me.id}&order=created_at.desc`);
    return ok(res, { interests: rows });
  }
  if (pathname === '/api/free-interests' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    if (!item || item.listingType !== 'free' || item.status !== 'available') return fail(res, 400, 'This free item is no longer available.');
    if (item.sellerId === me.id) return fail(res, 400, 'You cannot request your own giveaway.');
    const message = String(b.message || '').trim().slice(0, 500);
    const existing = await optionalFindOne(TABLES.freeInterests, `itemId=eq.${item.id}&requesterId=eq.${me.id}`);
    if (existing) return fail(res, 409, 'You have already expressed interest in this giveaway.');
    const rows = await optionalInsert(TABLES.freeInterests, { itemId: item.id, requesterId: me.id, message, status: 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    if (!rows.length) return fail(res, 503, 'Free Corner is being prepared. Please try again shortly.');
    await dbUpdate(TABLES.items, `id=eq.${item.id}`, { interestsCount: Number(item.interestsCount || 0) + 1, updatedAt: new Date().toISOString() });
    await notify(item.sellerId, 'free_corner', 'New Free Corner interest', `${me.name} is interested in “${titleForNotification(item.title)}”.`, { itemId: item.id, interestId: rows[0].id });
    return ok(res, { interest: rows[0] });
  }
  if ((m = /^\/api\/free-interests\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const interest = await optionalFindOne(TABLES.freeInterests, `id=eq.${m[1]}`);
    if (!interest) return fail(res, 404, 'Interest not found.');
    const item = await dbFindOne(TABLES.items, `id=eq.${interest.itemId}`);
    if (!item) return fail(res, 404, 'Giveaway not found.');
    const b = await readBody(req);
    const action = String(b.action || '');
    if (item.sellerId === me.id && ['selected', 'declined', 'collected'].includes(action)) {
      if (action === 'selected') {
        if (interest.status !== 'pending' || item.status !== 'available') return fail(res, 409, 'This giveaway already has a selected recipient or has been collected.');
        const collectionLocation = safeMeetupLocation(b.collectionLocation || item.collectionLocation || '');
        if (!collectionLocation) return fail(res, 400, 'Choose a public campus collection point, not a residential address.');
        const locked = await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.available`, { status: 'booked', updatedAt: new Date().toISOString() });
        if (!locked.length) return fail(res, 409, 'Another recipient was just selected.');
        const selectedRows = await optionalUpdate(TABLES.freeInterests, `id=eq.${interest.id}&status=eq.pending`, { status: 'selected', collectionLocation, updatedAt: new Date().toISOString() });
        if (!selectedRows.length) {
          await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.booked`, { status: 'available', updatedAt: new Date().toISOString() });
          return fail(res, 409, 'This interest is no longer pending.');
        }
        await optionalUpdate(TABLES.freeInterests, `itemId=eq.${item.id}&status=eq.pending&id=neq.${interest.id}`, { status: 'declined', updatedAt: new Date().toISOString() });
        await notify(interest.requesterId, 'free_corner', 'You were selected for a giveaway', `You were selected for “${titleForNotification(item.title)}”. Agree a safe campus collection point with the giver.`, { itemId: item.id, interestId: interest.id });
      } else if (action === 'declined') {
        if (interest.status !== 'pending') return fail(res, 400, 'Only pending interests can be declined.');
        await optionalUpdate(TABLES.freeInterests, `id=eq.${interest.id}&status=eq.pending`, { status: 'declined', updatedAt: new Date().toISOString() });
      } else {
        if (interest.status !== 'selected' || item.status !== 'booked') return fail(res, 400, 'This giveaway is not awaiting collection.');
        await optionalUpdate(TABLES.freeInterests, `id=eq.${interest.id}&status=eq.selected`, { status: 'collected', updatedAt: new Date().toISOString() });
        await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.booked`, { status: 'sold', updatedAt: new Date().toISOString() });
        await notify(interest.requesterId, 'free_corner', 'Giveaway marked collected', `The giveaway “${titleForNotification(item.title)}” was marked as collected.`, { itemId: item.id, interestId: interest.id });
      }
      return ok(res, { interest: await optionalFindOne(TABLES.freeInterests, `id=eq.${interest.id}`) });
    }
    if (interest.requesterId === me.id && action === 'cancel' && ['pending', 'selected'].includes(interest.status)) {
      await optionalUpdate(TABLES.freeInterests, `id=eq.${interest.id}`, { status: 'cancelled', updatedAt: new Date().toISOString() });
      if (interest.status === 'selected' && item.status === 'booked') await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date().toISOString() });
      return ok(res, { ok: true });
    }
    return fail(res, 403, 'You cannot change this interest.');
  }

  if (pathname === '/api/need-requests' && method === 'GET') {
    const mineOnly = query.get('mine') === '1';
    if (mineOnly && !me) return fail(res, 401, 'Please sign in.');
    const filter = mineOnly ? `requesterId=eq.${me.id}&order=created_at.desc` : `status=eq.open&expiresAt=gt.${encodeURIComponent(new Date().toISOString())}&order=created_at.desc`;
    const rows = await optionalFind(TABLES.needRequests, filter);
    const result = await Promise.all(rows.map(async row => {
      const requester = await optionalFindOne(TABLES.profiles, `id=eq.${row.requesterId}`);
      return { ...row, requester: await publicUser(requester) };
    }));
    return ok(res, { requests: result });
  }
  if (pathname === '/api/need-requests' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const title = String(b.title || '').trim().slice(0, 100);
    const description = String(b.description || '').trim().slice(0, 800);
    const maxBudget = money(b.maxBudget);
    const preferredLocation = safeMeetupLocation(b.preferredLocation || me.preferredLocation || '');
    if (title.length < 3) return fail(res, 400, 'Describe what you need.');
    if (preferredLocation === null) return fail(res, 400, 'Use a public campus landmark, not a house, flat or room address.');
    const expiresAt = new Date(Date.now() + Math.min(90, Math.max(1, Number(b.days) || 30)) * 86400000).toISOString();
    const rows = await optionalInsert(TABLES.needRequests, {
      requesterId: me.id, title, description, maxBudget,
      state: String(b.state || me.state || '').trim().slice(0, 60),
      institution: String(b.institution || me.institution || '').trim().slice(0, 160),
      campus: String(b.campus || me.campus || '').trim().slice(0, 120),
      preferredLocation: preferredLocation || '', status: 'open', expiresAt,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
    if (!rows.length) return fail(res, 503, 'I Need It is being prepared. Please try again shortly.');
    await logVicx(me.id, me.email, 'need_request_created', req);
    return ok(res, { request: rows[0] });
  }
  if ((m = /^\/api\/need-requests\/([\w-]+)\/responses$/.exec(pathname)) && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const request = await optionalFindOne(TABLES.needRequests, `id=eq.${m[1]}`);
    if (!request || request.status !== 'open') return fail(res, 400, 'This request is no longer open.');
    if (request.requesterId === me.id) return fail(res, 400, 'You cannot respond to your own request.');
    const b = await readBody(req);
    let itemId = null;
    if (b.itemId) {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      if (!item || item.sellerId !== me.id || item.status !== 'available') return fail(res, 400, 'That listing is not one of your available items.');
      itemId = item.id;
    }
    const rows = await optionalInsert(TABLES.needResponses, { requestId: request.id, sellerId: me.id, itemId, message: String(b.message || '').trim().slice(0, 600), status: 'sent', createdAt: new Date().toISOString() });
    if (!rows.length) return fail(res, 409, 'You have already responded to this request or the request is unavailable.');
    await notify(request.requesterId, 'need_request', 'A seller responded to your request', `${me.name} responded to “${titleForNotification(request.title)}”.`, { requestId: request.id, responseId: rows[0].id });
    return ok(res, { response: rows[0] });
  }
  if ((m = /^\/api\/need-responses\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const response = await optionalFindOne(TABLES.needResponses, `id=eq.${m[1]}`);
    if (!response) return fail(res, 404, 'Response not found.');
    const request = await optionalFindOne(TABLES.needRequests, `id=eq.${response.requestId}`);
    if (!request || request.requesterId !== me.id) return fail(res, 403, 'Only the requester can choose a response.');
    const action = String((await readBody(req)).action || '');
    if (!['accepted', 'declined'].includes(action)) return fail(res, 400, 'Unknown response action.');
    await optionalUpdate(TABLES.needResponses, `id=eq.${response.id}`, { status: action });
    if (action === 'accepted') {
      await optionalUpdate(TABLES.needRequests, `id=eq.${request.id}`, { status: 'fulfilled', updatedAt: new Date().toISOString() });
      await notify(response.sellerId, 'need_request', 'Your response was accepted', `Your response to “${titleForNotification(request.title)}” was accepted. Continue in messages and use a safe campus meetup point.`, { requestId: request.id, responseId: response.id });
    }
    return ok(res, { ok: true });
  }

  /* ---- rewards ---- */
  if (pathname === '/api/rewards' && method === 'GET') {
    const catalog = await optionalFind(TABLES.rewardCatalog, 'active=eq.true&order=points_cost.asc');
    if (!me) return ok(res, { catalog, signedIn: false });
    const [ledger, referrals, redemptions] = await Promise.all([
      optionalFind(TABLES.rewardLedger, `profileId=eq.${me.id}&order=created_at.desc&limit=50`),
      optionalFind(TABLES.referralEvents, `referrerId=eq.${me.id}&order=created_at.desc&limit=50`),
      optionalFind(TABLES.rewardRedemptions, `profileId=eq.${me.id}&order=created_at.desc&limit=30`)
    ]);
    const fresh = await optionalFindOne(TABLES.profiles, `id=eq.${me.id}`);
    return ok(res, { catalog, ledger, referrals, redemptions, pointsBalance: Number(fresh?.pointsBalance ?? me.pointsBalance ?? 0), referralCode: fresh?.referralCode || me.referralCode || null, signedIn: true });
  }
  if (pathname === '/api/rewards/redeem' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const reward = await optionalFindOne(TABLES.rewardCatalog, `id=eq.${b.rewardId}&active=eq.true`);
    if (!reward) return fail(res, 404, 'Reward not found.');
    const profile = await optionalFindOne(TABLES.profiles, `id=eq.${me.id}`);
    const balance = Number(profile?.pointsBalance || 0);
    if (balance < Number(reward.pointsCost)) return fail(res, 400, 'Not enough points yet.');
    if (reward.stock != null && Number(reward.stock) <= 0) return fail(res, 400, 'This reward is out of stock.');
    const redemptionRows = await optionalInsert(TABLES.rewardRedemptions, { profileId: me.id, rewardId: reward.id, pointsCost: reward.pointsCost, status: 'pending', note: '', createdAt: new Date().toISOString() });
    if (!redemptionRows.length) return fail(res, 503, 'Rewards are being prepared. Please try again shortly.');
    const ledgerRows = await optionalInsert(TABLES.rewardLedger, { profileId: me.id, points: -Number(reward.pointsCost), type: 'redemption', note: `Redeemed: ${reward.name}`, createdAt: new Date().toISOString() });
    if (!ledgerRows.length) return fail(res, 503, 'The redemption could not be completed.');
    await optionalUpdate(TABLES.profiles, `id=eq.${me.id}`, { pointsBalance: balance - Number(reward.pointsCost), updatedAt: new Date().toISOString() });
    if (reward.stock != null) await optionalUpdate(TABLES.rewardCatalog, `id=eq.${reward.id}`, { stock: Number(reward.stock) - 1 });
    return ok(res, { redemption: redemptionRows[0], pointsBalance: balance - Number(reward.pointsCost) });
  }

  /* ---- campus ambassadors ---- */
  if (pathname === '/api/ambassador' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const ambassador = await optionalFindOne(TABLES.ambassadors, `profileId=eq.${me.id}`);
    const events = ambassador ? await optionalFind(TABLES.referralEvents, `referrerId=eq.${me.id}&order=created_at.desc&limit=100`) : [];
    return ok(res, { ambassador, events });
  }
  if (pathname === '/api/ambassador' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const existing = await optionalFindOne(TABLES.ambassadors, `profileId=eq.${me.id}`);
    if (existing) return fail(res, 409, 'You already have an ambassador application.');
    const b = await readBody(req);
    const institution = String(b.institution || me.institution || '').trim().slice(0, 160);
    const campus = String(b.campus || me.campus || '').trim().slice(0, 120);
    if (!institution || !campus) return fail(res, 400, 'Choose your institution and campus first.');
    const code = `AMB-${String(institution).replace(/[^a-zA-Z]/g, '').slice(0, 5).toUpperCase() || 'CRI'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const rows = await optionalInsert(TABLES.ambassadors, { profileId: me.id, institution, campus, code, status: 'pending', monthlyTarget: 0, notes: String(b.notes || '').trim().slice(0, 500), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    if (!rows.length) return fail(res, 503, 'Ambassador registration is being prepared. Please try again shortly.');
    await notify(me.id, 'ambassador', 'Ambassador application received', 'The CRI team will review your campus ambassador application.', { ambassadorId: rows[0].id });
    return ok(res, { ambassador: rows[0] });
  }
  if ((m = /^\/api\/admin\/ambassadors\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const patch = { updatedAt: new Date().toISOString() };
    if (['pending', 'active', 'suspended', 'inactive'].includes(b.status)) patch.status = b.status;
    if (b.monthlyTarget != null) patch.monthlyTarget = Math.max(0, Math.floor(Number(b.monthlyTarget) || 0));
    if (typeof b.notes === 'string') patch.notes = b.notes.slice(0, 500);
    await optionalUpdate(TABLES.ambassadors, `id=eq.${m[1]}`, patch);
    return ok(res, { ambassador: await optionalFindOne(TABLES.ambassadors, `id=eq.${m[1]}`) });
  }

  /* ---- completed-transaction reviews ---- */
  if (pathname === '/api/reviews' && method === 'GET') {
    const itemId = query.get('itemId');
    const bookingId = query.get('bookingId');
    let filter = itemId ? `itemId=eq.${itemId}` : '';
    const rows = await optionalFind(TABLES.reviews, filter ? `${filter}&order=created_at.desc` : 'order=created_at.desc&limit=50');
    return ok(res, { reviews: rows });
  }
  if (pathname === '/api/reviews' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${b.bookingId}`);
    if (!booking || booking.buyerId !== me.id || !['released', 'confirmed'].includes(booking.status)) return fail(res, 400, 'Reviews are available only after a completed transaction.');
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    const rating = n => Math.min(5, Math.max(1, Math.floor(Number(b[n]) || 0)));
    const rows = await optionalInsert(TABLES.reviews, { bookingId: booking.id, reviewerId: me.id, sellerId: booking.sellerId, itemId: booking.itemId, communication: rating('communication'), accuracy: rating('accuracy'), conditionRating: rating('conditionRating'), overall: rating('overall'), comment: String(b.comment || '').trim().slice(0, 800), createdAt: new Date().toISOString() });
    if (!rows.length) return fail(res, 409, 'You have already reviewed this completed transaction.');
    await notify(booking.sellerId, 'review', 'You received a review', `${me.name} reviewed your completed transaction.`, { bookingId: booking.id, reviewId: rows[0].id });
    return ok(res, { review: rows[0] });
  }

  /* ---- users & profile ---- */
  if ((m = /^\/api\/users\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    return ok(res, { user: await publicUser(u) });
  }

  if (pathname === '/api/profile' && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const update = { updatedAt: new Date().toISOString() };
    const notificationPreferencesUpdate = b.notificationPreferences !== undefined
      ? sanitizeNotificationPreferences(b.notificationPreferences, me.notificationPreferences)
      : null;
    if (notificationPreferencesUpdate) update.notificationPreferences = notificationPreferencesUpdate;
    if (b.name) update.name = String(b.name).trim().slice(0, 60);
    if (typeof b.bio === 'string') update.bio = String(b.bio).trim().slice(0, 300);
    if (typeof b.phone === 'string') update.phone = String(b.phone).trim().slice(0, 25);
    if (typeof b.state === 'string') update.state = String(b.state).trim().slice(0, 60);
    if (typeof b.institution === 'string') update.institution = String(b.institution).trim().slice(0, 160);
    if (typeof b.campus === 'string') update.campus = String(b.campus).trim().slice(0, 120);
    if (typeof b.preferredLocation === 'string') {
      const preferredLocation = safeMeetupLocation(b.preferredLocation);
      if (preferredLocation === null) return fail(res, 400, 'Use a public campus landmark, not a house, flat or room address.');
      update.preferredLocation = preferredLocation;
    }
    if (b.avatar !== undefined) {
      try { update.avatar = b.avatar ? await saveDataUrl(b.avatar, 'avatars') : null; }
      catch (e) { return fail(res, 400, e.message); }
    }
    if (b.currentPassword || b.newPassword) {
      if (!b.currentPassword || !b.newPassword || !verifyPassword(b.currentPassword, me.passwordSalt, me.passwordHash)) return fail(res, 400, 'Current password is incorrect.');
      if (String(b.newPassword).length < 8) return fail(res, 400, 'New password must be at least 8 characters.');
      const pass = hashPassword(String(b.newPassword));
      update.passwordSalt = pass.salt; update.passwordHash = pass.hash;
    }
    try {
      await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, update);
    } catch (e) {
      // Keep ordinary profile edits working on an older database, while clearly
      // telling the client that notification controls need the additive column.
      if (notificationPreferencesUpdate && isMissingSchemaColumnError(e)) {
        delete update.notificationPreferences;
        await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, update);
        const updatedWithoutPreferences = await dbFindOne(TABLES.profiles, `id=eq.${me.id}`);
        return ok(res, {
          user: await publicUser(updatedWithoutPreferences, true),
          notificationPreferences: notificationPreferencesUpdate,
          notificationPreferencesSaved: false,
          warning: 'Notification controls need the latest CRI database migration.'
        });
      }
      throw e;
    }
    invalidateNotificationPreferences(me.id);
    const updated = await dbFindOne(TABLES.profiles, `id=eq.${me.id}`);
    return ok(res, { user: await publicUser(updated, true), notificationPreferencesSaved: !!notificationPreferencesUpdate });
  }

  /* ---- messages ---- */
  if (pathname === '/api/messages/threads' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const messages = await dbFind(TABLES.messages, `or=(from_id.eq.${me.id},to_id.eq.${me.id})&order=created_at.desc`);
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
    const convo = await dbFind(TABLES.messages, `or=(and(from_id.eq.${me.id},to_id.eq.${withId}),and(from_id.eq.${withId},to_id.eq.${me.id}))&order=created_at.asc`);
    await dbUpdate(TABLES.messages, `from_id=eq.${withId}&to_id=eq.${me.id}&read=eq.false`, { read: true });
    return ok(res, { messages: convo, user: await publicUser(other) });
  }

  if (pathname === '/api/messages' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const to = await dbFindOne(TABLES.profiles, `id=eq.${b.toId}`);
    if (!to) return fail(res, 404, 'User not found.');
    if (to.id === me.id) return fail(res, 400, 'Cannot message yourself.');
    const body = String(b.body || '').trim().slice(0, 800);
    if (!body) return fail(res, 400, 'Type a message.');
    let itemId = null;
    if (b.itemId && await dbFindOne(TABLES.items, `id=eq.${b.itemId}`)) itemId = b.itemId;
    const msg = await dbInsert(TABLES.messages, { fromId: me.id, toId: to.id, itemId, body, createdAt: new Date().toISOString(), read: false });
    // Message notifications are intentionally one per message. Optional
    // browser summaries are grouped separately, so an active conversation is
    // never silently collapsed in the in-app notification centre.
    await notify(to.id, 'message', `New message from ${String(me.name || 'a student').slice(0, 60)}`, body, {
      messageId: msg[0]?.id, fromId: me.id, itemId
    });
    return ok(res, { message: msg[0] });
  }

  /* ---- offers / negotiation ---- */
  if (pathname === '/api/offers' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const rows = await optionalFind(TABLES.offers, `or=(buyer_id.eq.${me.id},seller_id.eq.${me.id})&order=created_at.desc`);
    const offers = await Promise.all(rows.map(async offer => {
      const item = await dbFindOne(TABLES.items, `id=eq.${offer.itemId}`);
      const buyer = await dbFindOne(TABLES.profiles, `id=eq.${offer.buyerId}`);
      const seller = await dbFindOne(TABLES.profiles, `id=eq.${offer.sellerId}`);
      return { ...offer, itemTitle: item?.title || 'Removed item', itemPhotos: item?.photos || [], buyer: await publicUser(buyer), seller: await publicUser(seller) };
    }));
    return ok(res, { offers });
  }
  if (pathname === '/api/offers' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    const amount = money(b.amount);
    if (!item || item.status !== 'available' || item.listingType === 'free') return fail(res, 400, 'This item is not available for an offer.');
    if (item.sellerId === me.id) return fail(res, 400, 'You cannot offer on your own listing.');
    if (item.listingType === 'free') return fail(res, 400, 'Free Corner uses the interest workflow.');
    if (amount < 100 || amount > Number(item.price || 0)) return fail(res, 400, 'Offer must be between ₦100 and the listed price.');
    const existing = await optionalFindOne(TABLES.offers, `itemId=eq.${item.id}&buyerId=eq.${me.id}&status=eq.pending`);
    if (existing) return fail(res, 409, 'You already have a pending offer on this item.');
    const rows = await optionalInsert(TABLES.offers, { itemId: item.id, buyerId: me.id, sellerId: item.sellerId, amount, message: String(b.message || '').trim().slice(0, 500), status: 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    if (!rows.length) return fail(res, 503, 'Offers are being prepared. Please try again shortly.');
    await notify(item.sellerId, 'offer', 'New offer on your listing', `${me.name} offered ${nairaForServer(amount)} for “${titleForNotification(item.title)}”.`, { offerId: rows[0].id, itemId: item.id });
    return ok(res, { offer: rows[0] });
  }
  if ((m = /^\/api\/offers\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const offer = await optionalFindOne(TABLES.offers, `id=eq.${m[1]}`);
    if (!offer) return fail(res, 404, 'Offer not found.');
    const action = String((await readBody(req)).action || '');
    if (action === 'cancel' && offer.buyerId === me.id && offer.status === 'pending') {
      await optionalUpdate(TABLES.offers, `id=eq.${offer.id}`, { status: 'cancelled', updatedAt: new Date().toISOString() });
      return ok(res, { ok: true });
    }
    if (!['accept', 'decline'].includes(action) || offer.sellerId !== me.id || offer.status !== 'pending') return fail(res, 403, 'You cannot change this offer.');
    if (action === 'decline') {
      await optionalUpdate(TABLES.offers, `id=eq.${offer.id}`, { status: 'declined', updatedAt: new Date().toISOString() });
      await notify(offer.buyerId, 'offer', 'Offer declined', 'The seller declined your offer. You can browse other listings.', { offerId: offer.id });
      return ok(res, { offer: await optionalFindOne(TABLES.offers, `id=eq.${offer.id}`) });
    }
    const item = await dbFindOne(TABLES.items, `id=eq.${offer.itemId}`);
    if (!item || item.status !== 'available') return fail(res, 400, 'The listing is no longer available.');
    const pricing = await getPricing();
    const buyerPolicy = await getBuyerPricing(offer.buyerId);
    const buyerCommission = feeFor(offer.amount, buyerPolicy.buyerRate);
    const sellerCommission = sellerCommissionFor(offer.amount, sellerRateForItem(item, pricing));
    const nowIso = new Date().toISOString();
    const feeColumnsReady = await supportsPaymentFeeColumns();
    const orderTotal = offer.amount + buyerCommission;
    const payment = feeColumnsReady ? paymentBreakdown(orderTotal) : { paymentAmount: orderTotal, paymentFee: 0, paymentFeeModel: 'legacy_merchant_absorbed', paymentFeeRate: null };
    const locked = await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.available`, { status: 'booked', price: offer.amount, updatedAt: nowIso });
    if (!locked.length) return fail(res, 409, 'The listing was just booked by someone else.');
    let bookingRows;
    const offerBooking = { itemId: item.id, buyerId: offer.buyerId, sellerId: item.sellerId, offerId: offer.id, price: offer.amount, commission: buyerCommission, buyerCommission, sellerCommission, total: orderTotal, status: 'active', createdAt: nowIso, expiresAt: new Date(Date.now() + BOOKING_MS).toISOString(), paidAt: null, updatedAt: nowIso };
    if (feeColumnsReady) Object.assign(offerBooking, { paymentAmount: payment.paymentAmount, paymentFee: payment.paymentFee, paymentFeeModel: payment.paymentFeeModel, paymentFeeRate: payment.paymentFeeRate });
    if (await payoutSchemaAvailable()) Object.assign(offerBooking, { paymentStatus: 'unpaid', escrowStatus: 'not_funded', payoutStatus: null });
    if (await supportsBookingPurchaseNumber()) offerBooking.buyerPurchaseNumber = buyerPolicy.buyerPurchaseCount + 1;
    try {
      bookingRows = await dbInsert(TABLES.bookings, offerBooking);
    } catch (e) {
      await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.booked`, { status: 'available', price: item.price, updatedAt: new Date().toISOString() });
      throw e;
    }
    await optionalUpdate(TABLES.offers, `id=eq.${offer.id}`, { status: 'accepted', updatedAt: nowIso });
    await optionalUpdate(TABLES.offers, `itemId=eq.${item.id}&status=eq.pending&id=neq.${offer.id}`, { status: 'declined', updatedAt: nowIso });
    await notify(offer.buyerId, 'offer', 'Your offer was accepted', `Your offer for “${titleForNotification(item.title)}” was accepted. Complete payment within 24 hours.`, { offerId: offer.id, bookingId: bookingRows[0]?.id, itemId: item.id });
    return ok(res, { offer: await optionalFindOne(TABLES.offers, `id=eq.${offer.id}`), booking: bookingRows[0] });
  }

  /* ---- seller payout account ---- */
  if (pathname === '/api/payout-banks' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!PAYSTACK_SECRET_KEY) return fail(res, 503, 'Paystack is not configured on the server.');
    try {
      const result = await paystackRequest('GET', '/bank?country=nigeria&perPage=100');
      const banks = (result.data || []).map(bank => ({ name: String(bank.name || '').slice(0, 160), code: String(bank.code || '').slice(0, 40) })).filter(bank => bank.name && bank.code);
      return ok(res, { banks });
    } catch (e) { return fail(res, 502, safeProviderError(e)); }
  }
  if (pathname === '/api/payout-account' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!await payoutSchemaAvailable()) return ok(res, { configured: false, migrationApplied: false, account: null });
    const account = await dbFindOne(TABLES.payoutAccounts, `profileId=eq.${me.id}&provider=eq.paystack`);
    return ok(res, { configured: !!account, migrationApplied: true, account: payoutAccountOut(account) });
  }
  if (pathname === '/api/payout-account' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!await payoutSchemaAvailable()) return fail(res, 503, 'The payout setup migration has not been applied yet.');
    try {
      const account = await savePayoutAccount(me.id, await readBody(req));
      return ok(res, { account });
    } catch (e) { return fail(res, 502, safeProviderError(e)); }
  }

  /* ---- Paystack checkout (optional until PAYSTACK_SECRET_KEY is added) ---- */
  if (pathname === '/api/payments/initialize' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!PAYSTACK_SECRET_KEY) return fail(res, 503, 'Paystack is not configured yet. Add PAYSTACK_SECRET_KEY in Render.');
    const body = await readBody(req);
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${body.bookingId}`);
    if (!booking || booking.buyerId !== me.id) return fail(res, 404, 'Booking not found.');
    if (booking.status !== 'active' || booking.paymentStatus === 'paid' || booking.paymentStatus === 'refunded') return fail(res, 400, 'This booking is no longer awaiting payment.');
    const reference = await reservePaymentReference(booking);
    const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:-]/g, '');
    try {
      const result = await paystackRequest('POST', '/transaction/initialize', {
        email: me.email,
        amount: expectedPaymentAmount(booking) * 100,
        currency: 'NGN',
        reference,
        callback_url: `${isHttps(req) ? 'https' : 'http'}://${host}/?paystack_reference=${encodeURIComponent(reference)}`,
        metadata: { booking_id: booking.id, platform: 'CRI Campus Thrift Hub' }
      });
      return ok(res, { authorizationUrl: result.data.authorization_url, reference });
    } catch (e) { return fail(res, 502, e.message); }
  }

  if (pathname === '/api/payments/verify' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    if (!PAYSTACK_SECRET_KEY) return fail(res, 503, 'Paystack is not configured yet.');
    const body = await readBody(req);
    const reference = String(body.reference || '').trim().slice(0, 120);
    if (!reference) return fail(res, 400, 'Payment reference is required.');
    try {
      const result = await paystackRequest('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
      const tx = result.data || {};
      const bookingId = tx.metadata && tx.metadata.booking_id;
      const booking = bookingId ? await dbFindOne(TABLES.bookings, `id=eq.${bookingId}`) : null;
      if (!booking || booking.buyerId !== me.id) return fail(res, 403, 'Payment booking could not be verified.');
      if (tx.status !== 'success' || Number(tx.amount) !== expectedPaymentAmount(booking) * 100 || tx.currency !== 'NGN') {
        return fail(res, 400, 'Paystack did not confirm the expected amount.');
      }
      if (providerFeeMismatch(booking, tx)) {
        const mismatchEventId = `verify:${reference}`.slice(0, 180);
        await paymentEventOnce({ bookingId: booking.id, providerEventId: mismatchEventId, eventType: 'charge.verified', reference: tx.reference || reference, providerTransactionId: tx.id == null ? null : String(tx.id), status: 'fee_mismatch', amount: Number(tx.amount), currency: tx.currency || 'NGN', payload: safePaymentPayload(tx) });
        await paymentEventProcessed(mismatchEventId, 'fee_mismatch');
        await notifyAdmins('payment', 'Paystack fee mismatch requires review', `Paystack reported a collection fee different from the stored checkout fee for booking ${booking.id}. Payment was not released into the normal escrow flow.`, { bookingId: booking.id, dedupeKey: `payment-fee-mismatch:${booking.id}:${tx.id || reference}` });
        return fail(res, 409, 'Paystack reported a different processing fee than the checkout estimate. CRI support must review this payment before delivery.');
      }
      const updatedBooking = await markBookingPaidFromPaystack(booking, tx, tx.reference || reference, req, null, 'charge.verified');
      return ok(res, { ok: true, booking: await bookingOut(updatedBooking) });
    } catch (e) { return fail(res, 502, e.message); }
  }

  /* ---- bookings ---- */
  if (pathname === '/api/bookings' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    let bookings = await dbFind(TABLES.bookings, `or=(buyer_id.eq.${me.id},seller_id.eq.${me.id})&order=created_at.desc`);
    // Release unpaid 24-hour holds before returning the list.
    for (const b of bookings) {
      if (b.status === 'active' && b.expiresAt && new Date(b.expiresAt).getTime() <= Date.now()) {
        await dbUpdate(TABLES.bookings, `id=eq.${b.id}`, { status: 'expired', closedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        await dbUpdate(TABLES.items, `id=eq.${b.itemId}`, { status: 'available', updatedAt: new Date().toISOString() });
        b.status = 'expired';
      }
      if (b.status === 'paid' && b.paidAt && Date.now() - new Date(b.paidAt).getTime() >= 24 * 3600 * 1000 && !b.deliveryDetails) {
        if (b.status !== 'refund_requested') {
          await dbUpdate(TABLES.bookings, `id=eq.${b.id}`, { status: 'overdue', overdueAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
          b.status = 'overdue';
        }
      }
    }
    return ok(res, { bookings: await Promise.all(bookings.map(bookingOut)) });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
    if (!item) return fail(res, 404, 'Item not found.');
    if (item.sellerId === me.id) return fail(res, 400, 'Your own listing.');
    if (item.status !== 'available') return fail(res, 400, 'Not available.');
    if ((item.listingType || 'sale') === 'free') return fail(res, 400, 'Free Corner items use the interest and collection workflow.');
    const pricing = await getPricing();
    const buyerPolicy = await getBuyerPricing(me.id);
    const buyerCommission = item.listingType === 'free' ? 0 : feeFor(item.price, buyerPolicy.buyerRate);
    const sellerCommission = item.listingType === 'free' ? 0 : sellerCommissionFor(item.price, sellerRateForItem(item, pricing));
    const total = Number(item.price || 0) + buyerCommission;
    const feeColumnsReady = await supportsPaymentFeeColumns();
    const payment = feeColumnsReady ? paymentBreakdown(total) : { paymentAmount: total, paymentFee: 0, paymentFeeModel: 'legacy_merchant_absorbed', paymentFeeRate: null };
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + BOOKING_MS).toISOString();
    const booking = {
      itemId: item.id, buyerId: me.id, sellerId: item.sellerId,
      price: item.price, commission: buyerCommission, buyerCommission, sellerCommission, total,
      status: 'active', createdAt: nowIso, expiresAt, paidAt: null, updatedAt: nowIso
    };
    if (feeColumnsReady) Object.assign(booking, { paymentAmount: payment.paymentAmount, paymentFee: payment.paymentFee, paymentFeeModel: payment.paymentFeeModel, paymentFeeRate: payment.paymentFeeRate });
    if (await payoutSchemaAvailable()) Object.assign(booking, { paymentStatus: 'unpaid', escrowStatus: 'not_funded', payoutStatus: null });
    if (await supportsBookingPurchaseNumber()) booking.buyerPurchaseNumber = buyerPolicy.buyerPurchaseCount + 1;
    const locked = await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.available`, { status: 'booked', updatedAt: nowIso });
    if (!locked.length) return fail(res, 409, 'This item was just booked by someone else.');
    let inserted;
    try { inserted = await dbInsert(TABLES.bookings, booking); }
    catch (e) {
      await dbUpdate(TABLES.items, `id=eq.${item.id}&status=eq.booked`, { status: 'available', updatedAt: new Date().toISOString() });
      throw e;
    }
    await notify(item.sellerId, 'booking', 'Someone booked your listing', `${me.name} booked “${titleForNotification(item.title)}”. Payment is still due within 24 hours.`, { bookingId: inserted[0]?.id, itemId: item.id, dedupeKey: `booking:${inserted[0]?.id}` });
    await notify(me.id, 'booking', 'Your booking is confirmed', `“${titleForNotification(item.title)}” is reserved for you. Complete payment within 24 hours.`, { bookingId: inserted[0]?.id, itemId: item.id, dedupeKey: `booking-buyer:${inserted[0]?.id}` });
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
    const body = await readBody(req);
    const action = body.action;
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    if (action === 'paid' && isBuyer && booking.status === 'active') {
      if (PAYSTACK_SECRET_KEY) return fail(res, 400, 'Please complete this payment through Paystack.');
      const paidAt = new Date();
      const manualPaymentPatch = {
        status: 'paid', paidAt: paidAt.toISOString(),
        deliveryDeadline: new Date(paidAt.getTime() + 24 * 3600 * 1000).toISOString(),
        updatedAt: paidAt.toISOString()
      };
      if (await payoutSchemaAvailable()) Object.assign(manualPaymentPatch, { paymentProvider: 'manual', paymentStatus: 'paid', paymentVerifiedAt: paidAt.toISOString(), escrowStatus: 'held' });
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, manualPaymentPatch);
      await notify(booking.sellerId, 'payment', 'Payment received in escrow', 'The buyer recorded payment for your listing. Provide safe delivery details and mark the item delivered when ready.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `payment:${booking.id}` });
      await notify(booking.buyerId, 'payment', 'Payment recorded', 'Your payment is marked as protected in CRI escrow until you confirm receipt.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `payment-buyer:${booking.id}` });
    } else if (action === 'provide_delivery_details' && isSeller && (booking.status === 'paid' || booking.status === 'overdue')) {
      const phone = String(body.phone || '').trim().slice(0, 25);
      const time = String(body.time || '').trim().slice(0, 80);
      const location = safeMeetupLocation(body.location || '');
      if (!phone || !time || !location) return fail(res, 400, 'Phone, delivery time and a safe public-campus location are required.');
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, {
        deliveryDetails: { phone, time, location, providedAt: new Date().toISOString() },
        updatedAt: new Date().toISOString()
      });
      await notify(booking.buyerId, 'transaction', 'Delivery details shared', 'The seller shared a safe public-campus meetup plan. Review it in your booking before meeting.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `delivery-details:${booking.id}` });
    } else if (action === 'delivered' && isSeller && (booking.status === 'paid' || booking.status === 'overdue')) {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'delivered', deliveredAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      await notify(booking.buyerId, 'transaction', 'Seller marked the item delivered', 'Inspect the item and confirm receipt only when you are satisfied.', { bookingId: booking.id });
    } else if (action === 'request_refund' && isBuyer && (booking.status === 'overdue' || (booking.status === 'paid' && booking.paidAt && Date.now() - new Date(booking.paidAt).getTime() >= 24 * 3600 * 1000))) {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'refund_requested', refundRequestedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      await notify(booking.sellerId, 'transaction', 'Buyer requested a refund', 'The buyer requested an administrator-authorized refund because delivery is overdue. Keep any evidence and respond in Messages.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `refund-requested-seller:${booking.id}` });
      await notifyAdmins('transaction', 'Refund request needs review', `A buyer requested a refund for booking ${booking.id}.`, { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `refund-requested-admin:${booking.id}` });
    } else if (action === 'release' && isBuyer && (booking.status === 'paid' || booking.status === 'delivered')) {
      const payoutReady = await payoutSchemaAvailable();
      await releaseEscrow(booking.id, 'buyer_confirmed', me.id);
      const sellerForLog = await dbFindOne(TABLES.profiles, `id=eq.${booking.sellerId}`);
      await logVicx(booking.sellerId, sellerForLog ? sellerForLog.email : 'unknown', payoutReady ? 'payout_requested' : 'escrow_released', req, payoutReady ? `Payout requested — booking ${booking.id}` : `Escrow released — booking ${booking.id}`);
    } else if (action === 'cancel' && isBuyer && (booking.status === 'active' || booking.status === 'paid')) {
      if (booking.status === 'paid') await refundEscrow(booking.id, 'buyer cancelled');
      else await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'cancelled', closedAt: new Date().toISOString() });
      if (item) await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date().toISOString() });
      await notify(booking.sellerId, 'transaction', 'Booking cancelled', 'The buyer cancelled the booking. Your listing is available again.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `booking-cancelled-seller:${booking.id}` });
    } else if (action === 'decline' && isSeller && booking.status === 'active') {
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'declined', closedAt: new Date().toISOString() });
      if (item) await dbUpdate(TABLES.items, `id=eq.${item.id}`, { status: 'available', updatedAt: new Date().toISOString() });
      await notify(booking.buyerId, 'transaction', 'Booking declined', 'The seller declined this booking. Your payment was not taken; you can browse other listings.', { bookingId: booking.id, itemId: booking.itemId, dedupeKey: `booking-declined-buyer:${booking.id}` });
    } else {
      return fail(res, 400, 'Action not allowed.');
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
      return fail(res, 400, 'Payment must be held in escrow.');
    }
    if (await dbFindOne(TABLES.fraudCases, `bookingId=eq.${booking.id}&status=in.(open,reviewing)`)) {
      return fail(res, 409, 'Case already open.');
    }
    const statement = String(b.statement || '').trim().slice(0, 1000);
    if (statement.length < 10) return fail(res, 400, 'Describe what happened (10+ chars).');
    const accused = await dbFindOne(TABLES.profiles, `id=eq.${booking.sellerId}`);
    const item = await dbFindOne(TABLES.items, `id=eq.${booking.itemId}`);
    const accusedEvents = await dbFind(TABLES.vicxEvents, `profileId=eq.${booking.sellerId}&order=at.asc&limit=500`);
    const communication = await dbFind(TABLES.messages, `itemId=eq.${booking.itemId}&or=(and(from_id.eq.${booking.sellerId},to_id.eq.${booking.buyerId}),and(from_id.eq.${booking.buyerId},to_id.eq.${booking.sellerId}))&order=created_at.asc&limit=500`);
    const sellerIps = [...new Set(accusedEvents.map(x => x.ip).filter(Boolean))];
    const sellerDevices = [...new Set(accusedEvents.map(x => x.device).filter(Boolean))];
    const sellerDeviceIds = [...new Set(accusedEvents.map(x => x.deviceId).filter(Boolean))];
    const ipLocationRows = await Promise.all(sellerIps.map(ip => dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`)));
    const ipLocations = Object.fromEntries(sellerIps.map((ip, i) => [ip, ipLocationRows[i]]).filter(([, row]) => row));
    const sellerMessages = communication.filter(x => x.fromId === booking.sellerId);
    const buyerMessages = communication.filter(x => x.fromId === booking.buyerId);
    const evidence = {
      accusedName: accused ? accused.name : 'Deleted account',
      accusedEmail: accused ? accused.email : 'unknown',
      accusedPhone: accused ? (accused.phone || '') : '',
      accusedSuspended: accused ? !!accused.suspended : false,
      accusedTncVersion: accused ? (accused.tncVersion || null) : null,
      ips: sellerIps, devices: sellerDevices, deviceIds: sellerDeviceIds,
      ipLocations, linkedAccounts: [], gpsLocation: accused ? (accused.location || null) : null,
      lastSellerMessageAt: sellerMessages.length ? sellerMessages[sellerMessages.length - 1].createdAt : null,
      messagesFromSeller: sellerMessages.length, messagesFromBuyer: buyerMessages.length
    };
    const insertedCases = await dbInsert(TABLES.fraudCases, {
      bookingId: booking.id, reporterId: me.id, accusedId: booking.sellerId,
      itemId: booking.itemId, itemTitle: item ? item.title : 'Removed item',
      amount: booking.total, paidAt: booking.paidAt || booking.createdAt,
      statement, status: 'open', createdAt: new Date().toISOString()
    });
    const kase = { ...(insertedCases[0] || {}), evidence };
    if (kase.id) await dbInsert(TABLES.fraudCaseEvidence, { caseId: kase.id, ...evidence });
    await logVicx(me.id, me.email, 'fraud_reported', req, `Case ${kase.id || booking.id}`);
    return ok(res, { case: kase });
  }

  if (pathname === '/api/fraud-cases' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const cases = await dbFind(TABLES.fraudCases, `reporterId=eq.${me.id}&order=created_at.desc`);
    return ok(res, { cases });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = await dbFindOne(TABLES.fraudCases, `id=eq.${m[1]}`);
    if (!kase) return fail(res, 404, 'Case not found.');
    const evidence = await dbFindOne(TABLES.fraudCaseEvidence, `caseId=eq.${kase.id}`);
    const reporter = kase.reporterId ? await dbFindOne(TABLES.profiles, `id=eq.${kase.reporterId}`) : null;
    const accused = kase.accusedId ? await dbFindOne(TABLES.profiles, `id=eq.${kase.accusedId}`) : null;
    const ev = evidence || { ips: [], devices: [], deviceIds: [], ipLocations: {}, linkedAccounts: [], messagesFromSeller: 0, messagesFromBuyer: 0, lastSellerMessageAt: null, gpsLocation: null, accusedName: accused?.name || 'Deleted account', accusedEmail: accused?.email || 'unknown', accusedPhone: accused?.phone || '', accusedSuspended: !accused };
    const ips = Array.isArray(ev.ips) ? ev.ips : [];
    const locationRows = await Promise.all(ips.map(ip => dbFindOne(TABLES.ipLocations, `ip=eq.${encodeURIComponent(ip)}`)));
    const ipLocations = { ...(ev.ipLocations || {}) };
    ips.forEach((ip, i) => { if (locationRows[i]) ipLocations[ip] = locationRows[i]; });
    return ok(res, { case: { ...kase, evidence: ev }, reporter: reporter ? await publicUser(reporter, true) : null, accusedNowLocation: accused?.location || null, ipLocations });
  }

  if ((m = /^\/api\/fraud-cases\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const kase = await dbFindOne(TABLES.fraudCases, `id=eq.${m[1]}`);
    if (!kase) return fail(res, 404, 'Case not found.');
    const action = (await readBody(req)).action;
    if (action === 'confirm_fraud') {
      await dbUpdate(TABLES.fraudCases, `id=eq.${kase.id}`, { status: 'confirmed', resolvedAt: new Date().toISOString(), resolution: 'Confirmed fraud' });
      const booking = await dbFindOne(TABLES.bookings, `id=eq.${kase.bookingId}`);
      if (booking && (booking.status === 'paid' || booking.status === 'delivered')) await refundEscrow(booking.id, `fraud case ${kase.id}`, me.id);
      const accused = await dbFindOne(TABLES.profiles, `id=eq.${kase.accusedId}`);
      if (accused) await dbUpdate(TABLES.profiles, `id=eq.${kase.accusedId}`, { suspended: true });
      const accusedEvents = kase.accusedId ? await dbFind(TABLES.vicxEvents, `profileId=eq.${kase.accusedId}&limit=500`) : [];
      const storedEvidence = await optionalFindOne(TABLES.fraudCaseEvidence, `caseId=eq.${kase.id}`);
      const identities = new Map();
      for (const event of accusedEvents) {
        if (event.ip) identities.set('ip:' + event.ip, { kind: 'ip', value: event.ip });
        if (event.deviceId) identities.set('device:' + event.deviceId, { kind: 'device', value: event.deviceId });
      }
      for (const ip of (storedEvidence?.ips || [])) identities.set('ip:' + ip, { kind: 'ip', value: ip });
      for (const deviceId of (storedEvidence?.deviceIds || [])) identities.set('device:' + deviceId, { kind: 'device', value: deviceId });
      await Promise.all([...identities.values()].map(identity => optionalInsert(TABLES.blacklist, { ...identity, reason: `Confirmed fraud case ${kase.id}`, caseId: kase.id, createdAt: new Date().toISOString() })));
      await logVicx(kase.accusedId, accused?.email || 'unknown', 'account_suspended', req, `Confirmed fraud case ${kase.id}; identities blacklisted`);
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

  /* ---- admin: provider refund verification and authorization ---- */
  if ((m = /^\/api\/admin\/refunds\/([\w-]+)\/verify$/.exec(pathname)) && method === 'POST') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${m[1]}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    try { return ok(res, { booking: await verifyProviderRefund(booking, me.id) }); }
    catch (e) { return fail(res, 502, safeProviderError(e)); }
  }

  /* ---- admin: 24-hour refund authorization ---- */
  if ((m = /^\/api\/admin\/refunds\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const booking = await dbFindOne(TABLES.bookings, `id=eq.${m[1]}`);
    if (!booking) return fail(res, 404, 'Booking not found.');
    const body = await readBody(req);
    if (body.action === 'authorize_refund') {
      if (!['overdue', 'refund_requested'].includes(booking.status)) return fail(res, 400, 'This booking is not awaiting an authorized refund.');
      const refundedBooking = await refundEscrow(booking.id, 'administrator authorized non-delivery refund', me.id);
      await dbUpdate(TABLES.items, `id=eq.${booking.itemId}`, { status: 'available', updatedAt: new Date().toISOString() });
      await logVicx(booking.buyerId, (await dbFindOne(TABLES.profiles, `id=eq.${booking.buyerId}`))?.email || 'unknown', refundedBooking?.paymentStatus === 'refunded' ? 'escrow_refunded' : 'refund_requested', req, `Admin refund ${booking.id}`);
    } else if (body.action === 'deny_refund') {
      if (!['overdue', 'refund_requested'].includes(booking.status)) return fail(res, 400, 'This booking is not awaiting a refund decision.');
      await dbUpdate(TABLES.bookings, `id=eq.${booking.id}`, { status: 'refund_denied', refundDeniedBy: me.id, refundDeniedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    } else return fail(res, 400, 'Unknown refund action.');
    return ok(res, { booking: await bookingOut(await dbFindOne(TABLES.bookings, `id=eq.${booking.id}`)) });
  }

  /* ---- admin: low-noise app announcements ---- */
  if (pathname === '/api/admin/announcements' && method === 'POST') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const title = String(b.title || '').trim().slice(0, 120);
    const body = String(b.body || '').trim().slice(0, 500);
    const scope = ['all', 'state', 'institution', 'campus'].includes(b.scope) ? b.scope : 'all';
    const value = String(b.value || '').trim().slice(0, 160).toLowerCase();
    if (title.length < 3 || body.length < 3) return fail(res, 400, 'Add a clear announcement title and message.');
    const announcementId = crypto.createHash('sha256').update(`${title}\0${body}\0${scope}\0${value}`).digest('hex').slice(0, 24);
    const profiles = await dbFind(TABLES.profiles, 'role=eq.user&limit=2000', 'id,state,institution,campus,notification_preferences');
    const recipients = profiles.filter(profile => {
      if (scope === 'all') return true;
      return String(profile[scope] || '').trim().toLowerCase() === value;
    });
    let sent = 0;
    for (const profile of recipients) {
      const rows = await notify(profile.id, 'announcement', title, body, {
        announcementId, dedupeKey: 'app-updates-digest', cooldownMs: NOTIFICATION_COOLDOWN_MS.announcement
      }, { preferences: profile.notificationPreferences });
      if (rows.length) sent++;
    }
    return ok(res, { sent, matched: recipients.length, scope });
  }

  /* ---- admin: normalized payout monitor and protected actions ---- */
  if (pathname === '/api/admin/payouts' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    return ok(res, { ...(await adminPayoutMonitor()), provider: 'paystack', webhookPath: '/api/paystack/webhook' });
  }
  if ((m = /^\/api\/admin\/payouts\/([\w-]+)\/verify$/.exec(pathname)) && method === 'POST') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    if (!await payoutSchemaAvailable()) return fail(res, 503, 'The payout setup migration has not been applied yet.');
    const payout = await dbFindOne(TABLES.payouts, `id=eq.${m[1]}`);
    if (!payout) return fail(res, 404, 'Payout not found.');
    try { return ok(res, { payout: await verifyProviderPayout(payout, me.id) }); }
    catch (e) { return fail(res, 502, safeProviderError(e)); }
  }
  if ((m = /^\/api\/admin\/payouts\/([\w-]+)\/retry$/.exec(pathname)) && method === 'POST') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    if (!await payoutSchemaAvailable()) return fail(res, 503, 'The payout setup migration has not been applied yet.');
    const body = await readBody(req);
    if (body.confirmation !== 'no_successful_transfer') return fail(res, 400, 'Retry requires explicit confirmation that no successful provider transfer exists.');
    const payout = await dbFindOne(TABLES.payouts, `id=eq.${m[1]}`);
    if (!payout) return fail(res, 404, 'Payout not found.');
    try { return ok(res, { payout: await retryPayoutAfterProviderCheck(payout, me.id) }); }
    catch (e) { return fail(res, 409, safeProviderError(e)); }
  }

  /* ---- admin: withdrawals ---- */
  if ((m = /^\/api\/admin\/withdrawals\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const w = await dbFindOne(TABLES.withdrawals, `id=eq.${m[1]}`);
    if (!w) return fail(res, 404, 'Withdrawal not found.');
    const action = (await readBody(req)).action;
    if (action === 'mark_paid' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'paid', processedAt: new Date().toISOString(), processedBy: me.id });
      await notify(w.profileId, 'withdrawal', 'Withdrawal paid', `Your withdrawal of ${nairaForServer(w.amount)} has been marked as paid by CRI.`, { withdrawalId: w.id, dedupeKey: `withdrawal-paid:${w.id}` });
    } else if (action === 'deny' && w.status === 'pending') {
      await dbUpdate(TABLES.withdrawals, `id=eq.${w.id}`, { status: 'denied', processedAt: new Date().toISOString(), processedBy: me.id });
      await ledgerAdd(w.profileId, 'withdrawal_denied', w.amount, 'Withdrawal denied');
      await notify(w.profileId, 'withdrawal', 'Withdrawal needs attention', `Your withdrawal of ${nairaForServer(w.amount)} was denied and returned to your CRI wallet.`, { withdrawalId: w.id, dedupeKey: `withdrawal-denied:${w.id}` });
    } else {
      return fail(res, 400, 'Action not allowed.');
    }
    return ok(res, { withdrawal: await dbFindOne(TABLES.withdrawals, `id=eq.${w.id}`) });
  }

  /* ---- admin: suspend/restore ---- */
  if ((m = /^\/api\/admin\/users\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const u = await dbFindOne(TABLES.profiles, `id=eq.${m[1]}`);
    if (!u) return fail(res, 404, 'User not found.');
    const action = (await readBody(req)).action;
    if (action === 'suspend') await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: true });
    else if (action === 'restore') await dbUpdate(TABLES.profiles, `id=eq.${u.id}`, { suspended: false });
    else return fail(res, 400, 'Unknown action.');
    return ok(res, { ok: true });
  }

  /* ---- admin: nationwide directory ---- */
  if (pathname === '/api/admin/institutions' && method === 'POST') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 180);
    const state = String(b.state || '').trim().slice(0, 60);
    const type = String(b.type || 'university').trim().slice(0, 40);
    const campuses = Array.isArray(b.campuses) ? b.campuses.map(x => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 30) : [];
    if (name.length < 3 || state.length < 2) return fail(res, 400, 'Institution name and state are required.');
    const rows = await dbInsert(TABLES.institutions, { name, state, type, campuses, active: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    directoryCache = null;
    return ok(res, { institution: rows[0] });
  }
  if ((m = /^\/api\/admin\/institutions\/([\w-]+)$/.exec(pathname)) && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req); const patch = { updatedAt: new Date().toISOString() };
    if (typeof b.name === 'string') patch.name = b.name.trim().slice(0, 180);
    if (typeof b.state === 'string') patch.state = b.state.trim().slice(0, 60);
    if (typeof b.type === 'string') patch.type = b.type.trim().slice(0, 40);
    if (Array.isArray(b.campuses)) patch.campuses = b.campuses.map(x => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 30);
    if (b.active != null) patch.active = !!b.active;
    const rows = await dbUpdate(TABLES.institutions, `id=eq.${m[1]}`, patch);
    directoryCache = null;
    return ok(res, { institution: rows[0] || await optionalFindOne(TABLES.institutions, `id=eq.${m[1]}`) });
  }

  /* ---- admin: settings ---- */
  if (pathname === '/api/admin/settings' && method === 'PATCH') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const b = await readBody(req);
    const requestedRate = b.sellerCommissionRate ?? b.commissionRate;
    if (requestedRate != null && Number(requestedRate) !== DEFAULT_PRICING.sellerRate) {
      return fail(res, 400, 'Seller commission is fixed at 2.5%. Buyer policy is first 3 purchases free, then 1%.');
    }
    const sellerRate = DEFAULT_PRICING.sellerRate;
    await dbUpsert(TABLES.settings, { key: 'pricing', value: { buyerRate: DEFAULT_PRICING.buyerRate, sellerRate, buyerFreePurchases: DEFAULT_PRICING.buyerFreePurchases, currency: 'NGN' }, updatedAt: new Date().toISOString() });
    await dbUpsert(TABLES.settings, { key: 'commission_rate', value: { rate: sellerRate }, updatedAt: new Date().toISOString() });
    pricingCache = null;
    return ok(res, { commissionRate: sellerRate, buyerCommissionRate: 0, buyerRateAfterFree: DEFAULT_PRICING.buyerRate, buyerFreePurchases: DEFAULT_PRICING.buyerFreePurchases, sellerCommissionRate: sellerRate });
  }

  /* ---- admin: data ---- */
  if (pathname === '/api/admin/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const [users, items, requests, ambassadors, rewardRedemptions, refundRows] = await Promise.all([
      dbFind(TABLES.profiles, `order=created_at.desc`), dbFind(TABLES.items, `order=created_at.desc`),
      optionalFind(TABLES.needRequests, `order=created_at.desc`), optionalFind(TABLES.ambassadors, `order=created_at.desc`),
      optionalFind(TABLES.rewardRedemptions, `order=created_at.desc`), dbFind(TABLES.bookings, `status=in.(overdue,refund_requested)&order=created_at.desc`)
    ]);
    const refundRequests = await Promise.all(refundRows.map(async b => {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      const buyer = await dbFindOne(TABLES.profiles, `id=eq.${b.buyerId}`);
      return { ...b, itemTitle: item?.title || 'Removed item', buyerName: buyer?.name || 'Deleted account', buyerEmail: buyer?.email || 'unknown', deliveryDetails: b.deliveryDetails || null };
    }));
    return ok(res, {
      stats: {
        users: users.length, items: items.length,
        available: items.filter(i => i.status === 'available').length,
        booked: items.filter(i => i.status === 'booked').length,
        sold: items.filter(i => i.status === 'sold').length,
        freeCorner: items.filter(i => i.listingType === 'free').length,
        openNeeds: requests.filter(r => r.status === 'open').length,
        ambassadors: ambassadors.filter(a => a.status === 'active').length,
        pendingRedemptions: rewardRedemptions.filter(r => r.status === 'pending').length,
        commissionEarned: (await companyWallet()).ledger?.reduce((sum, x) => sum + (Number(x.amount) || 0), 0) || 0
      },
      users: users.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, suspended: u.suspended, state: u.state || '', institution: u.institution || '', createdAt: u.createdAt })),
      items: await Promise.all(items.map(itemOut)), refundRequests, requests, ambassadors, rewardRedemptions,
      payoutMonitor: await adminPayoutMonitor()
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
      return fail(res, 400, 'Invalid location.');
    }
    await dbUpdate(TABLES.profiles, `id=eq.${me.id}`, { location: { lat, lon, accuracy: Math.round(accuracy), at: new Date().toISOString() }, updatedAt: new Date().toISOString() });
    await logVicx(me.id, me.email, 'location_shared', req, `Location shared`);
    return ok(res, { ok: true });
  }

  if (pathname === '/api/vicx/data' && method === 'GET') {
    if (!me || me.role !== 'admin') return fail(res, 403, 'Admins only.');
    const [events, users, cases, blacklist, withdrawals, bookings] = await Promise.all([
      dbFind(TABLES.vicxEvents, `order=at.desc&limit=120`),
      dbFind(TABLES.profiles, `order=created_at.desc`),
      dbFind(TABLES.fraudCases, `order=created_at.desc`),
      dbFind(TABLES.blacklist, `order=created_at.desc`),
      dbFind(TABLES.withdrawals, `order=requested_at.desc`),
      dbFind(TABLES.bookings, `status=in.(paid,delivered)`)
    ]);
    const userMap = Object.fromEntries(users.map(u => [u.id, u]));
    const enrichedEvents = events.map(e => ({ ...e, userName: userMap[e.profileId]?.name || e.email || 'Deleted account' }));
    const safeCases = await Promise.all(cases.map(async c => {
      const storedEvidence = await optionalFindOne(TABLES.fraudCaseEvidence, `caseId=eq.${c.id}`);
      const accused = c.accusedId ? userMap[c.accusedId] : null;
      const evidence = storedEvidence || {
        accusedName: accused?.name || 'Deleted account',
        accusedEmail: accused?.email || 'unknown', accusedPhone: accused?.phone || '',
        accusedSuspended: !accused || !!accused.suspended, ips: [], devices: [], deviceIds: [], linkedAccounts: [],
        ipLocations: {}, gpsLocation: accused?.location || null, lastSellerMessageAt: null, messagesFromSeller: 0, messagesFromBuyer: 0
      };
      return { ...c, reporterName: userMap[c.reporterId]?.name || 'Deleted account', evidence };
    }));
    const financeLedger = (await companyWallet()).ledger || [];
    const financeWithdrawals = withdrawals.map(w => ({ ...w, userName: w.profileName, email: w.profileEmail }));
    const commissionEarned = financeLedger.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
    const escrowHeld = bookings.reduce((sum, b) => sum + (Number(b.total) || 0), 0);
    const vicxUsers = users.map(u => {
      const ue = events.filter(e => e.profileId === u.id);
      return {
        ...u,
        linked: [], failed: ue.filter(e => e.event === 'signin_failed').length,
        devices: [...new Set(ue.map(e => e.device).filter(Boolean))],
        deviceIds: [...new Set(ue.map(e => e.deviceId).filter(Boolean))],
        eventsCount: ue.length,
        tnc: u.tncVersion ? { version: u.tncVersion, at: u.tncAgreedAt } : null,
        signupIp: ue.find(e => e.event === 'signup')?.ip || null,
        lastIp: ue.find(e => e.event === 'signin')?.ip || null,
        lastAt: ue[0]?.at || null
      };
    });
    return ok(res, {
      events: enrichedEvents, users: vicxUsers,
      cases: safeCases, blacklist,
      stats: { tracked: users.length, events: events.length, openCases: safeCases.filter(c => ['open', 'reviewing'].includes(c.status)).length, blacklisted: blacklist.length },
      finance: { commissionBalance: commissionEarned, escrowHeld, withdrawals: financeWithdrawals, companyLedger: financeLedger }
    });
  }

  /* ---- wallet ---- */
  if (pathname === '/api/wallet' && method === 'GET') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const w = await walletOf(me.id);
    const [ledger, withdrawals, heldRows] = await Promise.all([
      dbFind(TABLES.walletLedger, `profileId=eq.${me.id}&order=created_at.desc&limit=30`),
      dbFind(TABLES.withdrawals, `profileId=eq.${me.id}&order=requested_at.desc&limit=30`),
      dbFind(TABLES.bookings, `sellerId=eq.${me.id}&status=in.(paid,delivered,overdue,refund_requested)`)
    ]);
    const escrowHeldBookings = await Promise.all(heldRows.map(async b => {
      const item = await dbFindOne(TABLES.items, `id=eq.${b.itemId}`);
      const sellerCommission = Number(b.sellerCommission ?? sellerCommissionFor(b.price, Number(b.commissionRate ?? DEFAULT_PRICING.sellerRate)));
      return {
        id: b.id,
        title: item ? item.title : 'Removed item',
        price: Number(b.price || 0),
        sellerReceives: Number(b.price || 0) - sellerCommission,
        status: b.status,
        paidAt: b.paidAt,
        deliveryDetails: b.deliveryDetails || null
      };
    }));
    const escrowIncoming = escrowHeldBookings.reduce((sum, b) => sum + b.sellerReceives, 0);
    let payoutAccount = null; let payouts = [];
    if (await payoutSchemaAvailable()) {
      payoutAccount = payoutAccountOut(await dbFindOne(TABLES.payoutAccounts, `profileId=eq.${me.id}&provider=eq.paystack`));
      payouts = await dbFind(TABLES.payouts, `sellerId=eq.${me.id}&order=updated_at.desc&limit=30`);
    }
    return ok(res, { balance: w.walletBalance, ledger, withdrawals, escrowIncoming, escrowHeldBookings, payoutAccount, payouts, payoutMigrationApplied: await payoutSchemaAvailable(), transfersEnabled: PAYSTACK_TRANSFERS_ENABLED });
  }

  if (pathname === '/api/wallet/withdraw' && method === 'POST') {
    if (!me) return fail(res, 401, 'Please sign in.');
    const b = await readBody(req);
    const amount = money(b.amount);
    if (amount < 500) return fail(res, 400, 'Minimum withdrawal ₦500.');
    const w = await walletOf(me.id);
    if (amount > w.walletBalance) return fail(res, 400, 'Insufficient balance.');
    await ledgerAdd(me.id, 'withdrawal_requested', -amount, 'Withdrawal requested');
    const inserted = await dbInsert(TABLES.withdrawals, { profileId: me.id, profileName: me.name, profileEmail: me.email, amount, status: 'pending', requestedAt: new Date().toISOString() });
    await notify(me.id, 'withdrawal', 'Withdrawal request received', `Your withdrawal request for ${nairaForServer(amount)} is waiting for CRI review.`, { withdrawalId: inserted[0]?.id, dedupeKey: `withdrawal-requested:${inserted[0]?.id}` });
    await logVicx(me.id, me.email, 'withdrawal_requested', req, `Withdraw ₦${amount}`);
    return ok(res, { withdrawal: inserted[0], balance: w.walletBalance - amount });
  }

  return fail(res, 404, 'Unknown API route.');
}

/* ---------------- static files ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

const staticFileCache = new Map();
const MAX_STATIC_CACHE_ENTRIES = 64;
const MAX_STATIC_CACHE_BYTES = 8 * 1024 * 1024;
const COMPRESSIBLE_EXTENSIONS = new Set(['.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.txt', '.xml']);
function cacheStaticEntry(filePath, entry) {
  if (entry.size > MAX_STATIC_CACHE_BYTES) return;
  if (staticFileCache.size >= MAX_STATIC_CACHE_ENTRIES && !staticFileCache.has(filePath)) {
    staticFileCache.delete(staticFileCache.keys().next().value);
  }
  staticFileCache.set(filePath, entry);
}
function serveFile(req, res, filePath, search = '') {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  fsp.stat(filePath).then(stat => {
    const cached = staticFileCache.get(filePath);
    const mtime = stat.mtimeMs;
    const load = cached && cached.mtime === mtime && cached.size === stat.size
      ? Promise.resolve(cached)
      : fsp.readFile(filePath).then(data => {
        const entry = { data, mtime, size: stat.size, etag: `\"${stat.size.toString(16)}-${Math.floor(mtime).toString(16)}\"` };
        cacheStaticEntry(filePath, entry);
        return entry;
      });
    return load.then(entry => {
      const immutable = /[?&]v=/.test(search);
      const cache = ext === '.html' ? 'no-cache' : immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
      if (req.headers['if-none-match'] === entry.etag) {
        res.writeHead(304, { ETag: entry.etag, 'Cache-Control': cache });
        return res.end();
      }
      const headers = { 'Content-Type': type, 'Cache-Control': cache, ETag: entry.etag };
      let output = entry.data;
      const accepts = String(req.headers['accept-encoding'] || '');
      if (COMPRESSIBLE_EXTENSIONS.has(ext) && entry.data.length > 1024 && accepts.includes('br')) {
        return zlib.brotliCompress(entry.data, (error, compressed) => {
          if (!error) { output = compressed; headers['Content-Encoding'] = 'br'; headers.Vary = 'Accept-Encoding'; }
          headers['Content-Length'] = output.length;
          res.writeHead(200, headers); res.end(output);
        });
      }
      if (COMPRESSIBLE_EXTENSIONS.has(ext) && entry.data.length > 1024 && accepts.includes('gzip')) {
        return zlib.gzip(entry.data, (error, compressed) => {
          if (!error) { output = compressed; headers['Content-Encoding'] = 'gzip'; headers.Vary = 'Accept-Encoding'; }
          headers['Content-Length'] = output.length;
          res.writeHead(200, headers); res.end(output);
        });
      }
      headers['Content-Length'] = output.length;
      res.writeHead(200, headers); res.end(output);
    });
  }).catch(() => { res.writeHead(404); res.end('Not found'); });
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
    if (pathname === '/') return serveFile(req, res, path.join(__dirname, 'public', 'index.html'), url.search);
    const fp = path.join(__dirname, 'public', pathname.replace(/^(\.\.[\/\\])+/, ''));
    if (!fp.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); res.end('Forbidden'); return; }
    return serveFile(req, res, fp, url.search);
  } catch (e) {
    console.error('Server error:', e);
    if (e.message === 'too-large') return fail(res, 413, 'Upload too large.');
    const status = Number(e.statusCode);
    if (status >= 400 && status < 500) return fail(res, status, e.message || 'Request could not be completed.');
    fail(res, 500, 'Something went wrong on the server.');
  }
});
server.keepAliveTimeout = 65 * 1000;
server.headersTimeout = 70 * 1000;
server.requestTimeout = 120 * 1000;
server.maxConnections = Number(process.env.MAX_CONNECTIONS || 1000);

async function startServer() {
  try { await ensureConfiguredAdmin(); }
  catch (e) { console.error('Admin seed skipped:', e.message); }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CRI Campus Thrift Hub running at http://localhost:${PORT}`);
  });
}
startServer();

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
