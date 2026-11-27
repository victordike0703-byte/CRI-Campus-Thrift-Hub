/* ============================================================
   CRI CAMPUS THRIFT HUB — Supabase client (zero-dependency)
   Talks to Supabase REST API via native Node fetch.
   Uses service_role key on the server so RLS doesn't block admin operations.
   ============================================================ */
'use strict';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  throw new Error('Missing Supabase env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY');
}

/* ---------------- low-level REST client ---------------- */
async function sbRequest(method, path, body = {}, useServiceRole = true) {
  const key = useServiceRole ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_ANON_KEY;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: 'return=representation'
  };

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body && Object.keys(body).length ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Supabase ${method} /${path} → ${res.status}: ${text.slice(0, 500)}`);
  }
  if (!text || text.trim() === '') return [];
  try { return JSON.parse(text); } catch (e) { return text; }
}

/* ---------------- convenience wrappers ---------------- */
const sb = {
  select: (path, query = '') => sbRequest('GET', path + (query ? `?${query}` : ''), {}, true),
  insert: (path, body) => sbRequest('POST', path, body, true),
  update: (path, filter, body) => sbRequest('PATCH', path + (filter ? `?${filter}` : ''), body, true),
  upsert: (path, body) => sbRequest('POST', path, body, true),
  delete: (path, filter) => sbRequest('DELETE', path + (filter ? `?${filter}` : ''), {}, true),
  rpc: (func, body) => sbRequest('POST', `rpc/${func}`, body, true)
};

/* ---------------- table name constants ---------------- */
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

module.exports = { sb, TABLES, sbRequest };
