/* ============================================================
   CRI CAMPUS THRIFT HUB — frontend app (SPA)
   Views: Home, Market, Item detail, Sell, My listings,
          Messages, Orders, Account, Admin, Privacy
   ============================================================ */
'use strict';

/* ---------------- helpers ---------------- */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const naira = n => '₦' + Number(n || 0).toLocaleString('en-NG');
const initials = name => String(name || '?').split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase();

function timeAgo(ts) {
  const stamp = typeof ts === 'number' ? ts : new Date(ts).getTime();
  const d = Date.now() - stamp;
  if (d < 60e3) return 'just now';
  if (d < 3600e3) return Math.floor(d / 60e3) + 'm ago';
  if (d < 86400e3) return Math.floor(d / 3600e3) + 'h ago';
  if (d < 7 * 86400e3) return Math.floor(d / 86400e3) + 'd ago';
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function clockTime(ts) {
  return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function fmtRemaining(ms) {
  if (ms <= 0) return 'expired';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h >= 1 ? h + 'h ' + m + 'm' : m + 'm';
}
function remainingUntil(ts) { const n = typeof ts === 'number' ? ts : new Date(ts).getTime(); return Math.max(0, n - Date.now()); }

/* Official CRI "SOLD" seal — an ink-stamp placed across the item photo */
let sealN = 0;
function sealHtml() {
  const n = ++sealN;
  return `<span class="sold-seal" role="img" aria-label="Official CRI sold seal"><svg viewBox="0 0 200 200" aria-hidden="true">
    <circle cx="100" cy="100" r="93" fill="rgba(168,68,54,.07)" stroke="currentColor" stroke-width="5"/>
    <circle cx="100" cy="100" r="79" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <path id="sealTop${n}" d="M 34 100 A 66 66 0 0 1 166 100" fill="none"/>
    <path id="sealBot${n}" d="M 34 100 A 66 66 0 0 0 166 100" fill="none"/>
    <text class="seal-ring-text"><textPath href="#sealTop${n}" startOffset="50%" text-anchor="middle">CRI CAMPUS THRIFT HUB</textPath></text>
    <text class="seal-ring-text small"><textPath href="#sealBot${n}" startOffset="50%" text-anchor="middle">★ CLASSIC RESOURCE INNOVATION ★</textPath></text>
    <text x="100" y="116" text-anchor="middle" class="seal-word">SOLD</text>
  </svg></span>`;
}

/* VICX device fingerprint — a stable ID stored in this browser so a member's
   device can be recognised across sessions and IP changes. */
function vicxDevice() {
  try {
    let d = localStorage.getItem('vicx-device');
    if (!d) {
      d = 'dev_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      localStorage.setItem('vicx-device', d);
    }
    return d;
  } catch (e) { return 'dev_unknown'; }
}
function clientSessionToken() {
  try { return sessionStorage.getItem('cri-session') || ''; } catch (e) { return ''; }
}
function setClientSessionToken(token) {
  try { if (token) sessionStorage.setItem('cri-session', token); else sessionStorage.removeItem('cri-session'); } catch (e) {}
}

async function api(path, opts = {}) {
  let res;
  try {
    const sessionToken = clientSessionToken();
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers: {
        'X-VICX-Device': vicxDevice(),
        ...(sessionToken ? { 'X-CRI-Session': sessionToken } : {}),
        ...(opts.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'include'
    });
  } catch (cause) {
    const err = new Error('Connection failed. Open the Arena Live Preview for CRI Campus Thrift Hub, not a downloaded file or localhost, then try again.');
    err.cause = cause;
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) {
    if (res.status === 401) setClientSessionToken('');
    const err = new Error(data.error || 'Something went wrong. Check your connection and try again.');
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(msg, isError) {
  const root = $('#toastRoot');
  root.innerHTML = '';
  const t = document.createElement('div');
  t.className = 'toast' + (isError ? ' error' : '');
  t.textContent = msg;
  root.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 3200);
  setTimeout(() => t.remove(), 3600);
}

/* ---------------- state ---------------- */
let me = null;
let isAdmin = false;
let settings = { commissionRate: 2.5, buyerCommissionRate: 0, buyerRateAfterFree: 1, buyerFreePurchases: 3, buyerPurchasesMade: null, buyerPurchasesRemaining: 3, sellerCommissionRate: 2.5, categories: [], conditions: [], paystackEnabled: false, paymentFees: { buyerPaysProcessorFee: true, collectionRate: 1.5, collectionFlat: 100, collectionFlatWaiverBelow: 2500, collectionCap: 2000 }, listingTypes: ['sale', 'free'] };
let directory = { country: 'Nigeria', states: [], institutions: [] };
let deferredInstallPrompt = null;
let marketFilters = { search: '', category: 'All', condition: 'All', listingType: 'All', state: 'All', institution: 'All', campus: 'All', sort: 'newest' };
let chatPoll = null;
let itemTimer = null;
let notificationPoll = null;
let lastNotificationUnread = null;
let lastBrowserNotificationAt = 0;
const DEFAULT_CLIENT_NOTIFICATION_PREFERENCES = {
  messages: true, transactions: true, offers: true, newItems: true,
  freeCorner: true, needs: true, rewards: true, appUpdates: true, browser: false,
  quietStart: '22:00', quietEnd: '07:00'
};
function clientNotificationPreferences() {
  let local = {};
  try { local = JSON.parse(localStorage.getItem('cri-notification-preferences') || '{}'); } catch (e) {}
  return { ...DEFAULT_CLIENT_NOTIFICATION_PREFERENCES, ...(me?.notificationPreferences || {}), ...local };
}
function quietNotificationHours(prefs) {
  const toMinutes = value => { const [h, m] = String(value || '').split(':').map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0; };
  const now = new Date(); const current = now.getHours() * 60 + now.getMinutes();
  const start = toMinutes(prefs.quietStart); const end = toMinutes(prefs.quietEnd);
  return start < end ? current >= start && current < end : current >= start || current < end;
}

let phonePushConfigCache = null;
function phonePushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function pushKeyBytes(value) {
  const base64 = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function phonePushConfig() {
  if (phonePushConfigCache) return phonePushConfigCache;
  phonePushConfigCache = await api('/api/push/config');
  return phonePushConfigCache;
}
async function localPhonePushSubscription() {
  if (!phonePushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch (e) { return null; }
}
function pushSubscriptionBody(subscription) {
  const json = subscription && typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription;
  return {
    endpoint: json && json.endpoint,
    expirationTime: json && json.expirationTime != null ? json.expirationTime : null,
    keys: { p256dh: json && json.keys && json.keys.p256dh, auth: json && json.keys && json.keys.auth }
  };
}
async function enablePhonePush() {
  if (!phonePushSupported()) throw new Error('Phone notifications are not supported by this browser. On iPhone, install CRI to the Home Screen first and open the installed app.');
  const config = await phonePushConfig();
  if (!config.enabled || !config.publicKey) throw new Error('Phone notifications are not configured yet. Please try again after the CRI administrator finishes the notification setup.');
  if (Notification.permission !== 'granted') {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Phone notification permission was not granted. Allow notifications for CRI in your browser or phone settings.');
  }
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKeyBytes(config.publicKey) });
  await api('/api/push/subscribe', { method: 'POST', body: pushSubscriptionBody(subscription) });
  return subscription;
}
async function disablePhonePush() {
  const subscription = await localPhonePushSubscription();
  if (!subscription) return;
  const body = pushSubscriptionBody(subscription);
  await api('/api/push/unsubscribe', { method: 'POST', body }).catch(() => {});
  await subscription.unsubscribe().catch(() => {});
}
function phonePushStateLabel(enabled, state, supported) {
  if (!supported) return 'Not supported on this browser';
  if (!state.enabled) return 'Phone alerts not configured';
  if (!state.migrationApplied) return 'Database setup required';
  return state.subscribed ? 'Reconnect this phone' : 'Enable phone notifications';
}

function sellerRate() {
  return Number(settings.sellerCommissionRate ?? settings.commissionRate ?? 2.5);
}
function buyerAfterRate() {
  return Number(settings.buyerRateAfterFree ?? 1);
}
function buyerFreeCount() {
  return Math.max(0, Number(settings.buyerFreePurchases ?? 3));
}
function buyerPolicyCopy() {
  const free = buyerFreeCount();
  const after = buyerAfterRate();
  const remaining = settings.buyerPurchasesRemaining == null ? null : Number(settings.buyerPurchasesRemaining);
  if (me && Number.isFinite(remaining)) {
    return remaining > 0
      ? `${remaining} buyer-fee-free purchase${remaining === 1 ? '' : 's'} remaining; then ${after}% buyer commission.`
      : `${after}% buyer commission applies to your next purchase.`;
  }
  return `First ${free} purchases have 0% buyer commission; subsequent purchases carry ${after}%.`;
}
function supportHtml() {
  return `<div class="support-card" aria-label="Support and complaints">
    <strong>Support &amp; complaints</strong>
    <p>WhatsApp and calls: <a href="tel:07040755204">07040755204</a> · <a href="https://wa.me/2347040755204" target="_blank" rel="noopener">Open WhatsApp</a><br>
    Email: <a href="mailto:classicresourceinnovationltd@gmail.com">classicresourceinnovationltd@gmail.com</a></p>
  </div>`;
}
function itemBuyerFeeLabel(it) {
  if (it.listingType === 'free' || it.isFree) return 'No commission';
  if (it.buyerPolicyKnown) {
    const rate = Number(it.buyerCommissionRate ?? 0);
    const remaining = Number(it.buyerPurchasesRemaining ?? 0);
    return rate === 0 ? `Buyer fee ₦0 · ${remaining} free left` : `Buyer fee ${rate}%`;
  }
  return `First ${buyerFreeCount()} buyer purchases free`;
}

/* ---------------- theme ---------------- */
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('cri-theme', t); } catch (e) {}
}
applyTheme((() => { try { return localStorage.getItem('cri-theme') || 'light'; } catch (e) { return 'light'; } })());

/* ---------------- router ---------------- */
const routes = {
  '': { view: viewHome, public: true },
  'market': { view: viewMarket, public: true },
  'item': { view: viewItem },
  'sell': { view: viewSell },
  'my-listings': { view: viewMyListings },
  'messages': { view: viewMessages },
  'bookings': { view: viewBookings },
  'wallet': { view: viewWallet },
  'free': { view: viewFreeCorner, public: true },
  'need': { view: viewNeedIt, public: true },
  'rewards': { view: viewRewards },
  'ambassador': { view: viewAmbassador },
  'account': { view: viewAccount },
  'admin': { view: viewAdmin, admin: true },
  'vicx': { view: viewVicx, admin: true },
  'case': { view: viewCaseReport, admin: true },
  'terms': { view: viewTerms, public: true },
  'privacy': { view: viewPrivacy, public: true }
};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || '', arg: parts[1] || '', query: new URLSearchParams(qs || '') };
}

async function route() {
  if (chatPoll) { clearInterval(chatPoll); chatPoll = null; }
  if (itemTimer) { clearInterval(itemTimer); itemTimer = null; }
  const r = parseHash();
  const def = routes[r.name] || routes[''];
  window.scrollTo(0, 0);
  if (!def.public && !me) {
    renderLocked(def);
    openAuth('signin');
    return;
  }
  if (def.admin && !isAdmin) {
    $('#screen').innerHTML = emptyState('🔒', 'Admins only', 'This area is reserved for marketplace administrators.');
    return;
  }
  try { await def.view(r); }
  catch (e) {
    console.error(e);
    if (e.status === 401) {
      // session expired / signed out elsewhere — show sign-in instead of an error screen
      me = null; isAdmin = false;
      toast('Your session ended — please sign in again.');
      renderLocked();
      openAuth('signin');
    } else {
      $('#screen').innerHTML = emptyState('⚠️', 'Something went wrong', e.message);
    }
  }
  renderNav();
}

function nav(name, arg, query) {
  let h = '#/' + name + (arg ? '/' + arg : '');
  if (query) h += '?' + query;
  location.hash = h;
  if (location.hash === h) route();
}

/* ---------------- shared renderers ---------------- */
function emptyState(icon, title, body, ctaLabel, ctaNav) {
  return `<div class="empty-state">
    <div class="empty-icon">${icon}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(body)}</p>
    ${ctaLabel ? `<button class="button button-primary" data-nav="${ctaNav || 'market'}">${esc(ctaLabel)}</button>` : ''}
  </div>`;
}

function avatarHtml(user, cls) {
  if (user && user.avatar) return `<span class="${cls || 'agent-avatar'}"><img src="${esc(user.avatar)}" alt=""></span>`;
  return `<span class="${cls || 'agent-avatar'}">${esc(initials(user && user.name))}</span>`;
}

function itemCardHtml(it) {
  const photo = it.photos && it.photos.length
    ? `<img src="${esc(it.photos[0])}" alt="${esc(it.title)}" loading="lazy">`
    : `<span class="no-photo">📦</span>`;
  const sold = it.status === 'sold';
  const booked = it.status === 'booked';
  const free = it.listingType === 'free' || it.isFree;
  const specialLabel = it.listingType === 'deal' ? '🔥 CAMPUS DEAL' : it.listingType === 'clearance' ? '📦 HOSTEL CLEARANCE' : '';
  const badge = sold
    ? `<span class="availability-badge sold">SOLD</span>`
    : booked
      ? `<span class="availability-badge booked">🔒 Booked${it.bookedExpiresAt ? ' · ' + esc(fmtRemaining(remainingUntil(it.bookedExpiresAt))) : ''}</span>`
      : free
        ? `<span class="availability-badge" style="background:#e8f6ed;color:#217348">🎁 FREE CORNER</span>`
        : specialLabel
          ? `<span class="availability-badge" style="background:#fff5dc;color:#8a5b11">${specialLabel}</span>`
          : `<span class="availability-badge">${esc(it.condition)}</span>`;
  return `<button class="item-card" data-item="${esc(it.id)}" aria-label="${esc(it.title)}">
    <span class="item-photo">
      ${photo}${sold ? sealHtml() : ''}${badge}
    </span>
    <span class="item-card-body">
      <h3>${esc(it.title)}</h3>
      <span class="price-row">
        <span class="price-tag">${free ? 'FREE' : naira(it.price)}</span>
        ${it.originalPrice && Number(it.originalPrice) > Number(it.price) ? `<span class="item-old-price">${naira(it.originalPrice)}</span>` : ''}
        <span class="commission-note">${itemBuyerFeeLabel(it)}</span>
      </span>
      <span class="item-meta">
        <span class="meta-chip">${esc(it.category)}</span>
        <span class="meta-chip">${esc(it.condition)}</span>
        ${it.state ? `<span class="meta-chip">📍 ${esc(it.state)}</span>` : ''}
      </span>
      <span class="item-card-foot">
        ${avatarHtml(it.seller, 'mini-avatar')}
        <span>${esc(it.seller ? it.seller.name : 'Student')} · ${timeAgo(it.createdAt)}</span>
      </span>
    </span>
  </button>`;
}

function renderLocked() {
  $('#screen').innerHTML = `
  <div class="page-shell"><div class="locked-wrap">
    <div class="locked-card">
      <div class="locked-icon">🔐</div>
      <h2>Sign in to continue</h2>
      <p>Create a free account to browse items, chat with sellers and list your own fairly-used essentials.</p>
      <button class="button button-primary button-wide" id="lockedJoin">Join the market</button>
      <button class="button button-quiet button-wide" id="lockedSignin">I already have an account</button>
    </div>
  </div></div>`;
  $('#lockedJoin').onclick = () => openAuth('signup');
  $('#lockedSignin').onclick = () => openAuth('signin');
}

/* ---------------- header / nav ---------------- */
function renderNav() {
  const navEl = $('#mainNav');
  const actEl = $('#navActions');
  if (me) {
    navEl.innerHTML = `
      <button class="nav-link" data-nav="market">Market</button>
      <button class="nav-link" data-nav="free">Free Corner</button>
      <button class="nav-link" data-nav="need">I Need It</button>
      <button class="nav-link" data-nav="messages">Messages <span class="nav-dot" id="unreadDot" style="display:none">0</span></button>
      <button class="nav-link" data-nav="bookings">Bookings</button>
      <button class="nav-link" data-nav="wallet">Wallet</button>
      <button class="nav-link" data-nav="my-listings">My listings</button>
      ${isAdmin ? '<button class="nav-link" data-nav="admin">Admin</button><button class="nav-link" data-nav="vicx">🛡️ VICX</button>' : ''}`;
    actEl.innerHTML = `
      <button class="theme-toggle" id="themeToggle" title="Toggle light / dark theme" aria-label="Toggle theme">${document.documentElement.getAttribute('data-theme') === 'dark' ? '☀️' : '🌙'}</button>
      <button class="theme-toggle notification-button" id="notificationBtn" title="Notifications" aria-label="Notifications">🔔<span id="notificationDot" class="nav-dot" style="display:none">0</span></button>
      <button class="button button-quiet install-app" id="installAppBtn" style="${deferredInstallPrompt ? '' : 'display:none'}">Install</button>
      <button class="button button-accent invite-nav" id="inviteNavBtn">Invite someone to join</button>
      <button class="button button-primary" data-nav="sell">＋ Sell an item</button>
      <button class="avatar-chip" data-nav="account" aria-label="My account" title="${esc(me.name)}">${me.avatar ? `<img src="${esc(me.avatar)}" alt="">` : esc(initials(me.name))}</button>`;
    refreshUnread();
  } else {
    navEl.innerHTML = `
      <button class="nav-link" data-nav="home">Home</button>
      <button class="nav-link" data-nav="market">Market</button>
      <button class="nav-link" data-nav="privacy">Privacy</button>`;
    actEl.innerHTML = `
      <button class="theme-toggle" id="themeToggle" title="Toggle light / dark theme" aria-label="Toggle theme">${document.documentElement.getAttribute('data-theme') === 'dark' ? '☀️' : '🌙'}</button>
      <button class="button button-quiet install-app" id="installAppBtn" style="${deferredInstallPrompt ? '' : 'display:none'}">Install</button>
      <button class="button button-quiet" id="navSignin">Sign in</button>
      <button class="button button-primary" id="navJoin">Join</button>`;
    $('#navSignin').onclick = () => openAuth('signin');
    $('#navJoin').onclick = () => openAuth('signup');
  }
  const bn = $('#bottomNav');
  if (me) {
    const cur = parseHash().name || 'home';
    bn.innerHTML = `
      <button data-nav="home" class="${cur === 'home' ? 'active' : ''}"><span class="bn-icon">🏠</span>Home</button>
      <button data-nav="market" class="${cur === 'market' || cur === 'item' ? 'active' : ''}"><span class="bn-icon">🛍️</span>Market</button>
      <button data-nav="sell" class="sell-cta"><span class="bn-icon">＋</span>Sell</button>
      <button data-nav="bookings" class="${cur === 'bookings' ? 'active' : ''}"><span class="bn-icon">🗓️</span>Bookings</button>
      <button data-nav="account" class="${cur === 'account' ? 'active' : ''}"><span class="bn-icon">👤</span>Profile</button>`;
  } else {
    bn.innerHTML = `
      <button data-nav="home" class="active"><span class="bn-icon">🏠</span>Home</button>
      <button data-nav="market"><span class="bn-icon">🛍️</span>Market</button>
      <button id="bnSignin"><span class="bn-icon">🔐</span>Sign in</button>`;
    $('#bnSignin').onclick = () => openAuth('signin');
  }
  const tt = $('#themeToggle');
  if (tt) tt.onclick = () => {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    renderNav();
  };
  const install = $('#installAppBtn');
  if (install) install.onclick = installApp;
  const inviteNav = $('#inviteNavBtn');
  if (inviteNav) inviteNav.onclick = shareInvite;
  const notificationBtn = $('#notificationBtn');
  if (notificationBtn) notificationBtn.onclick = showNotifications;
  if (me) {
    refreshNotifications();
    startNotificationPolling();
  } else {
    stopNotificationPolling();
  }
}

function stopNotificationPolling() {
  if (notificationPoll) { clearInterval(notificationPoll); notificationPoll = null; }
  lastNotificationUnread = null;
}
function startNotificationPolling() {
  if (!me || notificationPoll) return;
  notificationPoll = setInterval(() => { if (!document.hidden && me) refreshNotifications(); }, 45000);
}
function maybeAnnounceBrowserNotification(unread) {
  const prefs = clientNotificationPreferences();
  if (!prefs.browser || quietNotificationHours(prefs) || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (Date.now() - lastBrowserNotificationAt < 5 * 60 * 1000) return;
  lastBrowserNotificationAt = Date.now();
  try {
    new Notification('CRI Campus Thrift Hub', {
      body: `${unread} unread update${unread === 1 ? '' : 's'} waiting for you.`,
      tag: 'cri-unread-summary'
    });
  } catch (e) {}
}
async function refreshNotifications() {
  try {
    const d = await api('/api/notifications');
    const unread = Number(d.unread || 0);
    const dot = $('#notificationDot');
    if (dot) { dot.style.display = unread ? '' : 'none'; dot.textContent = unread > 9 ? '9+' : unread; }
    if (d.preferences && me) me.notificationPreferences = d.preferences;
    if (lastNotificationUnread !== null && unread > lastNotificationUnread) maybeAnnounceBrowserNotification(unread);
    lastNotificationUnread = unread;
  } catch (e) {}
}
function notificationDestination(notification) {
  const data = notification && notification.data ? notification.data : {};
  if (data.itemId || data.item?.id) return ['item', data.itemId || data.item.id];
  if (data.bookingId) return ['bookings', null];
  if (data.requestId || data.responseId) return ['need', null];
  if (data.messageId || data.fromId) return ['messages', null];
  if (data.offerId) return ['bookings', null];
  return null;
}
async function showNotifications() {
  try {
    const d = await api('/api/notifications');
    const root = $('#modalRoot');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal notification-modal" role="dialog" aria-modal="true" aria-labelledby="notificationTitle"><button class="modal-close" id="ntClose" aria-label="Close">×</button><span class="eyebrow"><i></i>Notifications</span><h2 id="notificationTitle">Updates for you</h2><p class="modal-intro">Important activity stays here. Nearby new listings are grouped so the market does not interrupt you.</p><div class="notification-list">${(d.notifications || []).map((n, i) => `<button type="button" class="notification-row ${n.read ? '' : 'unread'}" data-notification-index="${i}"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><small>${timeAgo(n.createdAt)}${notificationDestination(n) ? ' · Open' : ''}</small></button>`).join('') || '<p style="color:var(--muted)">No notifications yet.</p>'}</div><button class="button button-quiet button-wide" id="ntRead">Mark all as read</button></div></div>`;
    document.body.classList.add('modal-open');
    const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
    $('#ntClose').onclick = close;
    root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
    const notifications = d.notifications || [];
    $$('[data-notification-index]', root).forEach(row => row.onclick = async () => {
      const n = notifications[Number(row.dataset.notificationIndex)];
      if (n && !n.read) await api('/api/notifications/read', { method: 'PATCH', body: { id: n.id } }).catch(() => {});
      const destination = notificationDestination(n);
      close(); refreshNotifications();
      if (destination) nav(destination[0], destination[1]);
    });
    $('#ntRead').onclick = async () => { await api('/api/notifications/read', { method: 'PATCH', body: {} }).catch(() => {}); close(); lastNotificationUnread = 0; refreshNotifications(); };
  } catch (e) { toast(e.message, true); }
}

async function installApp() {
  if (!deferredInstallPrompt) {
    showInstallHelp();
    return;
  }
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice.catch(() => null);
  if (choice && choice.outcome === 'accepted') toast('CRI Campus Thrift Hub installed on this device.');
  deferredInstallPrompt = null;
  renderNav();
}
function showInstallHelp() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="installClose" aria-label="Close">×</button><span class="eyebrow"><i></i>Install CRI Campus Thrift Hub</span><h2>Keep the market on your phone</h2><p class="modal-intro">This is an installable website, not a separate App Store or Play Store publication. It uses the same account and data as the website.</p><div class="notice-card"><strong>${ios ? 'iPhone / iPad' : 'Android / Chrome'}</strong><p>${ios ? 'Tap Share in Safari, then choose Add to Home Screen and confirm.' : 'Open your browser menu, choose Install app or Add to Home screen, then confirm.'}</p></div><button class="button button-primary button-wide" id="installCloseBtn">Got it</button></div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#installClose').onclick = close; $('#installCloseBtn').onclick = close;
}

async function refreshUnread() {
  try {
    const d = await api('/api/messages/threads');
    const n = d.threads.reduce((s, t) => s + t.unread, 0);
    const dot = $('#unreadDot');
    if (dot) { dot.style.display = n ? '' : 'none'; dot.textContent = n; }
  } catch (e) {}
}

/* ---------------- precise location sharing (optional, for fraud protection) ---- */
function askLocation(fromAccount) {
  if (!me || !navigator.geolocation) return;
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" style="width:min(430px,100%)">
      <button class="modal-close" id="alClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>One more thing</span>
      <h2>Share your location? 📍</h2>
      <p class="modal-intro">Your payments on CRI Campus Thrift Hub are held in escrow. Sharing your rough location helps us protect you — if a fraudster ever takes someone's money, location data helps the authorities recover it.</p>
      <div class="notice-card"><strong>🔒 Your privacy</strong><p>Only market administrators can see it, only for fraud investigations, as explained in the Terms &amp; Conditions. You can decline — the market works perfectly without it.</p></div>
      <div style="display:flex;gap:9px;margin-top:6px">
        <button class="button button-primary" id="alYes" style="flex:1">📍 Share my location</button>
        <button class="button button-quiet" id="alNo" style="flex:1">Not now</button>
      </div>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#alClose').onclick = close;
  $('#alNo').onclick = close;
  $('#alYes').onclick = () => {
    $('#alYes').disabled = true; $('#alYes').textContent = 'Asking browser…';
    navigator.geolocation.getCurrentPosition(async pos => {
      try {
        await api('/api/vicx/location', { method: 'POST', body: { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy } });
        me.location = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy), at: Date.now() };
        close();
        toast('Location saved. Thank you for helping keep the market safe. 🛡️');
        if (fromAccount) route();
      } catch (e) { close(); toast(e.message, true); }
    }, () => {
      close();
      toast('No location shared — no problem, you can enable it later from your Account page.');
    }, { timeout: 12000, maximumAge: 300000 });
  };
}

/* ---------------- auth modal ---------------- */
function openAuth(mode) {
  const root = $('#modalRoot');
  const isSignup = mode === 'signup';
  root.innerHTML = `
  <div class="modal-backdrop" id="authBackdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="authClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>CRI Campus Thrift Hub</span>
      <h2>${isSignup ? 'Join the market' : 'Welcome back'}</h2>
      <p class="modal-intro">${isSignup ? 'Create a free account to buy and sell fairly-used items with other students.' : 'Sign in to buy, sell and manage your listings.'}</p>
      <div class="auth-error hidden" id="authError"></div>
      <div class="auth-social" id="authSocial">
        <div class="auth-divider"><span>or continue with</span></div>
        <div class="auth-social-buttons">
          <button type="button" class="button button-quiet auth-provider" data-oauth-provider="google">G&nbsp;&nbsp; Continue with Google</button>
          <button type="button" class="button button-quiet auth-provider" data-oauth-provider="apple">&nbsp;&nbsp; Continue with Apple</button>
        </div>
        <small class="auth-provider-note" id="authProviderNote">Loading social sign-in options…</small>
      </div>
      <form id="authForm" novalidate>
        ${isSignup ? `
        <div class="form-field">
          <label for="aName">Full name</label>
          <input id="aName" name="name" type="text" placeholder="e.g. Chiamaka Eze" autocomplete="name" maxlength="60" required>
        </div>
        <div class="form-grid signup-location-grid">
          <div class="form-field"><label for="aState">State</label><select id="aState"><option value="">Choose state</option>${stateOpts('', false)}</select></div>
          <div class="form-field"><label for="aInstitution">Institution</label><select id="aInstitution"><option value="">Choose institution</option>${institutionOpts('', false)}</select></div>
          <div class="form-field full-field" id="aInstitutionOtherWrap" style="display:none"><label for="aInstitutionOther">Institution name</label><input id="aInstitutionOther" maxlength="160" placeholder="Enter recognised tertiary institution"></div>
          <div class="form-field"><label for="aCampus">Campus</label><select id="aCampus"><option value="">Choose campus</option></select></div>
          <div class="form-field"><label for="aReferral">Referral code (optional)</label><input id="aReferral" maxlength="40" placeholder="e.g. AMB-COOU-123"></div>
        </div>` : ''}
        <div class="form-field">
          <label for="aEmail">Email address</label>
          <input id="aEmail" name="email" type="email" placeholder="you@school.edu.ng" autocomplete="email" required>
        </div>
        <div class="form-field">
          <label for="aPass">Password</label>
          <div class="password-wrapper">
            <input id="aPass" name="password" type="password" placeholder="${isSignup ? 'At least 8 characters' : 'Your password'}" autocomplete="${isSignup ? 'new-password' : 'current-password'}" required>
            <button type="button" class="password-toggle" id="aPassToggle" aria-label="Show password">👁️</button>
          </div>
        </div>
        ${isSignup ? `
        <div class="terms-box" tabindex="0" aria-label="Terms and conditions summary">
          <h4>Terms &amp; Conditions — CRI Campus Thrift Hub (v3.0)</h4>
          <b>1. Accounts.</b> Use accurate details, protect your password and keep one account per person.<br>
          <b>2. Trading.</b> List only lawful items you own or may sell, and describe them honestly.<br>
          <b>3. Fees.</b> Sellers currently pay a transparent <b>2.5%</b> marketplace commission. The first three qualifying purchases may have a 0% CRI buyer service fee; any Paystack processing fee is displayed separately before checkout.<br>
          <b>4. Payment protection.</b> Paystack handles collection. CRI records an escrow-style hold; the seller cannot treat payment as complete until the buyer confirms receipt and the provider confirms the payout.<br>
          <b>5. Privacy and safety.</b> We use account, transaction and proportionate security signals to operate the service, prevent fraud and resolve disputes. Optional location sharing can be declined. See the full Privacy Policy.<br>
          <b>6. Enforcement.</b> Fraud, scams, harassment and prohibited goods can lead to account restriction, investigation and lawful evidence preservation.<br>
          <b>7. Safe handover.</b> Meet in public campus places, inspect items and keep important agreements inside CRI messages.<br>
          <em>Full terms and the Privacy Policy are available in the footer.</em>
        </div>
        <div class="tnc-check">
          <input type="checkbox" id="aTnc">
          <label for="aTnc">✅ I have read and agree to these Terms &amp; Conditions and the Privacy Policy, including the escrow-style payment workflow and proportionate security processing for account protection, fraud prevention and dispute resolution.</label>
        </div>` : ''}
        <button class="button button-primary button-wide" type="submit" id="authSubmit">${isSignup ? 'Create my account' : 'Sign in'}</button>
      </form>
      <p class="auth-switch">${isSignup ? 'Already have an account?' : 'New to CRI Campus Thrift Hub?'}
        <button class="text-button" id="authSwitch">${isSignup ? 'Sign in' : 'Create one'}</button></p>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#authClose').onclick = close;
  $('#authBackdrop').onclick = e => { if (e.target.id === 'authBackdrop') close(); };
  $('#authSwitch').onclick = () => openAuth(isSignup ? 'signin' : 'signup');
  const providerNote = $('#authProviderNote');
  $$('[data-oauth-provider]', root).forEach(button => button.onclick = () => {
    const provider = button.dataset.oauthProvider;
    if (isSignup && !$('#aTnc').checked) {
      const errBox = $('#authError');
      errBox.textContent = 'Please agree to the Terms & Conditions before creating an account with a social provider.';
      errBox.classList.remove('hidden');
      return;
    }
    button.disabled = true; button.textContent = 'Opening secure sign-in…';
    const returnTo = location.pathname + location.hash;
    window.location.href = `/api/auth/oauth/${provider}?mode=${isSignup ? 'signup' : 'signin'}&tnc=${isSignup ? '1' : '0'}&returnTo=${encodeURIComponent(returnTo)}`;
  });
  api('/api/auth/providers').then(providers => {
    $$('[data-oauth-provider]', root).forEach(button => {
      const enabled = !!providers[button.dataset.oauthProvider];
      button.disabled = !enabled;
      if (!enabled) button.title = 'This provider must be enabled in Supabase first.';
    });
    if (providerNote) providerNote.textContent = (providers.google || providers.apple)
      ? 'Social sign-in is protected by Supabase. Email sign-in remains available.'
      : 'Google and Apple sign-in will appear here after an administrator enables them in Supabase.';
  }).catch(() => { if (providerNote) providerNote.textContent = 'Email sign-in is available. Social providers are not configured yet.'; });
  // Password show/hide toggle
  $('#aPassToggle').onclick = () => {
    const input = $('#aPass');
    const btn = $('#aPassToggle');
    if (input.type === 'password') {
      input.type = 'text';
      btn.textContent = '🙈';
      btn.setAttribute('aria-label', 'Hide password');
    } else {
      input.type = 'password';
      btn.textContent = '👁️';
      btn.setAttribute('aria-label', 'Show password');
    }
  };
  $('#authForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#authSubmit');
    const errBox = $('#authError');
    errBox.classList.add('hidden');
    if (isSignup && !$('#aTnc').checked) {
      errBox.textContent = 'You must agree to the Terms & Conditions (including VICX fraud tracking) to create an account. If you do not agree, you cannot join the market.';
      errBox.classList.remove('hidden');
      return;
    }
    btn.disabled = true; btn.textContent = 'Please wait…';
    try {
      const body = isSignup
        ? { name: $('#aName').value, email: $('#aEmail').value, password: $('#aPass').value, tnc: true, state: $('#aState').value, institution: selectedInstitution('a'), campus: $('#aCampus').value, referralCode: $('#aReferral').value.trim() }
        : { email: $('#aEmail').value, password: $('#aPass').value };
      const d = await api('/api/auth/' + (isSignup ? 'signup' : 'signin'), { method: 'POST', body });
      if (d.sessionToken) setClientSessionToken(d.sessionToken);
      me = d.user; isAdmin = d.user.role === 'admin';
      close();
      toast(isSignup ? 'Welcome to CRI Campus Thrift Hub, ' + me.name.split(' ')[0] + '! 🎉' : 'Signed in. Happy shopping!');
      if (isSignup) setTimeout(askLocation, 600);
      route();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      btn.disabled = false; btn.textContent = isSignup ? 'Create my account' : 'Sign in';
    }
  };
  if (isSignup) {
    const stateEl = $('#aState'); const instEl = $('#aInstitution'); const campusEl = $('#aCampus');
    stateEl.onchange = () => { instEl.innerHTML = '<option value="">Choose institution</option>' + institutionOpts('', false, stateEl.value); campusEl.innerHTML = '<option value="">Choose campus</option>'; const other = $('#aInstitutionOtherWrap'); if (other) other.style.display = 'none'; };
    instEl.onchange = () => { campusEl.innerHTML = '<option value="">Choose campus</option>' + campusOpts('', instEl.value, false); const other = $('#aInstitutionOtherWrap'); if (other) other.style.display = instEl.value === '__other__' ? '' : 'none'; };
  }
  setTimeout(() => $(isSignup ? '#aName' : '#aEmail').focus(), 60);
}

/* ---------------- nationwide directory helpers ---------------- */
function stateOpts(selected = 'All', includeAll = true) {
  const vals = (includeAll ? ['All'] : []).concat(directory.states || []);
  return vals.map(x => `<option value="${esc(x)}" ${x === selected ? 'selected' : ''}>${esc(x)}</option>`).join('');
}
function institutionOpts(selected = 'All', includeAll = true, state = '') {
  let rows = directory.institutions || [];
  if (state && state !== 'All') rows = rows.filter(x => x.state === state);
  const vals = (includeAll ? [{ name: 'All' }] : []).concat(rows);
  const known = vals.some(x => x.name === selected);
  const html = vals.map(x => `<option value="${esc(x.name)}" ${x.name === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  if (includeAll) return html;
  const otherSelected = selected && selected !== 'All' && !known ? ' selected' : '';
  return html + `<option value="__other__"${otherSelected}>Other recognised tertiary institution</option>`;
}
function campusOpts(selected = 'All', institution = '', includeAll = true) {
  const inst = (directory.institutions || []).find(x => x.name === institution);
  const campuses = inst && Array.isArray(inst.campuses) ? inst.campuses : [];
  const vals = (includeAll ? ['All'] : []).concat(campuses);
  return vals.map(x => `<option value="${esc(x)}" ${x === selected ? 'selected' : ''}>${esc(x)}</option>`).join('');
}
function locationFields(prefix, values = {}, includeState = true) {
  const state = values.state || me?.state || '';
  const institution = values.institution || me?.institution || '';
  const knownInstitution = (directory.institutions || []).some(x => x.name === institution);
  const otherValue = institution && !knownInstitution ? institution : '';
  return `<div class="form-grid location-fields">
    ${includeState ? `<div class="form-field"><label for="${prefix}State">State</label><select id="${prefix}State"><option value="">Choose state</option>${stateOpts(state, false)}</select></div>` : ''}
    <div class="form-field"><label for="${prefix}Institution">Institution</label><select id="${prefix}Institution"><option value="">Choose institution</option>${institutionOpts(institution, false, state)}</select></div>
    <div class="form-field full-field" id="${prefix}InstitutionOtherWrap" style="display:${otherValue ? '' : 'none'}"><label for="${prefix}InstitutionOther">Institution name</label><input id="${prefix}InstitutionOther" maxlength="160" value="${esc(otherValue)}" placeholder="Enter recognised tertiary institution"></div>
    <div class="form-field"><label for="${prefix}Campus">Campus</label><select id="${prefix}Campus"><option value="">Choose campus</option>${campusOpts(values.campus || me?.campus || '', knownInstitution ? institution : '', false)}</select></div>
    <div class="form-field full-field"><label for="${prefix}Location">Preferred public location</label><input id="${prefix}Location" maxlength="200" value="${esc(values.preferredLocation || me?.preferredLocation || '')}" placeholder="e.g. COOU ICT gate, faculty car park, school gate"><small>Use a public campus landmark. Never enter a house, flat, hostel room or precise residential address.</small></div>
  </div>`;
}
function bindLocationFields(prefix) {
  const st = $('#' + prefix + 'State');
  const inst = $('#' + prefix + 'Institution');
  const campus = $('#' + prefix + 'Campus');
  if (st) st.onchange = () => { if (inst) inst.innerHTML = '<option value="">Choose institution</option>' + institutionOpts('', false, st.value); if (campus) campus.innerHTML = '<option value="">Choose campus</option>'; const other = $('#' + prefix + 'InstitutionOtherWrap'); if (other) other.style.display = 'none'; };
  if (inst) inst.onchange = () => { if (campus) campus.innerHTML = '<option value="">Choose campus</option>' + campusOpts('', inst.value, false); const other = $('#' + prefix + 'InstitutionOtherWrap'); if (other) other.style.display = inst.value === '__other__' ? '' : 'none'; };
}
function selectedInstitution(prefix) {
  const select = $('#' + prefix + 'Institution');
  if (!select) return '';
  if (select.value === '__other__') return String($('#' + prefix + 'InstitutionOther')?.value || '').trim().slice(0, 160);
  return select.value;
}
function shareUrl(text, url = location.href) {
  if (navigator.share) navigator.share({ title: 'CRI Campus Thrift Hub', text, url }).catch(() => {});
  else { navigator.clipboard?.writeText(url).then(() => toast('Link copied — share it on WhatsApp, Telegram or Facebook.')).catch(() => toast(url)); }
}

/* ---------------- social sharing: invites + branded listing posters ---------------- */
function referralLink(code) {
  return location.origin + '/#/?ref=' + encodeURIComponent(code || '');
}

async function copyText(text, successMessage) {
  try {
    if (navigator.clipboard && window.isSecureContext !== false) {
      await navigator.clipboard.writeText(text);
    } else {
      const input = document.createElement('textarea');
      input.value = text;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed'; input.style.opacity = '0';
      document.body.appendChild(input); input.select();
      document.execCommand('copy'); input.remove();
    }
    toast(successMessage || 'Copied to clipboard.');
    return true;
  } catch (e) {
    toast(text, true);
    return false;
  }
}

async function referralShareData() {
  if (!me) return null;
  let code = me.referralCode || '';
  if (!code) {
    try {
      const d = await api('/api/rewards');
      code = d.referralCode || '';
      if (code) me.referralCode = code;
    } catch (e) {}
  }
  const url = referralLink(code);
  return {
    code,
    url,
    text: 'Join me on CRI Campus Thrift Hub — a nationwide Nigerian student marketplace for fairly-used essentials, Free Corner giveaways and safer campus transactions. Create your free account here: ' + url
  };
}

function openInvitePanel(data) {
  if (!data) return openAuth('signup');
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal invite-modal" role="dialog" aria-modal="true" aria-labelledby="inviteTitle">
    <button class="modal-close" id="inviteClose" aria-label="Close">×</button>
    <span class="eyebrow"><i></i>Campus growth</span>
    <h2 id="inviteTitle">Invite someone to join</h2>
    <p class="modal-intro">Share your referral link with a classmate, friend or campus community. Your existing Campus Rewards referral tracking stays active.</p>
    <div class="invite-link-box"><small>Your referral link</small><b>${esc(data.code || 'Referral link')}</b><code>${esc(data.url)}</code></div>
    <div class="invite-actions">
      <button class="button button-primary" id="inviteNative">📤 Native share</button>
      <button class="button button-quiet" id="inviteWhatsApp">WhatsApp</button>
      <button class="button button-quiet" id="inviteTelegram">Telegram</button>
      <button class="button button-quiet" id="inviteFacebook">Facebook</button>
      <button class="button button-quiet" id="inviteCopy">Copy invite link</button>
    </div>
  </div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#inviteClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $('#inviteNative').onclick = async () => {
    if (!navigator.share) return copyText(data.url, 'Invite link copied — share it with your classmates.');
    try { await navigator.share({ title: 'Join CRI Campus Thrift Hub', text: data.text, url: data.url }); }
    catch (e) { if (e.name !== 'AbortError') toast('Invite link: ' + data.url); }
  };
  $('#inviteWhatsApp').onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent(data.text), '_blank', 'noopener');
  $('#inviteTelegram').onclick = () => window.open('https://t.me/share/url?url=' + encodeURIComponent(data.url) + '&text=' + encodeURIComponent(data.text), '_blank', 'noopener');
  $('#inviteFacebook').onclick = () => window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(data.url), '_blank', 'noopener');
  $('#inviteCopy').onclick = () => copyText(data.url, 'Invite link copied — share it with your classmates.');
}

async function shareInvite() {
  if (!me) return openAuth('signup');
  const data = await referralShareData();
  if (!data) return;
  if (navigator.share) {
    try { await navigator.share({ title: 'Join CRI Campus Thrift Hub', text: data.text, url: data.url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  openInvitePanel(data);
}

function listingLink(item) {
  return location.origin + '/#/item/' + encodeURIComponent(item.id);
}
function listingShareText(item) {
  const free = item.listingType === 'free' || item.isFree || Number(item.price) === 0;
  return `Check out “${item.title}” on CRI Campus Thrift Hub — ${free ? 'FREE' : naira(item.price)}. Safer campus trading with protected payment handling where applicable and VICX support for investigating fraud or misconduct: ${listingLink(item)}`;
}
async function copyListingLink(item) {
  return copyText(listingLink(item), 'Listing link copied.');
}
async function shareListing(item) {
  const url = listingLink(item);
  try {
    if (navigator.share) { await navigator.share({ title: item.title, text: listingShareText(item), url }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  await copyListingLink(item);
}

let posterState = null;
function posterFileName(item, format) {
  const stem = String(item.title || 'cri-listing').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'cri-listing';
  return `cri-${stem}-${format}-poster.png`;
}
function posterRoundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function posterLines(ctx, text, maxWidth, maxLines) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  words.forEach(word => {
    const next = line ? line + ' ' + word : word;
    if (!line || ctx.measureText(next).width <= maxWidth) line = next;
    else { lines.push(line); line = word; }
  });
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 3 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = last + '…';
  }
  return lines;
}
function posterLocation(item) {
  return [item.campus, item.institution, item.state].filter(Boolean).join(' · ') || 'Nationwide campus marketplace';
}
function posterPrice(item) {
  return item.listingType === 'free' || item.isFree || Number(item.price) === 0 ? 'FREE' : naira(item.price);
}
function posterSafetyLines(item) {
  const free = item.listingType === 'free' || item.isFree || Number(item.price) === 0;
  return [
    free ? '🎁 Free Corner: agree a safe public-campus collection' : '🔒 Payment may be protected in escrow until receipt confirmation',
    '📍 Meet in public and keep conversations on-platform',
    '🛡️ VICX records relevant signals to help investigate fraud or misconduct'
  ];
}
function loadPosterImage(src) {
  return new Promise((resolve, reject) => {
    if (!src) return reject(new Error('No cover image'));
    const img = new Image();
    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => img.naturalWidth ? resolve(img) : reject(new Error('Empty cover image'));
    img.onerror = () => reject(new Error('Cover image unavailable'));
    img.src = src;
  });
}
function drawPosterImage(ctx, img, x, y, w, h, radius) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  posterRoundRect(ctx, x, y, w, h, radius);
  ctx.save(); ctx.clip();
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}
async function renderPoster(item, format, canvas) {
  const story = format === 'story';
  const width = 1080;
  const height = story ? 1920 : 1080;
  const imageY = 128;
  const imageH = story ? 800 : 410;
  const left = 64;
  const right = width - 64;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#102f28'); bg.addColorStop(.6, '#183b31'); bg.addColorStop(1, '#2f6652');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#d9edc8'; ctx.font = '900 30px Arial, sans-serif'; ctx.fillText('CRI', left, 48);
  ctx.fillStyle = 'rgba(235,246,222,.84)'; ctx.font = '700 18px Arial, sans-serif'; ctx.fillText('CAMPUS THRIFT HUB  ·  NIGERIA', 132, 47);
  ctx.fillStyle = '#f2c96c'; ctx.font = '800 17px Arial, sans-serif'; ctx.fillText('AVAILABLE ON THE MARKET', left, 94);
  try {
    const img = await loadPosterImage(item.photos && item.photos[0]);
    drawPosterImage(ctx, img, 44, imageY, width - 88, imageH, 28);
    const shade = ctx.createLinearGradient(0, imageY + imageH - 190, 0, imageY + imageH);
    shade.addColorStop(0, 'rgba(8,23,18,0)'); shade.addColorStop(1, 'rgba(8,23,18,.75)');
    ctx.fillStyle = shade; ctx.fillRect(44, imageY + imageH - 205, width - 88, 205);
  } catch (e) {
    posterRoundRect(ctx, 44, imageY, width - 88, imageH, 28); ctx.fillStyle = '#315f4c'; ctx.fill();
    ctx.fillStyle = 'rgba(235,246,222,.82)'; ctx.font = '800 32px Arial, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('FAIRLY USED · READY FOR CAMPUS', width / 2, imageY + imageH / 2); ctx.textAlign = 'left';
  }
  let y = imageY + imageH + (story ? 46 : 42);
  ctx.fillStyle = '#f7f8ef'; ctx.font = '900 ' + (story ? 58 : 52) + 'px Arial, sans-serif';
  posterLines(ctx, item.title, width - 128, story ? 3 : 2).forEach(line => { ctx.fillText(line, left, y); y += story ? 66 : 59; });
  y += 8;
  ctx.fillStyle = '#f2c96c'; ctx.font = '900 ' + (story ? 54 : 48) + 'px Arial, sans-serif'; ctx.fillText(posterPrice(item), left, y); y += story ? 66 : 58;
  ctx.fillStyle = 'rgba(235,246,222,.84)'; ctx.font = '700 20px Arial, sans-serif';
  posterLines(ctx, [item.condition, posterLocation(item)].filter(Boolean).join('  ·  '), width - 128, 2).forEach(line => { ctx.fillText(line, left, y); y += 28; });
  y += 13;
  const panelY = y;
  const panelH = story ? 254 : 172;
  posterRoundRect(ctx, left, panelY, right - left, panelH, 22); ctx.fillStyle = 'rgba(232,244,222,.13)'; ctx.fill();
  ctx.fillStyle = '#f7f8ef'; ctx.font = '800 23px Arial, sans-serif'; ctx.fillText('SAFER CAMPUS TRADING', left + 25, panelY + 37);
  ctx.fillStyle = 'rgba(235,246,222,.9)'; ctx.font = '600 19px Arial, sans-serif';
  posterSafetyLines(item).forEach((line, i) => ctx.fillText(line, left + 25, panelY + 75 + i * 39));
  const ctaY = story ? height - 145 : height - 104;
  ctx.fillStyle = '#d9edc8'; ctx.font = '900 23px Arial, sans-serif'; ctx.fillText('VIEW THIS ITEM ON CRI CAMPUS THRIFT HUB', left, ctaY);
  ctx.fillStyle = 'rgba(235,246,222,.78)'; ctx.font = '600 18px Arial, sans-serif';
  ctx.fillText(listingLink(item).replace(/^https?:\/\//, '').slice(0, 78), left, ctaY + 32);
  ctx.fillStyle = '#f2c96c'; ctx.font = '800 17px Arial, sans-serif'; ctx.fillText('BUY SMART  ·  SELL FAST  ·  REUSE WELL', left, height - 28);
  return canvas;
}
function posterBlob(canvas) {
  if (canvas.toBlob) return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Poster export failed.')), 'image/png'));
  return fetch(canvas.toDataURL('image/png')).then(r => r.blob());
}
async function openPosterStudio(item) {
  if (!item || !item.id) return;
  const root = $('#modalRoot');
  posterState = { item, format: 'square' };
  root.innerHTML = `<div class="modal-backdrop"><div class="modal poster-modal" role="dialog" aria-modal="true" aria-labelledby="posterTitle">
    <button class="modal-close" id="posterClose" aria-label="Close">×</button>
    <span class="eyebrow"><i></i>CRI social poster</span>
    <h2 id="posterTitle">Share your listing beautifully</h2>
    <p class="modal-intro">Your item photo becomes a branded social post that markets CRI Campus Thrift Hub. It never includes your phone number, email, exact address or precise GPS location.</p>
    <div class="poster-format-row"><button class="button button-primary button-small" data-poster-format="square">Square post</button><button class="button button-quiet button-small" data-poster-format="story">Story format</button></div>
    <div class="poster-canvas-wrap"><canvas id="posterCanvas" aria-label="Generated CRI social poster preview"></canvas></div>
    <div class="poster-actions"><button class="button button-primary" id="posterDownload">⬇ Download poster</button><button class="button button-quiet" id="posterShare">📤 Share poster</button><button class="button button-quiet" id="posterWhatsapp">Share on WhatsApp</button><button class="button button-quiet" id="posterCopy">Copy listing link</button></div>
    <small class="poster-note">Safety copy is intentionally accurate: escrow/payment handling applies where enabled; VICX supports investigation of relevant fraud or misconduct signals but does not guarantee recovery.</small>
  </div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { posterState = null; root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#posterClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  const canvas = $('#posterCanvas');
  const draw = async () => { canvas.classList.add('poster-loading'); try { await renderPoster(item, posterState.format, canvas); } finally { canvas.classList.remove('poster-loading'); } };
  $$('[data-poster-format]').forEach(button => button.onclick = async () => { posterState.format = button.dataset.posterFormat; $$('[data-poster-format]').forEach(x => x.className = 'button button-quiet button-small'); button.className = 'button button-primary button-small'; await draw(); });
  const downloadPoster = async () => {
    const blob = await posterBlob(canvas);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = posterFileName(item, posterState.format);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Poster downloaded — share it with your contacts.');
  };
  const posterShareFallback = async () => {
    const copied = await copyText(listingLink(item), 'Native sharing is unavailable here; listing link copied. Download the poster to attach it.');
    if (!copied) toast('Native sharing is unavailable here. Use Download poster, then share the PNG from your device.', true);
  };
  $('#posterDownload').onclick = async () => { try { await downloadPoster(); } catch (e) { toast(e.message, true); } };
  $('#posterShare').onclick = async () => {
    try {
      // Arena's Live Preview is a sandboxed iframe. Browsers expose navigator.share
      // there but reject the actual call with NotAllowedError/Permission denied.
      // Use the useful link-and-download fallback instead of surfacing that error.
      if (window.top !== window.self) return posterShareFallback();
      const blob = await posterBlob(canvas);
      const file = typeof File === 'function' ? new File([blob], posterFileName(item, posterState.format), { type: 'image/png' }) : null;
      if (file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ title: item.title, text: listingShareText(item), url: listingLink(item), files: [file] }); return; }
      if (navigator.share) { await navigator.share({ title: item.title, text: listingShareText(item), url: listingLink(item) }); toast('Listing link shared. Download the poster to attach the image where needed.'); return; }
      await posterShareFallback();
    } catch (e) {
      if (e.name === 'AbortError') return;
      await posterShareFallback();
    }
  };
  $('#posterWhatsapp').onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent(listingShareText(item) + ' ' + listingLink(item)), '_blank', 'noopener');
  $('#posterCopy').onclick = () => copyListingLink(item);
  await draw();
}

/* ---------------- view: home ---------------- */
async function viewHome() {
  const [stats, feat] = await Promise.all([
    api('/api/stats'),
    api('/api/items?featured=6').catch(() => ({ items: [] }))
  ]);
  const catOpts = ['All', ...settings.categories].map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const categoryChips = settings.categories.map(c => `<button class="chip-button" data-home-cat="${esc(c)}">${esc(c)}</button>`).join('');
  const locationProof = stats.states || stats.institutions ? `<span class="hero-proof">${stats.states || 0} state${stats.states === 1 ? '' : 's'} represented · ${stats.institutions || 0} institution${stats.institutions === 1 ? '' : 's'} represented</span>` : '';
  $('#screen').innerHTML = `
  <div class="page-shell">
    <section class="home-hero">
      <div class="home-hero-shade"></div>
      <div class="home-hero-inner">
        <div class="home-hero-copy">
          <span class="eyebrow home-hero-eyebrow"><i></i>CRI · Classic Resource Innovation Ltd · Nigeria</span>
          <h1>Buy smart, sell fast —<br>everything <span>fairly used.</span></h1>
          <p>The nationwide Nigerian student marketplace for textbooks, gadgets, furniture and everyday essentials. COOU and Anambra are priority launch communities, while every state and recognised tertiary institution can participate.</p>
          <form class="home-hero-search" id="heroSearch">
            <div class="form-field"><label for="hsCat">Category</label><select id="hsCat">${catOpts}</select></div>
            <div class="form-field"><label for="hsQ">What are you looking for?</label><input id="hsQ" type="text" placeholder="e.g. engineering textbook, fan, sneakers"></div>
            <button class="button button-primary home-search-button" type="submit">Browse the market</button>
          </form>
          <div class="hero-proof-row"><span class="hero-proof">First 3 purchases · 0% CRI buyer fee</span><span class="hero-proof">${sellerRate()}% seller commission</span><span class="hero-proof">Checkout fees shown clearly</span>${locationProof}</div>
        </div>
        <div class="hero-art" aria-label="Nationwide marketplace highlights">
          <div class="hero-art-map"></div>
          <div class="campus-market-visual" aria-label="CRI Campus Market Loop visual">
            <div class="hub-orbit hub-orbit-one"></div><div class="hub-orbit hub-orbit-two"></div><div class="hub-orbit hub-orbit-three"></div>
            <span class="hub-route hub-route-a"></span><span class="hub-route hub-route-b"></span><span class="hub-route hub-route-c"></span><span class="hub-route hub-route-d"></span>
            <div class="hub-core"><span class="hub-core-mark">CRI</span><strong>MARKET<br>LOOP</strong><small>buy · sell · share</small></div>
            <div class="hub-node hub-node-study"><span>▤</span><b>Study kit</b><small>texts + notes</small></div>
            <div class="hub-node hub-node-tech"><span>◈</span><b>Tech desk</b><small>gadgets + tools</small></div>
            <div class="hub-node hub-node-home"><span>⌂</span><b>Hostel home</b><small>furniture + more</small></div>
            <div class="hub-node hub-node-free"><span>✦</span><b>Free Corner</b><small>share locally</small></div>
            <div class="hub-caption"><i></i>One trusted loop for student life</div>
          </div>
          <div class="hero-art-label">NATIONWIDE · CAMPUS-LED</div>
          <div class="hero-tag t1"><b>🇳🇬 Nationwide</b><small>Built for Nigerian campuses</small></div>
          <div class="hero-tag t2"><b>🎁 Free Corner</b><small>Give usable items a second life</small></div>
          <div class="hero-tag t3"><b>🔒 Escrow</b><small>Seller payout after receipt</small></div>
          <div class="hero-tag t4"><b>📍 COOU + Anambra</b><small>Priority launch communities</small></div>
        </div>
      </div>
    </section>

    <section class="trust-strip" aria-label="CRI marketplace trust features">
      <div class="trust-item"><span class="trust-icon">✓</span><div><b>Clear checkout</b><small>Fees shown before you pay</small></div></div>
      <div class="trust-item"><span class="trust-icon">🔒</span><div><b>Receipt-confirmed payout</b><small>Seller funds release after confirmation</small></div></div>
      <div class="trust-item"><span class="trust-icon">📍</span><div><b>Campus-first handovers</b><small>Meet safely in public places</small></div></div>
      <div class="trust-item"><span class="trust-icon">🛡️</span><div><b>Privacy-aware support</b><small>Security signals restricted to protection</small></div></div>
    </section>

    <div class="home-stats">
      <div class="stat-card"><span class="stat-icon">🛍️</span><div><h3>${stats.items}</h3><p>available items</p></div></div>
      <div class="stat-card"><span class="stat-icon">🎓</span><div><h3>${stats.students}</h3><p>registered students</p></div></div>
      <div class="stat-card"><span class="stat-icon">✅</span><div><h3>${stats.sold}</h3><p>items re-homed</p></div></div>
    </div>

    <section class="quick-actions" style="margin-top:22px">
      <button class="quick-action" data-nav="market"><span>🛍️</span><b>Browse market</b><small>Find fairly-used essentials</small></button>
      <button class="quick-action" data-nav="free"><span>🎁</span><b>Free Corner</b><small>Giveaways with safe collection</small></button>
      <button class="quick-action" data-nav="need"><span>🔎</span><b>I Need It</b><small>Post a request with your budget</small></button>
      ${me ? '<button class="quick-action" data-nav="rewards"><span>⭐</span><b>Campus Rewards</b><small>Refer friends and earn points</small></button><button class="quick-action" id="homeInvite"><span>🤝</span><b>Invite someone to join</b><small>Share your referral link</small></button>' : '<button class="quick-action" id="homeJoin"><span>🎓</span><b>Join nationwide</b><small>Create a free student account</small></button>'}
    </section>

    <section style="margin-top:38px">
      <div class="section-heading"><div><span class="eyebrow"><i></i>Fresh on the market</span><h2>Latest listings</h2><p>Newest approved items from students. No invented marketplace data.</p></div><button class="button button-quiet" data-nav="market">View all items</button></div>
      <div class="item-grid">${feat.items.map(itemCardHtml).join('') || emptyState('📦', 'Nothing listed yet', 'Be the first to sell something — your listing will appear right here.')}</div>
    </section>

    <section style="margin-top:38px"><div class="section-heading"><div><span class="eyebrow"><i></i>Built for campus life</span><h2>Trade with clarity</h2></div></div>
      <div class="how-grid">
        <div class="how-card"><span class="how-num">1</span><h3>Choose your campus</h3><p>Register with a state, institution, campus and broad preferred meetup area. Precise residential addresses stay private.</p></div>
        <div class="how-card"><span class="how-num">2</span><h3>Ask or list</h3><p>Sell an item, give it away in Free Corner, or post an I Need It request with your budget and safe location.</p></div>
        <div class="how-card"><span class="how-num">3</span><h3>Pay safely — escrow-style hold</h3><p>${buyerPolicyCopy()} Checkout fees are shown before payment; seller payouts release only after receipt confirmation and provider success.</p></div>
      </div>
    </section>

    <section class="install-banner" style="margin-top:28px"><div><span class="eyebrow"><i></i>Installable PWA</span><h2>Keep CRI Thrift Hub one tap away</h2><p>Install this website from your browser. Android and iPhone use the same account, listings, messages and wallet — this is not a separate App Store or Play Store app.</p></div><button class="button button-primary" id="homeInstall">Install / instructions</button></section>

    <section class="cta-band"><div><h2>Got something you no longer use?</h2><p>Listing is free. ${buyerPolicyCopy()} Sellers pay a fixed ${sellerRate()}% commission; checkout provider fees are shown clearly to buyers.</p></div><button class="button button-accent" data-nav="sell" style="position:relative">＋ Sell an item</button></section>

    <section class="home-discovery" style="margin-top:38px">
      <div class="section-heading"><div><span class="eyebrow"><i></i>Explore by category</span><h2>What are you looking for?</h2><p>Browse real listings as they are added by students.</p></div><button class="button button-quiet" data-nav="market">View all</button></div>
      <div class="chip-row">${categoryChips || '<span class="muted">Categories will appear here as the market grows.</span>'}</div>
      <div class="chip-row" style="margin-top:10px"><button class="chip-button" data-home-type="deal">🔥 Campus Deals</button><button class="chip-button" data-home-type="clearance">📦 Hostel Clearance Sales</button><button class="chip-button" data-home-type="free">🎁 Free Corner</button></div>
    </section>
  </div>`;

  $('#heroSearch').onsubmit = e => { e.preventDefault(); marketFilters = { ...marketFilters, search: $('#hsQ').value.trim(), category: $('#hsCat').value }; nav('market'); };
  $$('.chip-button').forEach(b => b.onclick = () => { marketFilters = { ...marketFilters, ...(b.dataset.homeCat ? { category: b.dataset.homeCat } : { listingType: b.dataset.homeType }) }; nav('market'); });
  $('#homeInstall').onclick = installApp;
  const hj = $('#homeJoin'); if (hj) hj.onclick = () => openAuth('signup');
  const hi = $('#homeInvite'); if (hi) hi.onclick = shareInvite;
  bindCards();
}

/* ---------------- campus-market hero + card tilt ---------------- */
// The home hero is intentionally CSS/HTML only: no prism, crystal or Three.js
// scene is loaded, so the visual remains crisp, lightweight and installable.

/* pointer-tracking 3D tilt on cards (fine pointers only, never on touch) */
const tiltAllowed = window.matchMedia
  && matchMedia('(hover:hover) and (pointer:fine)').matches
  && !matchMedia('(prefers-reduced-motion: reduce)').matches;
let tiltEl = null;
function tiltClear() {
  if (!tiltEl) return;
  tiltEl.classList.remove('tilting');
  tiltEl.style.transform = '';
  tiltEl = null;
}
if (tiltAllowed) {
  document.addEventListener('pointerover', e => {
    const el = e.target.closest('.item-card, .stat-card, .wallet-card, .how-card');
    if (!el) return;
    if (tiltEl && tiltEl !== el) tiltClear();
    tiltEl = el;
    el.classList.add('tilting');
  });
  document.addEventListener('pointermove', e => {
    if (!tiltEl) return;
    const r = tiltEl.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    const max = 7;
    tiltEl.style.transform = 'perspective(780px) translateY(-5px) rotateX(' + (-py * max).toFixed(2) + 'deg) rotateY(' + (px * max).toFixed(2) + 'deg) translateZ(8px)';
  });
  document.addEventListener('pointerout', e => {
    if (tiltEl && !tiltEl.contains(e.relatedTarget)) tiltClear();
  });
}

/* ---------------- view: market ---------------- */
async function viewMarket() {
  const f = marketFilters;
  const q = new URLSearchParams({ search: f.search || '', category: f.category || 'All', condition: f.condition || 'All', listingType: f.listingType || 'All', state: f.state || 'All', institution: f.institution || 'All', campus: f.campus || 'All', sort: f.sort || 'newest', includeSold: '1' });
  const d = await api('/api/items?' + q.toString());
  const catOpts = ['All', ...settings.categories].map(c => `<option value="${esc(c)}" ${c === f.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const condOpts = ['All', ...settings.conditions].map(c => `<option value="${esc(c)}" ${c === f.condition ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const typeOpts = [['All', 'All listings'], ['sale', 'For sale'], ['deal', 'Campus Deals'], ['clearance', 'Hostel Clearance Sales'], ['free', 'Free Corner']].map(([v, l]) => `<option value="${v}" ${v === f.listingType ? 'selected' : ''}>${l}</option>`).join('');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro" style="display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap">
      <div><span class="eyebrow"><i></i>The market · nationwide Nigeria</span><h1>Browse campus items</h1><p>${buyerPolicyCopy()} Filter by state, institution or campus without exposing precise residential addresses.</p></div>
      <button class="button button-quiet" data-nav="free">🎁 Free Corner</button>
    </div>
    <div class="market-toolbar market-toolbar-wide">
      <div class="feed-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg><input id="mkQ" type="text" placeholder="Search items, institutions or campuses…" value="${esc(f.search || '')}" aria-label="Search items"></div>
      <select class="pill-select" id="mkType" aria-label="Listing type">${typeOpts}</select>
      <select class="pill-select" id="mkCat" aria-label="Category">${catOpts}</select>
      <select class="pill-select" id="mkCond" aria-label="Condition">${condOpts}</select>
      <select class="pill-select" id="mkState" aria-label="State"><option value="All">All states</option>${stateOpts(f.state || 'All', false)}</select>
      <select class="pill-select" id="mkInst" aria-label="Institution"><option value="All">All institutions</option>${institutionOpts(f.institution || 'All', false, f.state || '')}</select>
      <select class="pill-select" id="mkCampus" aria-label="Campus"><option value="All">All campuses</option>${campusOpts(f.campus || 'All', f.institution || '', false)}</select>
      <select class="pill-select" id="mkSort" aria-label="Sort"><option value="newest" ${f.sort === 'newest' ? 'selected' : ''}>Newest first</option><option value="price-asc" ${f.sort === 'price-asc' ? 'selected' : ''}>Price: low → high</option><option value="price-desc" ${f.sort === 'price-desc' ? 'selected' : ''}>Price: high → low</option></select>
    </div>
    <p class="result-count" id="mkCount">${d.items.length} item${d.items.length === 1 ? '' : 's'} found</p>
    <div class="item-grid" id="mkGrid">${d.items.map(itemCardHtml).join('') || emptyState('🔍', 'No items match', 'Try a different search, category, campus or listing type.')}</div>
  </div>`;
  const rerun = () => { marketFilters = { search: $('#mkQ').value.trim(), category: $('#mkCat').value, condition: $('#mkCond').value, listingType: $('#mkType').value, state: $('#mkState').value, institution: $('#mkInst').value, campus: $('#mkCampus').value, sort: $('#mkSort').value }; viewMarket(); };
  let deb;
  $('#mkQ').oninput = e => { clearTimeout(deb); deb = setTimeout(() => { marketFilters.search = e.target.value.trim(); viewMarket(); }, 380); };
  ['#mkType', '#mkCat', '#mkCond', '#mkState', '#mkInst', '#mkCampus', '#mkSort'].forEach(sel => $(sel).onchange = rerun);
  $('#mkState').onchange = () => { marketFilters.state = $('#mkState').value; marketFilters.institution = 'All'; marketFilters.campus = 'All'; viewMarket(); };
  $('#mkInst').onchange = () => { marketFilters.institution = $('#mkInst').value; marketFilters.campus = 'All'; viewMarket(); };
  bindCards();
}

/* ---------------- view: item detail ---------------- */
async function viewItem(r) {
  const d = await api('/api/items/' + encodeURIComponent(r.arg));
  const it = d.item;
  const own = me && it.sellerId === me.id;
  const bk = it.booking || null;
  const main = it.photos && it.photos.length ? it.photos : [];
  const sold = it.status === 'sold';
  const booked = it.status === 'booked';
  const free = it.listingType === 'free' || it.isFree;
  const freeInterests = free && own ? (await api('/api/free-interests?itemId=' + encodeURIComponent(it.id)).catch(() => ({ interests: [] }))).interests : [];
  const savedItems = !own && me ? (await api('/api/saves').catch(() => ({ saves: [] }))).saves : [];
  const isSaved = savedItems.some(x => x.itemId === it.id);
  const offers = own ? (await api('/api/offers').catch(() => ({ offers: [] }))).offers.filter(x => x.itemId === it.id) : [];
  const photoHtml = main.length
    ? `<img src="${esc(main[0])}" id="galleryMain" alt="${esc(it.title)}">`
    : `<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='600'%3E%3Crect width='800' height='600' fill='%23eef1ec'/%3E%3Ctext x='400' y='310' font-size='90' text-anchor='middle' fill='%23b7c4b9' font-family='Arial'%3E%F0%9F%93%A6%3C/text%3E%3C/svg%3E" alt="">`;

  /* status panel: sold / booked (buyer, seller, or other student) */
  const bkSt = bk ? bk.status : null; // active | paid | delivered
  const inEscrow = bkSt === 'paid' || bkSt === 'delivered';
  const payoutPending = !!(bk && bk.payoutStatus && bk.payoutStatus !== 'successful' && !['released', 'confirmed'].includes(bk.status));
  let statusBlock = '';
  if (sold) {
    statusBlock = `<div class="notice-card"><strong>✅ This item is sold</strong><p>It now carries the official CRI SOLD seal. Browse the market for something similar.</p></div>`;
  } else if (free && own) {
    statusBlock = `<div class="booked-panel"><h4>🎁 Free Corner interests</h4><p>Choose a recipient, then agree collection at a safe public campus point. No commission is charged.</p><div class="free-interest-list">${freeInterests.length ? freeInterests.map(x => `<div class="free-interest-row"><div><b>${esc(x.requester?.name || 'Student')}</b><small>${esc(x.requester?.institution || '')}${x.requester?.campus ? ' · ' + esc(x.requester.campus) : ''}</small><p>${esc(x.message || 'No message.')}</p></div><span class="status-badge status-${x.status === 'selected' ? 'confirmed' : x.status === 'declined' ? 'declined' : x.status === 'collected' ? 'released' : 'active'}"><i></i>${esc(x.status)}</span>${x.collectionLocation ? `<small>📍 ${esc(x.collectionLocation)}</small>` : ''}${x.status === 'pending' ? `<button class="button button-primary button-small" data-free-action="selected" data-interest="${esc(x.id)}">Select</button>` : ''}${x.status === 'selected' ? `<button class="button button-primary button-small" data-free-action="collected" data-interest="${esc(x.id)}">Mark collected</button>` : ''}</div>`).join('') : '<p style="color:var(--muted);font-size:12px">No one has expressed interest yet.</p>'}</div></div>`;
  } else if (booked && bk && bk.isMine && bkSt === 'active') {
    statusBlock = `
      <div class="booked-panel">
        <h4>⏳ Your booking — payment window</h4>
        <div class="booked-countdown" data-countdown>…</div>
        <p>You owe <b>${naira(it.paymentAmount || it.total)}</b> (${naira(it.price)} item price + ${naira(it.commission)} CRI buyer fee${Number(it.paymentFee || 0) ? ` + ${naira(it.paymentFee)} Paystack processing fee` : ''}).${it.paymentNote ? '<br>💳 ' + esc(it.paymentNote) : ''}${it.seller && it.seller.phone ? '<br>📞 ' + esc(it.seller.phone) : ''}</p>
        <p>🔒 <b>Your payment is protected by escrow:</b> once you record it, the money is held — the seller can only receive it after you confirm you've received the item.</p>
        <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:8px">
          ${settings.paystackEnabled
            ? '<button class="button button-primary" id="paystackPayBtn">💳 Pay securely with Paystack</button>'
            : '<button class="button button-primary" data-bkact="paid">✅ I have made the payment</button>'}
          <button class="button button-quiet" data-bkact="cancel">Cancel booking</button>
        </div>
        ${settings.paystackEnabled ? '<small style="display:block;margin-top:8px;color:var(--muted)">Paystack verifies the exact buyer total and then places the payment into CRI escrow.</small>' : ''}
      </div>`;
  } else if (booked && bk && bk.isMine && (bkSt === 'overdue' || bkSt === 'refund_requested')) {
    statusBlock = `
      <div class="booked-panel">
        <h4>⚠ Delivery deadline passed</h4>
        <p>The seller has not marked this item delivered within 24 hours of your payment. You may request an administrator-authorized refund.</p>
        <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:8px">
          ${bkSt === 'overdue' ? `<button class="button button-danger" data-bkact="request_refund">↩ Request refund from admin</button>` : '<span class="status-badge status-active"><i></i>Refund under admin review</span>'}
          <button class="button button-quiet" data-report="${esc(bk.id)}" data-itemtitle="${esc(it.title)}">⚠ Report a problem</button>
        </div>
      </div>`;
  } else if (booked && bk && bk.isMine && inEscrow) {
    statusBlock = `
      <div class="booked-panel">
        <h4>🔒 ${payoutPending ? 'Receipt confirmed — payout in progress' : bkSt === 'delivered' ? 'Item delivered — please confirm' : 'Payment held in escrow'}</h4>
        <p>You paid <b>${naira(it.paymentAmount || it.total)}</b> on <b>${new Date(bk.paidAt || Date.now()).toLocaleString('en-GB', { date: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b>. The seller can see the payment but <b>cannot withdraw it</b> — the order value stays protected until the payout is provider-confirmed.</p>
        ${payoutPending ? `<p>✅ You confirmed receipt. CRI has created a payout request; current state: <b>${esc(bk.payoutStatus)}</b>. This booking is not marked completed until the provider confirms the bank transfer.</p>` : bkSt === 'delivered' ? '<p>📦 The seller marked this item as delivered. Check it carefully, then confirm to release the payment.</p>' : '<p>Waiting for the seller to deliver the item.</p>'}
        <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:8px">
          ${payoutPending ? '' : `<button class="button button-primary" data-release="${esc(bk.id)}" data-price="${it.price}" data-fee="${it.commission}" data-seller="${it.sellerReceives}" data-seller-fee="${it.sellerCommission}" data-total="${it.paymentAmount || it.total}" data-payment-fee="${it.paymentFee || 0}">✅ Confirm item received</button>`}
          ${payoutPending ? '' : `<button class="button button-danger" data-report="${esc(bk.id)}" data-itemtitle="${esc(it.title)}">⚠ Report a problem</button>`}
        </div>
        <p style="margin-top:9px;font-size:10.5px">Seller gone silent or item never arrived? Open a case — your money stays frozen in escrow while it is investigated.</p>
      </div>`;
  } else if (booked && own && bk) {
    statusBlock = `
      <div class="booked-panel">
        <h4>${inEscrow ? '🔒 Payment held in escrow' : '🔒 Booked — awaiting payment'}</h4>
        ${inEscrow ? '' : '<div class="booked-countdown" data-countdown>…</div>'}
        <p>Booked by <b>${esc(bk.buyerName || 'a student')}</b>.${inEscrow
          ? ` Their checkout payment of <b>${naira(it.paymentAmount || it.total)}</b> is <b>held in escrow</b> — after receipt confirmation CRI creates a provider-tracked payout for <b>${naira(it.sellerReceives)}</b> (${naira(it.sellerCommission)} seller commission goes to CRI). Deliver the item, then mark it delivered.`
          : ' If they don\'t record payment before the timer ends, the item is released automatically.'}</p>
        <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:8px">
          ${bkSt === 'paid' ? '<button class="button button-primary" data-bkact="delivered">📦 Mark item as delivered</button>' : ''}
          ${bkSt === 'active' ? '<button class="button button-danger" data-bkact="decline">Decline booking</button>' : ''}
        </div>
        ${inEscrow ? '<p style="margin-top:9px;font-size:10.5px">Track your earnings and withdraw from your <b>Wallet</b>.</p>' : ''}
      </div>`;
  } else if (booked) {
    statusBlock = `
      <div class="booked-panel">
        <h4>🔒 Booked by another student</h4>
        <p>This item is reserved${inEscrow ? ' with payment held in escrow' : ' for <b data-countdown>…</b>'}. ${inEscrow ? 'Check back soon.' : 'If payment isn\'t made before the timer ends, it will be released.'}</p>
      </div>`;
  }

  let actions = '';
  if (own) {
    actions = `
      ${free ? '' : '<button class="button button-primary" id="editPriceBtn">Edit price</button>'}
      <button class="button button-accent" id="createPosterBtn">🎨 Create social poster</button>
      <button class="button button-quiet" id="shareItemBtn">📤 Share listing</button>
      <button class="button button-quiet" id="toggleSoldBtn">${sold ? 'Mark as available' : 'Mark as sold'}</button>
      <button class="button button-danger" id="deleteItemBtn">Delete listing</button>
      <a class="button button-quiet" href="#/my-listings" style="text-decoration:none">Go to my listings</a>`;
  } else if (!sold) {
    actions = `
      ${booked ? '' : (free ? '<button class="button button-primary" id="freeInterestBtn">🎁 Express interest</button>' : '<button class="button button-primary" id="bookBtn">🗓️ Book for 24 hours</button><button class="button button-quiet" id="offerBtn">💬 Make an offer</button>')}
      ${me ? `<button class="button button-quiet" id="saveItemBtn">${isSaved ? '♥ Saved' : '♡ Save item'}</button>` : ''}
      <button class="button button-quiet" id="shareItemBtn">📤 Share listing</button>
      <button class="button button-quiet" id="msgSellerBtn">💬 Message seller</button>`;
  }

  $('#screen').innerHTML = `
  <div class="page-shell">
    <p style="margin:0 0 16px"><button class="text-button" data-nav="market">← Back to market</button></p>
    <div class="item-detail">
      <div>
        <div class="gallery-main">${photoHtml}${sold ? sealHtml() : ''}</div>
        ${main.length > 1 ? `<div class="gallery-thumbs">${main.map((p, i) => `<button data-photo="${esc(p)}" class="${i === 0 ? 'active' : ''}" aria-label="Photo ${i + 1}"><img src="${esc(p)}" alt=""></button>`).join('')}</div>` : ''}
        ${it.videoUrl ? `<div class="detail-card item-video-card" style="margin-top:17px"><span class="eyebrow"><i></i>Item video</span><video class="item-video" src="${esc(it.videoUrl)}" controls preload="metadata" playsinline></video></div>` : ''}
        <div class="detail-card" style="margin-top:17px">
          <span class="eyebrow"><i></i>Description</span>
          <p class="description-block" style="margin:10px 0 0">${esc(it.description) || 'The seller did not add a description. Use messages to ask questions.'}</p>
        </div>
        <div class="notice-card" style="margin-top:17px">
          <strong>🤝 Trade safely on campus</strong>
          <p>Inspect the item before paying, meet in a public place on campus during the day, and keep conversations inside CRI Campus Thrift Hub.</p>
        </div>
      </div>
      <div class="detail-panel">
        <div class="detail-card">
          <div class="badge-row">
            <span class="condition-badge" data-condition="${esc(it.condition)}">${esc(it.condition)}</span>
            <span class="condition-badge">${esc(it.category)}</span>
            ${sold ? '<span class="condition-badge" style="background:#fff0ed;color:#a84436">Sold</span>' : ''}
            ${booked ? '<span class="condition-badge" style="background:#fdf0e6;color:#a45a1f">🔒 Booked</span>' : ''}
          </div>
          <h1>${esc(it.title)}</h1>
          <div class="commission-preview" style="margin:4px 0 16px">
            <h4>${free ? '🎁 Free Corner giveaway' : '💰 Price breakdown'}</h4>
            ${free ? '<p style="margin:0">This item is listed at no cost and carries no buyer or seller commission. Express interest and agree a safe public-campus collection point.</p>' : `<dl>
              <dt>Price tag</dt><dd>${naira(it.price)}</dd>
              <dt>Buyer commission (${it.buyerCommissionRate ?? 0}%)</dt><dd>${naira(it.buyerCommission ?? it.commission)}</dd>
              ${Number(it.paymentFee || 0) ? `<dt>Paystack processing fee</dt><dd>${naira(it.paymentFee)}</dd>` : ''}
              <div class="grand"><dt>Checkout total</dt><dd>${naira(it.paymentAmount || it.totalBuyerPays || it.total)}</dd></div>
              <dt>Seller commission (${it.sellerCommissionRate ?? sellerRate()}%)</dt><dd>−${naira(it.sellerCommission)}</dd>
              <div class="grand"><dt>Seller payout amount</dt><dd>${naira(it.sellerReceives)}</dd></div>
            </dl>`}
          </div>
          ${statusBlock}
          ${own && !free && offers.length ? `<div class="offer-panel"><h4>💬 Offers on this listing</h4>${offers.map(o => `<div class="offer-row"><div><b>${naira(o.amount)}</b><small>${esc(o.buyer?.name || 'Student')} · ${esc(o.message || 'No message')} · ${timeAgo(o.createdAt)}</small></div><span class="status-badge status-${o.status === 'accepted' ? 'confirmed' : o.status === 'declined' ? 'declined' : 'active'}"><i></i>${esc(o.status)}</span>${o.status === 'pending' ? `<button class="button button-primary button-small" data-offer-action="accept" data-offer-id="${esc(o.id)}">Accept</button><button class="button button-danger button-small" data-offer-action="decline" data-offer-id="${esc(o.id)}">Decline</button>` : ''}</div>`).join('')}</div>` : ''}
          <div class="detail-actions">${actions}</div>
        </div>
        <div class="detail-card">
          <span class="eyebrow"><i></i>Seller</span>
          <div class="seller-row" style="margin-top:12px">
            ${avatarHtml(it.seller)}
            <div class="seller-row-copy">
              <h3>${esc(it.seller ? it.seller.name : 'Student')}</h3>
              <p>Member since ${new Date(it.seller ? it.seller.createdAt : Date.now()).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</p>
            </div>
          </div>
          <dl class="detail-meta-list" style="margin-top:15px">
            <dt>Listed</dt><dd>${timeAgo(it.createdAt)}</dd>
            <dt>Condition</dt><dd>${esc(it.condition)}</dd>
            <dt>Category</dt><dd>${esc(it.category)}</dd>
          </dl>
        </div>
      </div>
    </div>
  </div>`;

  /* live countdown for the 24-hour payment window */
  const cds = $$('[data-countdown]');
  if (cds.length && bk) {
    const tick = () => {
      const expiryMs = typeof bk.expiresAt === 'number' ? bk.expiresAt : new Date(bk.expiresAt).getTime();
      const rem = Math.max(0, expiryMs - Date.now());
      cds.forEach(el => el.textContent = fmtRemaining(rem));
      if (rem <= 0) { clearInterval(itemTimer); route(); }
    };
    tick();
    itemTimer = setInterval(tick, 15000);
  }

  $$('.gallery-thumbs button').forEach(b => b.onclick = () => {
    $('#galleryMain').src = b.dataset.photo;
    $$('.gallery-thumbs button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
  });
  const book = $('#bookBtn');
  if (book) book.onclick = () => confirmBook(it);
  $$('[data-free-action]').forEach(b => b.onclick = async () => { try { let collectionLocation = ''; if (b.dataset.freeAction === 'selected') { collectionLocation = prompt('Enter a public campus collection point (not a room or home address):', it.collectionLocation || '') || ''; if (!collectionLocation) return; } await api('/api/free-interests/' + b.dataset.interest, { method: 'PATCH', body: { action: b.dataset.freeAction, collectionLocation } }); toast(b.dataset.freeAction === 'selected' ? 'Recipient selected — collection point recorded.' : 'Giveaway marked as collected.'); route(); } catch (e) { toast(e.message, true); } });
  const freeInterest = $('#freeInterestBtn');
  if (freeInterest) freeInterest.onclick = () => expressFreeInterest(it);
  const offerBtn = $('#offerBtn');
  if (offerBtn) offerBtn.onclick = () => makeOffer(it);
  $$('[data-offer-action]').forEach(b => b.onclick = async () => { try { const r = await api('/api/offers/' + b.dataset.offerId, { method: 'PATCH', body: { action: b.dataset.offerAction } }); toast(b.dataset.offerAction === 'accept' ? 'Offer accepted — the buyer can now pay within 24 hours.' : 'Offer declined.'); route(); } catch (e) { toast(e.message, true); } });
  const paystackPay = $('#paystackPayBtn');
  if (paystackPay) paystackPay.onclick = async () => {
    paystackPay.disabled = true; paystackPay.textContent = 'Opening Paystack…';
    try {
      const p = await api('/api/payments/initialize', { method: 'POST', body: { bookingId: bk.id } });
      window.location.href = p.authorizationUrl;
    } catch (e) { paystackPay.disabled = false; paystackPay.textContent = '💳 Pay securely with Paystack'; toast(e.message, true); }
  };
  const saveBtn = $('#saveItemBtn');
  let saved = isSaved;
  if (saveBtn) saveBtn.onclick = async () => { try { if (saved) { await api('/api/saves/' + it.id, { method: 'DELETE' }); saved = false; saveBtn.textContent = '♡ Save item'; toast('Removed from saved items.'); } else { await api('/api/saves', { method: 'POST', body: { itemId: it.id } }); saved = true; saveBtn.textContent = '♥ Saved'; toast('Saved to your wishlist.'); } } catch (e) { toast(e.message, true); } };
  const msg = $('#msgSellerBtn');
  if (msg) msg.onclick = () => nav('messages', it.sellerId, 'item=' + it.id);
  const rep = $('[data-report]');
  if (rep) rep.onclick = () => confirmReport(rep.dataset.report, rep.dataset.itemtitle);
  const rel = $('[data-release]');
  if (rel) rel.onclick = () => confirmRelease(rel.dataset, it.title);
  $$('[data-bkact]').forEach(b => b.onclick = async () => {
    try {
      await api('/api/bookings/' + bk.id, { method: 'PATCH', body: { action: b.dataset.bkact } });
      toast({
        paid: 'Payment recorded — the seller has been notified. Your money is safe in escrow. 🔒',
        delivered: 'Marked as delivered — waiting for the buyer to confirm receipt.',
        decline: 'Booking declined. Item is available again.',
        cancel: 'Booking cancelled. The item is available again.'
      }[b.dataset.bkact]);
      route();
    } catch (e) { toast(e.message, true); }
  });
  const createPoster = $('#createPosterBtn');
  if (createPoster) createPoster.onclick = () => openPosterStudio(it);
  const shareItem = $('#shareItemBtn');
  if (shareItem) shareItem.onclick = () => shareListing(it);
  const ep = $('#editPriceBtn');
  if (ep) ep.onclick = () => editPrice(it);
  const ts = $('#toggleSoldBtn');
  if (ts) ts.onclick = async () => {
    try {
      await api('/api/items/' + it.id, { method: 'PATCH', body: { status: it.status === 'sold' ? 'available' : 'sold' } });
      toast(it.status === 'sold' ? 'Listing is available again.' : 'Marked as sold — SOLD seal placed. 🎉');
      route();
    } catch (e) { toast(e.message, true); }
  };
  const del = $('#deleteItemBtn');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this listing permanently?')) return;
    try {
      await api('/api/items/' + it.id, { method: 'DELETE' });
      toast('Listing deleted.');
      nav('my-listings');
    } catch (e) { toast(e.message, true); }
  };
}

function confirmRelease(d, itemTitle) {
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="rlClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>Release escrow</span>
      <h2>Confirm you received the item</h2>
      <p class="modal-intro">“${esc(itemTitle)}” — only confirm once you have seen and accepted the item.</p>
      <div class="commission-preview">
        <h4>🔒 Escrow will be released</h4>
        <dl>
          <dt>Seller payout after seller fee</dt><dd>${naira(d.seller || (Number(d.price) - Number(d.fee)))}</dd>
          <dt>Buyer commission (stored booking split)</dt><dd>${naira(d.fee)}</dd>
          ${Number(d.paymentFee || 0) ? `<dt>Paystack processing fee</dt><dd>${naira(d.paymentFee)}</dd>` : ''}
          <dt>Seller commission (${sellerRate()}%)</dt><dd>${naira(d.sellerFee || 0)}</dd>
          <div class="grand"><dt>Total buyer payment</dt><dd>${naira(d.total)}</dd></div>
        </dl>
      </div>
      <button class="button button-primary button-wide" id="rlConfirm">✅ Yes — release the payment</button>
      <button class="button button-quiet button-wide" id="rlNo">Not yet</button>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#rlClose').onclick = close;
  $('#rlNo').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $('#rlConfirm').onclick = async () => {
    try {
      const result = await api('/api/bookings/' + d.release, { method: 'PATCH', body: { action: 'release' } });
      close();
      toast(result.booking && result.booking.payoutStatus ? 'Receipt confirmed. The payout request is queued; the seller is marked complete only after provider confirmation.' : 'Payment released — the seller has been credited to the legacy CRI wallet. 🎉');
      route();
    } catch (e) { close(); toast(e.message, true); }
  };
}

function confirmReport(bookingId, itemTitle) {
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="crClose" aria-label="Close">×</button>
      <span class="eyebrow" style="color:#a84436"><i style="background:#a84436;box-shadow:0 0 0 4px rgba(168,68,54,.15)"></i>VICX fraud case</span>
      <h2>Report a problem</h2>
      <p class="modal-intro">Use this if you <b>paid for “${esc(itemTitle)}”</b> and the seller has not delivered it, has stopped responding, or has disappeared.</p>
      <div class="notice-card" style="margin-bottom:15px">
        <strong>🛡️ What VICX will capture automatically</strong>
        <p>The seller's registered phone number and email, every IP address and device they have used, linked accounts, their last message to you, and the payment record — snapshotted now, so the case stands even if they delete their account.</p>
      </div>
      <div class="form-field">
        <label for="crStmt">What happened?</label>
        <textarea id="crStmt" maxlength="1000" placeholder="e.g. I paid ₦… by transfer on …, the seller confirmed receipt but has not delivered the item and stopped replying my messages since …."></textarea>
      </div>
      <button class="button button-danger button-wide" id="crSubmit">⚠ Open fraud case</button>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#crClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $('#crSubmit').onclick = async () => {
    const statement = $('#crStmt').value.trim();
    if (statement.length < 10) return toast('Please describe what happened (at least 10 characters).', true);
    const btn = $('#crSubmit');
    btn.disabled = true; btn.textContent = 'Opening case…';
    try {
      await api('/api/fraud-cases', { method: 'POST', body: { bookingId: bookingId, statement } });
      close();
      toast('Fraud case opened. VICX has captured the seller\'s devices and details. 🛡️');
      nav('bookings');
    } catch (e) { close(); toast(e.message, true); }
  };
}

function makeOffer(it) {
  if (!me) return openAuth('signin');
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="ofClose" aria-label="Close">×</button><span class="eyebrow"><i></i>Negotiate safely</span><h2>Make an offer</h2><p class="modal-intro">${esc(it.title)} · listed at ${naira(it.price)}. Offers are private between you and the seller.</p><div class="form-field"><label for="ofAmount">Your offer (₦)</label><input id="ofAmount" type="number" min="100" max="${Number(it.price)}" step="50" value="${Math.max(100, Math.round(Number(it.price) * .9))}"></div><div class="form-field"><label for="ofMessage">Message (optional)</label><textarea id="ofMessage" maxlength="500" placeholder="Ask a question or suggest a safe campus meetup."></textarea></div><button class="button button-primary button-wide" id="ofSubmit">Send offer</button></div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#ofClose').onclick = close;
  $('#ofSubmit').onclick = async () => { const amount = Number($('#ofAmount').value); if (!(amount >= 100 && amount <= Number(it.price))) return toast('Offer must be between ₦100 and the listed price.', true); try { await api('/api/offers', { method: 'POST', body: { itemId: it.id, amount, message: $('#ofMessage').value.trim() } }); close(); toast('Offer sent to the seller.'); route(); } catch (e) { toast(e.message, true); } };
}

function confirmBook(it) {
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="cbClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>Booking</span>
      <h2>${esc(it.title)}</h2>
      <p class="modal-intro">Reserve this item for 24 hours and pay before the timer ends. ${buyerPolicyCopy()}</p>
      <div class="commission-preview">
        <h4>💰 You will pay</h4>
        <dl>
          <dt>Price tag</dt><dd>${naira(it.price)}</dd>
          <dt>Buyer commission (${it.buyerCommissionRate ?? 0}%)</dt><dd>${naira(it.buyerCommission ?? it.commission)}</dd>
          ${Number(it.paymentFee || 0) ? `<dt>Paystack processing fee</dt><dd>${naira(it.paymentFee)}</dd>` : ''}
          <div class="grand"><dt>Checkout total</dt><dd>${naira(it.paymentAmount || it.total)}</dd></div>
        </dl>
      </div>
      <div class="notice-card" style="margin-bottom:15px">
        <strong>⏳ The 24-hour rule</strong>
        <p>Booking holds the item for you for 24 hours. If payment isn't recorded before the timer ends, the booking expires and the item is released for other students to book.</p>
      </div>
      ${it.paymentNote ? `<div class="notice-card" style="margin-bottom:15px"><strong>💳 Payment</strong><p>${esc(it.paymentNote)}</p></div>` : ''}
      <button class="button button-primary button-wide" id="cbConfirm">🗓️ Book this item</button>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#cbClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $('#cbConfirm').onclick = async () => {
    try {
      await api('/api/bookings', { method: 'POST', body: { itemId: it.id } });
      close();
      toast('Item booked! ⏳ Complete your payment within 24 hours.');
      route();
    } catch (e) { close(); toast(e.message, true); }
  };
}

function editPrice(it) {
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="epClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>Edit listing</span>
      <h2>Update your price</h2>
      <p class="modal-intro">The first 3 qualifying purchases have 0% buyer commission; purchase 4 onward is 1%. Sellers pay a fixed 2.5% commission.</p>
      <div class="form-field">
        <label for="epPrice">Price (₦)</label>
        <input id="epPrice" type="number" min="100" step="50" value="${it.price}">
      </div>
      <button class="button button-primary button-wide" id="epSave">Save new price</button>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#epClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $('#epSave').onclick = async () => {
    const price = Number($('#epPrice').value);
    try {
      await api('/api/items/' + it.id, { method: 'PATCH', body: { price } });
      close();
      toast('Price updated.');
      route();
    } catch (e) { toast(e.message, true); }
  };
}

/* ---------------- view: sell ---------------- */
async function viewSell() {
  const photos = []; // data URLs
  let video = null; // video data URL
  const catOpts = settings.categories.map(c => `<option>${esc(c)}</option>`).join('');
  const condOpts = settings.conditions.map(c => `<option>${esc(c)}</option>`).join('');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Sell an item</span>
      <h1>List your fairly-used item</h1>
      <p>Add clear photos and an honest price. The first three qualifying purchases have 0% buyer commission; later purchases carry 1%. Sellers pay a fixed 2.5% commission and see the exact payout preview before publishing.</p>
    </div>
    <form class="form-card" id="sellForm" novalidate>
      <div class="form-field">
        <label>Photos (up to 4 — the first one is the cover)</label>
        <div class="photo-picker" id="photoPicker"></div>
        <small>JPG, PNG or WEBP · photos are resized automatically</small>
        <div class="enhance-controls" id="enhanceControls" style="display:none">
          <div class="enhance-control">
            <label>Brightness</label>
            <input type="range" id="enhanceBrightness" min="50" max="150" value="100">
            <span id="enhanceBrightnessVal">100%</span>
          </div>
          <div class="enhance-control">
            <label>Contrast</label>
            <input type="range" id="enhanceContrast" min="50" max="150" value="100">
            <span id="enhanceContrastVal">100%</span>
          </div>
          <div class="enhance-control">
            <label>Saturation</label>
            <input type="range" id="enhanceSaturation" min="0" max="200" value="100">
            <span id="enhanceSaturationVal">100%</span>
          </div>
        </div>
        <div class="enhance-actions" id="enhanceActions" style="display:none">
          <button type="button" class="enhance-btn" id="enhanceReset">Reset</button>
          <button type="button" class="enhance-btn" id="enhanceAuto">Auto-enhance</button>
        </div>
      </div>
      <div class="form-field">
        <label>Video (optional — 30 seconds max)</label>
        <div class="video-picker" id="videoPicker">
          <div id="videoPlaceholder">
            <div style="font-size:32px;margin-bottom:8px">🎥</div>
            <button type="button" class="button button-quiet" id="videoAddBtn">Add video</button>
            <div class="video-info">MP4, WebM · Max 50MB · 30 seconds</div>
          </div>
          <div id="videoPreview" style="display:none">
            <video class="video-preview" controls></video>
            <div class="video-info" id="videoInfo"></div>
            <button type="button" class="video-remove" id="videoRemoveBtn">Remove video</button>
          </div>
        </div>
      </div>
      <div class="form-grid">
        <div class="form-field full-field">
          <label for="sfTitle">Item title</label>
          <input id="sfTitle" type="text" maxlength="90" placeholder="e.g. HP 15 laptop — 8GB RAM, 256GB SSD" required>
        </div>
        <div class="form-field">
          <label for="sfCat">Category</label>
          <select id="sfCat">${catOpts}</select>
        </div>
        <div class="form-field">
          <label for="sfCond">Condition</label>
          <select id="sfCond">${condOpts}</select>
        </div>
        <div class="form-field">
          <label for="sfType">Listing type</label>
          <select id="sfType"><option value="sale">For sale</option><option value="deal">Campus Deal</option><option value="clearance">Hostel Clearance Sale</option><option value="free">Free Corner giveaway</option></select>
        </div>
        <div class="form-field" id="sfPriceField">
          <label for="sfPrice">Price tag (₦)</label>
          <div class="price-input"><span>₦</span><input id="sfPrice" type="number" min="100" step="50" placeholder="15000" required></div>
        </div>
        <div class="form-field" id="sfOriginalField" style="display:none">
          <label for="sfOriginalPrice">Original price (optional)</label>
          <div class="price-input"><span>₦</span><input id="sfOriginalPrice" type="number" min="100" step="50" placeholder="20000"></div>
        </div>
        <div class="form-field" id="sfNegotiableField">
          <label for="sfNegotiable">Price options</label>
          <label class="checkbox-line"><input id="sfNegotiable" type="checkbox"> Price is negotiable</label>
        </div>
        <div class="form-field"><label for="sfState">State</label><select id="sfState"><option value="">Choose state</option>${stateOpts(me.state || '', false)}</select></div>
        <div class="form-field"><label for="sfInstitution">Institution</label><select id="sfInstitution"><option value="">Choose institution</option>${institutionOpts(me.institution || '', false, me.state || '')}</select></div>
        <div class="form-field full-field" id="sfInstitutionOtherWrap" style="display:${me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? '' : 'none'}"><label for="sfInstitutionOther">Institution name</label><input id="sfInstitutionOther" maxlength="160" value="${esc(me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? me.institution : '')}" placeholder="Enter recognised tertiary institution"></div>
        <div class="form-field"><label for="sfCampus">Campus</label><select id="sfCampus"><option value="">Choose campus</option>${campusOpts(me.campus || '', me.institution || '', false)}</select></div>
        <div class="form-field full-field">
          <label for="sfLocation">Public collection / meetup location</label>
          <input id="sfLocation" type="text" maxlength="200" value="${esc(me.preferredLocation || '')}" placeholder="e.g. COOU ICT gate, faculty car park, school gate">
          <small>Use a public campus landmark only — never a house, hostel room, flat or precise home address.</small>
        </div>
        <div class="form-field">
          <label for="sfPhone">Phone / WhatsApp (optional)</label>
          <input id="sfPhone" type="text" maxlength="25" placeholder="080…">
        </div>
        <div class="form-field full-field">
          <label for="sfPay">Payment details for buyers (optional)</label>
          <input id="sfPay" type="text" maxlength="120" placeholder="e.g. Transfer to GTB 0123456789 — Ada Obi, or cash at Hostel C">
          <small>Shown to students who book your item, together with the 24-hour payment deadline.</small>
        </div>
        <div class="form-field full-field">
          <label for="sfDesc">Description</label>
          <textarea id="sfDesc" maxlength="1500" placeholder="Describe the item honestly: how old it is, any faults, what's included, why you're selling…"></textarea>
        </div>
      </div>
      <div class="commission-preview" id="sellPreview"></div>
      <div class="form-actions">
        <button type="button" class="button button-quiet" data-nav="market">Cancel</button>
        <button type="submit" class="button button-primary" id="sellSubmit">Post my listing</button>
      </div>
    </form>
  </div>`;

  const picker = $('#photoPicker');
  function renderPicker() {
    let html = '';
    for (let i = 0; i < 4; i++) {
      html += photos[i]
        ? `<div class="photo-slot filled"><img src="${photos[i]}" alt=""><button type="button" class="photo-remove" data-i="${i}" aria-label="Remove photo">×</button></div>`
        : `<button type="button" class="photo-slot" data-add><span class="plus">＋</span>Add photo</button>`;
    }
    picker.innerHTML = html;
    $$('[data-add]', picker).forEach(b => b.onclick = () => pickPhoto());
    $$('.photo-remove', picker).forEach(b => b.onclick = () => { photos.splice(Number(b.dataset.i), 1); renderPicker(); });
  }
  function pickPhoto() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/jpeg,image/png,image/webp,image/gif';
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      try {
        photos.push(await compressImage(f));
        if (photos.length > 4) photos.length = 4;
        renderPicker();
      } catch (e) { toast(e.message, true); }
    };
    inp.click();
  }
  renderPicker();

  // Video upload
  const videoPicker = $('#videoPicker');
  const videoPlaceholder = $('#videoPlaceholder');
  const videoPreview = $('#videoPreview');
  const videoEl = videoPreview.querySelector('video');
  const videoInfo = $('#videoInfo');
  $('#videoAddBtn').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'video/mp4,video/webm,video/quicktime';
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      if (f.size > 50 * 1024 * 1024) return toast('Video too large (max 50MB).', true);
      try {
        video = await compressVideo(f);
        videoEl.src = video;
        videoInfo.textContent = `${f.name} · ${(f.size / 1024 / 1024).toFixed(1)}MB`;
        videoPlaceholder.style.display = 'none';
        videoPreview.style.display = 'block';
        videoPicker.classList.add('has-video');
      } catch (e) { toast(e.message, true); }
    };
    inp.click();
  };
  $('#videoRemoveBtn').onclick = () => {
    video = null;
    videoEl.src = '';
    videoPlaceholder.style.display = 'block';
    videoPreview.style.display = 'none';
    videoPicker.classList.remove('has-video');
  };

  // Image enhancement
  const enhanceControls = $('#enhanceControls');
  const enhanceActions = $('#enhanceActions');
  const brightnessSlider = $('#enhanceBrightness');
  const contrastSlider = $('#enhanceContrast');
  const saturationSlider = $('#enhanceSaturation');
  
  function updateEnhancePreview() {
    const b = brightnessSlider.value;
    const c = contrastSlider.value;
    const s = saturationSlider.value;
    $('#enhanceBrightnessVal').textContent = b + '%';
    $('#enhanceContrastVal').textContent = c + '%';
    $('#enhanceSaturationVal').textContent = s + '%';
    // Apply to first photo preview
    const firstPhoto = picker.querySelector('.photo-slot.filled img');
    if (firstPhoto) {
      firstPhoto.style.filter = `brightness(${b}%) contrast(${c}%) saturate(${s}%)`;
    }
  }
  
  [brightnessSlider, contrastSlider, saturationSlider].forEach(slider => {
    slider.oninput = updateEnhancePreview;
  });
  
  $('#enhanceReset').onclick = () => {
    brightnessSlider.value = 100;
    contrastSlider.value = 100;
    saturationSlider.value = 100;
    updateEnhancePreview();
  };
  
  $('#enhanceAuto').onclick = () => {
    // Auto-enhance: boost brightness and contrast slightly
    brightnessSlider.value = 110;
    contrastSlider.value = 115;
    saturationSlider.value = 120;
    updateEnhancePreview();
    toast('Auto-enhance applied!');
  };
  
  // Show enhancement controls when photos exist
  const originalRenderPicker = renderPicker;
  renderPicker = function() {
    originalRenderPicker();
    if (photos.length > 0) {
      enhanceControls.style.display = 'flex';
      enhanceActions.style.display = 'flex';
    } else {
      enhanceControls.style.display = 'none';
      enhanceActions.style.display = 'none';
    }
  };

  const typeSelect = $('#sfType');
  const priceField = $('#sfPriceField');
  const negotiableField = $('#sfNegotiableField');
  function toggleListingType() {
    const free = typeSelect.value === 'free';
    const special = typeSelect.value === 'deal' || typeSelect.value === 'clearance';
    priceField.style.display = free ? 'none' : '';
    negotiableField.style.display = free ? 'none' : '';
    $('#sfOriginalField').style.display = special ? '' : 'none';
    $('#sfPrice').required = !free;
    renderPreview();
  }
  typeSelect.onchange = toggleListingType;
  bindLocationFields('sf');
  function renderPreview() {
    const free = typeSelect.value === 'free';
    const price = free ? 0 : Number($('#sfPrice').value) || 0;
    const sellerFee = Math.round(price * sellerRate() / 100);
    const firstThreePays = price;
    const laterBuyerFee = Math.round(price * buyerAfterRate() / 100);
    const laterPays = price + laterBuyerFee;
    const sellerReceives = price - sellerFee;
    if (free) {
      $('#sellPreview').innerHTML = '<h4>🎁 Free Corner</h4><p>There is no listing fee, buyer commission or seller commission. The recipient and giver agree collection safely in a public campus place.</p>';
      return;
    }
    $('#sellPreview').innerHTML = price >= 100 ? `
      <h4>💰 Transaction breakdown (buyer tier / ${sellerRate()}% seller)</h4>
      <dl><dt>Your price tag</dt><dd>${naira(price)}</dd><dt>First 3 buyer purchases</dt><dd>${naira(firstThreePays)} · 0% fee</dd><dt>Purchase 4 onward</dt><dd>${naira(laterPays)} · ${buyerAfterRate()}% fee</dd><dt>Seller commission (${sellerRate()}%)</dt><dd>−${naira(sellerFee)}</dd><div class="grand"><dt>You receive after confirmation</dt><dd>${naira(sellerReceives)}</dd></div></dl>` : `
      <h4>💰 Transaction breakdown (first 3 free / ${sellerRate()}% seller)</h4>
      <dl><dt>Your price tag</dt><dd>—</dd><dt>Buyer tiers</dt><dd>0% for first 3 · ${buyerAfterRate()}% after</dd><dt>Seller commission</dt><dd>Enter a price to preview</dd></dl>`;
  }
  $('#sfPrice').oninput = renderPreview;
  toggleListingType();

  $('#sellForm').onsubmit = async e => {
    e.preventDefault();
    const title = $('#sfTitle').value.trim();
    const listingType = $('#sfType').value;
    const price = listingType === 'free' ? 0 : Number($('#sfPrice').value);
    if (title.length < 3) return toast('Give your item a clear title.', true);
    if (!photos.length) return toast('Add at least one photo — listings with photos sell faster.', true);
    if (listingType !== 'free' && !(price >= 100)) return toast('Enter a price of at least ₦100.', true);
    const btn = $('#sellSubmit');
    btn.disabled = true; btn.textContent = 'Publishing…';
    try {
      const phone = $('#sfPhone').value.trim();
      const uploadPhotos = await Promise.all(photos.map(p => enhanceImageDataUrl(
        p,
        Number(brightnessSlider.value),
        Number(contrastSlider.value),
        Number(saturationSlider.value)
      )));
      if (phone && me.phone !== phone) {
        await api('/api/profile', { method: 'PATCH', body: { phone } }).catch(() => {});
        me.phone = phone;
      }
      const d = await api('/api/items', {
        method: 'POST',
        body: {
          title, price, listingType, originalPrice: $('#sfOriginalPrice').value ? Number($('#sfOriginalPrice').value) : null,
          category: $('#sfCat').value,
          condition: $('#sfCond').value,
          state: $('#sfState').value,
          institution: selectedInstitution('sf'),
          campus: $('#sfCampus').value,
          collectionLocation: $('#sfLocation').value.trim(),
          negotiable: $('#sfNegotiable').checked,
          description: $('#sfDesc').value.trim(),
          paymentNote: listingType === 'sale' ? $('#sfPay').value.trim() : '',
          photos: uploadPhotos,
          videoUrl: video || null
        }
      });
      const publishedItem = { ...(d.item || {}), title, price, listingType, category: $('#sfCat').value, condition: $('#sfCond').value, state: $('#sfState').value, institution: selectedInstitution('sf'), campus: $('#sfCampus').value, photos: (d.item && d.item.photos && d.item.photos.length) ? d.item.photos : uploadPhotos };
      toast('Listing published! 🎉');
      nav('item', publishedItem.id);
      setTimeout(() => openPosterStudio(publishedItem), 350);
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Post my listing';
      if (err.status === 401) {
        me = null; isAdmin = false; setClientSessionToken(''); renderNav();
        toast('Your sign-in session was not accepted. Please sign in again, then retry posting.', true);
        openAuth('signin');
      } else {
        toast(err.message, true);
      }
    }
  };
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) return reject(new Error('Only JPG, PNG, WEBP or GIF photos are allowed.'));
    if (file.size > 15 * 1024 * 1024) return reject(new Error('That photo is too large (max 15MB).'));
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Could not read that photo.'));
    fr.onload = () => {
      if (file.type === 'image/gif') return resolve(fr.result); // keep gifs as-is
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read that photo.'));
      img.onload = () => {
        const max = 1400;
        let { width, height } = img;
        if (width > max || height > max) {
          const k = Math.min(max / width, max / height);
          width = Math.round(width * k); height = Math.round(height * k);
        }
        const cv = document.createElement('canvas');
        cv.width = width; cv.height = height;
        cv.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(cv.toDataURL('image/jpeg', 0.86));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

function enhanceImageDataUrl(dataUrl, brightness = 100, contrast = 100, saturation = 100) {
  if (brightness === 100 && contrast === 100 && saturation === 100) return Promise.resolve(dataUrl);
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth || img.width;
      cv.height = img.naturalHeight || img.height;
      const ctx = cv.getContext('2d');
      ctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      resolve(cv.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function compressVideo(file) {
  return new Promise((resolve, reject) => {
    if (!/^video\/(mp4|webm|quicktime)$/.test(file.type)) return reject(new Error('Only MP4, WebM or MOV videos are allowed.'));
    if (file.size > 50 * 1024 * 1024) return reject(new Error('Video too large (max 50MB).'));
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Could not read that video.'));
    fr.onload = () => resolve(fr.result);
    fr.readAsDataURL(file);
  });
}

/* ---------------- view: my listings ---------------- */
async function viewMyListings() {
  const d = await api('/api/items?mine=1&includeSold=1');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro" style="display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap">
      <div>
        <span class="eyebrow"><i></i>Selling</span>
        <h1>My listings</h1>
        <p>Manage your items — update prices, mark items as sold, or remove listings.</p>
      </div>
      <button class="button button-primary" data-nav="sell">＋ Sell an item</button>
    </div>
    ${d.items.length ? d.items.map(it => `
      <div class="order-card">
        <img class="order-thumb" src="${it.photos[0] || 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2296%22 height=%2276%22%3E%3Crect width=%2296%22 height=%2276%22 fill=%22%23eef1ec%22/%3E%3C/svg%3E'}" alt="">
        <div class="order-copy">
          <h3>${esc(it.title)}</h3>
          <p>${naira(it.price)} · buyer policy: first 3 free, then 1% · seller fee ${it.sellerCommissionRate ?? sellerRate()}% · ${timeAgo(it.createdAt)}</p>
          <div class="order-breakdown">
            <span class="condition-badge" data-condition="${esc(it.condition)}">${esc(it.condition)}</span>
            <span class="status-badge ${it.status === 'sold' ? 'status-completed' : it.status === 'booked' ? 'status-active' : 'status-accepted'}"><i></i>${it.status === 'sold' ? 'Sold ✓' : it.status === 'booked' ? 'Booked ⏳' : 'Available'}</span>
            ${it.status === 'booked' && it.bookedExpiresAt ? `<span>⏳ ${fmtRemaining(remainingUntil(it.bookedExpiresAt))} to payment</span>` : ''}
            <button class="text-button" data-item="${esc(it.id)}" style="margin-left:6px">View page</button>
          </div>
        </div>
        <div class="order-side">
          <button class="button button-accent button-small" data-poster="${esc(it.id)}">🎨 Poster</button>
          <button class="button button-quiet button-small" data-share-listing="${esc(it.id)}">📤 Share</button>
          <button class="button button-quiet button-small" data-edit="${esc(it.id)}" data-price="${it.price}">Edit price</button>
          <button class="button button-quiet button-small" data-toggle="${esc(it.id)}" data-status="${it.status}">${it.status === 'sold' ? 'Mark available' : 'Mark sold'}</button>
          <button class="button button-danger button-small" data-delete="${esc(it.id)}">Delete</button>
        </div>
      </div>`).join('') : emptyState('📦', 'You have no listings yet', 'When you list an item, it appears here so you can manage it.', 'Sell your first item', 'sell')}
  </div>`;
  $$('[data-poster]').forEach(b => b.onclick = () => { const item = d.items.find(x => x.id === b.dataset.poster); if (item) openPosterStudio(item); });
  $$('[data-share-listing]').forEach(b => b.onclick = () => { const item = d.items.find(x => x.id === b.dataset.shareListing); if (item) shareListing(item); });
  $$('[data-edit]').forEach(b => b.onclick = () => editPrice({ id: b.dataset.edit, price: Number(b.dataset.price) }));
  $$('[data-toggle]').forEach(b => b.onclick = async () => {
    try {
      await api('/api/items/' + b.dataset.toggle, { method: 'PATCH', body: { status: b.dataset.status === 'sold' ? 'available' : 'sold' } });
      toast('Status updated.');
      viewMyListings();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-delete]').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this listing permanently?')) return;
    try {
      await api('/api/items/' + b.dataset.delete, { method: 'DELETE' });
      toast('Listing deleted.');
      viewMyListings();
    } catch (e) { toast(e.message, true); }
  });
  bindCards();
}

function deliveryDetailsHtml(b) {
  return `<div class="delivery-box" style="margin-top:8px;padding:10px;background:#eef3ee;border:1px solid #c9d8c9;border-radius:10px"><strong>📍 Delivery details (shared ${timeAgo(b.deliveryDetails.providedAt)})</strong><p style="margin:4px 0 0">${esc(b.deliveryDetails.phone)}</p><p style="margin:4px 0 0">${esc(b.deliveryDetails.time)}</p><p style="margin:4px 0 0">${esc(b.deliveryDetails.location)}</p></div>`;
}
function deliveryFormHtml(b) {
  return `<form id="ddForm-${esc(b.id)}" style="margin-top:8px"><div class="form-field" style="margin-bottom:6px"><label>Your phone / WhatsApp</label><input id="ddPhone-${esc(b.id)}" type="text" maxlength="25" placeholder="080…" required></div><div class="form-field" style="margin-bottom:6px"><label>Agreed delivery time</label><input id="ddTime-${esc(b.id)}" type="text" maxlength="80" placeholder="e.g. Tomorrow 4pm, Hostel B gate" required></div><div class="form-field" style="margin-bottom:8px"><label>Delivery location / meetup point</label><input id="ddLoc-${esc(b.id)}" type="text" maxlength="200" placeholder="e.g. Faculty car park, near security post" required></div><button class="button button-primary button-small" type="button" data-ddsubmit="${esc(b.id)}">📋 Send delivery details to buyer</button></form>`;
}

function reviewBooking(bookingId, title) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="rvClose" aria-label="Close">×</button><span class="eyebrow"><i></i>Completed transaction</span><h2>Rate “${esc(title)}”</h2><p class="modal-intro">Ratings are available only after the buyer confirms receipt and are tied to this completed booking.</p><div class="form-grid"><div class="form-field"><label for="rvOverall">Overall (1–5)</label><input id="rvOverall" type="number" min="1" max="5" value="5"></div><div class="form-field"><label for="rvAccuracy">Listing accuracy</label><input id="rvAccuracy" type="number" min="1" max="5" value="5"></div><div class="form-field"><label for="rvCommunication">Communication</label><input id="rvCommunication" type="number" min="1" max="5" value="5"></div><div class="form-field"><label for="rvCondition">Condition</label><input id="rvCondition" type="number" min="1" max="5" value="5"></div><div class="form-field full-field"><label for="rvComment">Comment (optional)</label><textarea id="rvComment" maxlength="800"></textarea></div></div><button class="button button-primary button-wide" id="rvSubmit">Submit review</button></div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#rvClose').onclick = close;
  $('#rvSubmit').onclick = async () => { try { await api('/api/reviews', { method: 'POST', body: { bookingId, overall: $('#rvOverall').value, accuracy: $('#rvAccuracy').value, communication: $('#rvCommunication').value, conditionRating: $('#rvCondition').value, comment: $('#rvComment').value.trim() } }); close(); toast('Review submitted. Thank you.'); viewBookings(); } catch (e) { toast(e.message, true); } };
}

/* ---------------- view: bookings ---------------- */
async function viewBookings() {
  const [d, fc] = await Promise.all([
    api('/api/bookings'),
    api('/api/fraud-cases').catch(() => ({ cases: [] }))
  ]);
  const caseByBooking = {};
  fc.cases.forEach(c => { caseByBooking[c.bookingId] = c; });
  const mine = d.bookings.filter(b => b.buyerId === me.id);
  const incoming = d.bookings.filter(b => b.sellerId === me.id);
  const caseLabels = { open: '🛡️ Case open', reviewing: '🛡️ Under review', confirmed: '⛔ Fraud confirmed', dismissed: 'Case dismissed', resolved: 'Resolved ✓' };
  const labels = { active: 'Booked ⏳', paid: '🔒 In escrow', delivered: '📦 Delivered', released: '✓ Paid out', confirmed: '✓ Completed', refunded: '↩ Refunded', refund_requested: '↩ Refund requested', refund_pending: '↩ Refund pending', expired: 'Expired · released', declined: 'Declined', cancelled: 'Cancelled' };
  const card = (b, side) => {
    const kase = caseByBooking[b.id];
    const payoutPending = b.payoutStatus && !['successful'].includes(b.payoutStatus) && !['released', 'confirmed'].includes(b.status);
    const payoutCopy = { queued: 'Payout queued', action_required: 'Payout setup needed', pending: 'Provider processing payout', otp: 'Provider approval required', manual_review: 'Payout under provider review', failed: 'Payout failed — admin review', reversed: 'Payout reversed — retry review', successful: 'Bank payout successful' }[b.payoutStatus];
    return `
    <div class="order-card">
      <img class="order-thumb" src="${(b.itemPhotos && b.itemPhotos[0]) || 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2296%22 height=%2276%22%3E%3Crect width=%2296%22 height=%2276%22 fill=%22%23eef1ec%22/%3E%3C/svg%3E'}" alt="">
      <div class="order-copy">
        <h3>${esc(b.itemTitle)}</h3>
        <p>${side === 'buyer' ? 'From ' + esc(b.seller ? b.seller.name : 'seller') : 'Booked by ' + esc(b.buyer ? b.buyer.name : 'buyer')} · ${timeAgo(b.createdAt)}</p>
        <div class="order-breakdown">
          <span>Price ${naira(b.price)}</span><span>Buyer fee ${naira(b.commission)}</span>${Number(b.paymentFee || 0) ? `<span>Paystack fee ${naira(b.paymentFee)}</span>` : ''}<span>Checkout ${naira(b.paymentAmount || b.total)}</span><span>Seller fee ${naira(b.sellerCommission)}</span>
          ${side === 'buyer' && b.buyerPurchaseNumber ? `<span>Purchase #${b.buyerPurchaseNumber}</span>` : ''}
          ${b.status === 'active' ? `<span>⏳ ${fmtRemaining(b.remaining)} to pay</span>` : ''}
          ${(b.status === 'paid' || b.status === 'delivered') ? `<span>🔒 escrow</span>` : ''}
          ${payoutCopy ? `<span>${esc(payoutCopy)}</span>` : ''}
          ${kase ? `<span class="vicx-flag ${kase.status === 'confirmed' ? 'danger' : 'warn'}">${caseLabels[kase.status] || esc(kase.status)}</span>` : ''}
          <button class="text-button" data-msgto="${esc(side === 'buyer' ? b.sellerId : b.buyerId)}" data-msgitem="${esc(b.itemId)}" style="margin-left:6px">💬 Chat</button>
        </div>
      </div>
      <div class="order-side">
        <span class="status-badge status-${esc(b.status === 'confirmed' ? 'released' : b.status)}"><i></i>${labels[b.status] || esc(b.status)}</span>
        ${side === 'buyer' && b.status === 'active' ? `
          ${settings.paystackEnabled
            ? `<button class="button button-primary button-small" data-paystack-booking="${esc(b.id)}">💳 Pay securely</button>`
            : `<button class="button button-primary button-small" data-bk="paid" data-id="${esc(b.id)}">✅ I have paid</button>`}
          <button class="button button-quiet button-small" data-bk="cancel" data-id="${esc(b.id)}">Cancel</button>` : ''}
        ${side === 'buyer' && b.status === 'overdue' ? `
          <button class="button button-danger button-small" data-bk="request_refund" data-id="${esc(b.id)}">↩ Request refund from admin</button>
          <p style="font-size:11px;color:var(--muted);margin-top:6px">24 hours have passed since you recorded payment and the item still shows as not delivered. The administrator will review and can refund your escrow.</p>` : ''}
        ${side === 'buyer' && (b.status === 'paid' || b.status === 'delivered') && !payoutPending ? `
          <button class="button button-primary button-small" data-release2="${esc(b.id)}" data-price="${b.price}" data-fee="${b.commission}" data-seller="${b.sellerReceives || (Number(b.price) - Number(b.sellerCommission || b.commission))}" data-seller-fee="${b.sellerCommission || b.commission}" data-total="${b.paymentAmount || b.total}" data-payment-fee="${b.paymentFee || 0}" data-title="${esc(b.itemTitle)}">✅ Confirm received</button>
          ${!kase ? `<button class="button button-danger button-small" data-report="${esc(b.id)}" data-itemtitle="${esc(b.itemTitle)}">⚠ Report</button>` : ''}` : payoutPending ? `<span class="status-badge status-active"><i></i>${esc(payoutCopy || 'Payout processing')}</span>` : ''}
        ${side === 'seller' && b.status === 'paid' ? `
          <div style="margin-top:8px">${b.deliveryDetails ? deliveryDetailsHtml(b) : deliveryFormHtml(b)}</div>
          <button class="button button-primary button-small" data-bk="delivered" data-id="${esc(b.id)}">📦 Mark delivered</button>` : ''}
        ${side === 'seller' && payoutPending ? `<div class="notice-card" style="margin-top:8px"><strong>💳 ${esc(payoutCopy || 'Payout processing')}</strong><p>The buyer confirmed receipt. Your bank payout is not complete until the provider confirms it. Check Wallet for setup or status details.</p></div>` : ''}
        ${side === 'seller' && b.status === 'active' ? `
          <button class="button button-danger button-small" data-bk="decline" data-id="${esc(b.id)}">Decline</button>` : ''}
        ${side === 'buyer' && ['released', 'confirmed'].includes(b.status) ? `<button class="button button-quiet button-small" data-review-booking="${esc(b.id)}" data-review-title="${esc(b.itemTitle)}">⭐ Review seller</button>` : ''}
      </div>
    </div>`;
  };
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>24-hour holds</span>
      <h1>Bookings</h1>
      <p>Every booking holds its item for 24 hours while payment is made. Unpaid bookings expire and the item is released automatically.</p>
    </div>
    <div class="section-heading"><div><span class="eyebrow"><i></i>Booked by me</span><h2>My bookings</h2></div></div>
    ${mine.length ? mine.map(b => card(b, 'buyer')).join('') : emptyState('🗓️', 'No bookings yet', 'When you book an item it appears here with its 24-hour payment countdown.')}
    <div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>Holds on my items</span><h2>Bookings for my items</h2></div></div>
    ${incoming.length ? incoming.map(b => card(b, 'seller')).join('') : emptyState('📥', 'No bookings on your items yet', 'When a student books your item, confirm their payment here; delivery and provider-confirmed payout complete the sale.')}
  </div>`;
  $$('[data-bk]').forEach(b => b.onclick = async () => {
    try {
      await api('/api/bookings/' + b.dataset.id, { method: 'PATCH', body: { action: b.dataset.bk } });
      toast({
        paid: 'Payment recorded — held safely in escrow. 🔒',
        delivered: 'Marked as delivered — waiting for the buyer to confirm.',
        decline: 'Booking declined. Item released.',
        cancel: 'Booking cancelled. Item released.',
        request_refund: 'Refund request sent to the administrator. ⏳'
      }[b.dataset.bk]);
      viewBookings();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-ddsubmit]').forEach(b => b.onclick = async () => {
    const id = b.dataset.ddsubmit;
    try {
      await api('/api/bookings/' + id, {
        method: 'PATCH',
        body: {
          action: 'provide_delivery_details',
          phone: $('#ddPhone-' + id).value,
          time: $('#ddTime-' + id).value,
          location: $('#ddLoc-' + id).value
        }
      });
      toast('Delivery details sent to the buyer. 📋');
      viewBookings();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-paystack-booking]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Opening Paystack…';
    try {
      const p = await api('/api/payments/initialize', { method: 'POST', body: { bookingId: b.dataset.paystackBooking } });
      window.location.href = p.authorizationUrl;
    } catch (e) { b.disabled = false; b.textContent = '💳 Pay securely'; toast(e.message, true); }
  });
  $$('[data-release2]').forEach(b => b.onclick = () => confirmRelease({ release: b.dataset.release2, price: b.dataset.price, fee: b.dataset.fee, seller: b.dataset.seller, sellerFee: b.dataset.sellerFee, total: b.dataset.total, paymentFee: b.dataset.paymentFee }, b.dataset.title));
  $$('[data-review-booking]').forEach(b => b.onclick = () => reviewBooking(b.dataset.reviewBooking, b.dataset.reviewTitle));
  $$('[data-report]').forEach(b => b.onclick = () => confirmReport(b.dataset.report, b.dataset.itemtitle));
  $$('[data-msgto]').forEach(b => b.onclick = () => nav('messages', b.dataset.msgto, 'item=' + b.dataset.msgitem));
}

/* ---------------- view: messages ---------------- */
async function viewMessages(r) {
  const d = await api('/api/messages/threads');
  const withId = r.arg || (d.threads[0] && d.threads[0].userId);
  const itemQ = r.query.get('item');
  let convo = null;
  if (withId) { try { convo = await api('/api/conversation?with=' + encodeURIComponent(withId) + (itemQ ? '&item=' + encodeURIComponent(itemQ) : '')); } catch (e) {} }
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Chat</span>
      <h1>Messages</h1>
      <p>Ask sellers about items, negotiate politely, and agree a safe meetup point on campus.</p>
    </div>
    <div class="messages-layout">
      <div class="thread-list">
        <div class="thread-head">💬 Conversations</div>
        ${d.threads.length ? d.threads.map(t => `
          <button class="thread-item ${withId === t.userId ? 'active' : ''}" data-thread="${esc(t.userId)}">
            ${avatarHtml({ name: t.name, avatar: t.avatar }, 'client-chat-avatar')}
            <span class="thread-item-copy">
              <strong>${esc(t.name)}</strong>
              <span>${esc(t.last.body)}</span>
            </span>
            ${t.unread ? '<span class="unread-dot"></span>' : ''}
            <time>${timeAgo(t.last.createdAt)}</time>
          </button>`).join('') : '<div style="padding:18px 16px;color:var(--muted);font-size:12px">No conversations yet. Open any item and tap “Message seller”.</div>'}
      </div>
      <div class="chat-pane" id="chatPane">
        ${convo ? `
          <div class="chat-head">
            ${avatarHtml(convo.user, 'client-chat-avatar large')}
            <div>
              <h3>${esc(convo.user.name)}</h3>
              <p>Member since ${new Date(convo.user.createdAt).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}</p>
            </div>
          </div>
          <div class="chat-scroll" id="chatScroll"></div>
          <form class="chat-composer" id="chatForm">
            <input id="chatInput" type="text" maxlength="800" placeholder="Type a message…" autocomplete="off">
            <button class="button button-primary" type="submit">Send</button>
          </form>` : emptyState('👋', 'Pick a conversation', 'Select a chat on the left, or message a seller from any item page.')}
      </div>
    </div>
  </div>`;
  $$('[data-thread]').forEach(b => b.onclick = () => nav('messages', b.dataset.thread));

  if (!convo) return;
  const scroll = $('#chatScroll');
  const itemCache = {};
  async function chipTitle(itemId) {
    if (!itemId) return null;
    if (itemCache[itemId] !== undefined) return itemCache[itemId];
    try {
      const dd = await api('/api/items/' + itemId);
      itemCache[itemId] = dd.item.status === 'sold' ? 'Re: ' + dd.item.title + ' (sold)' : 'Re: ' + dd.item.title;
    } catch (e) { itemCache[itemId] = null; }
    return itemCache[itemId];
  }
  async function renderMsgs(msgs) {
    const htmls = await Promise.all(msgs.map(async m => {
      const chip = m.itemId ? await chipTitle(m.itemId) : null;
      return `<div class="bubble ${m.fromId === me.id ? 'me' : 'them'}">${chip ? `<a class="item-chip" href="#/item/${esc(m.itemId)}">${esc(chip)}</a><br>` : ''}${esc(m.body)}<time>${clockTime(m.createdAt)}</time></div>`;
    }));
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    scroll.innerHTML = htmls.join('') || '<div style="color:var(--muted);font-size:12px;text-align:center;margin:auto">Say hello 👋</div>';
    if (nearBottom) scroll.scrollTop = scroll.scrollHeight;
  }
  await renderMsgs(convo.messages);
  scroll.scrollTop = scroll.scrollHeight;
  $('#chatForm').onsubmit = async e => {
    e.preventDefault();
    const inp = $('#chatInput');
    const body = inp.value.trim();
    if (!body) return;
    inp.value = '';
    try {
      await api('/api/messages', { method: 'POST', body: { toId: withId, itemId: itemQ || null, body } });
      const dd = await api('/api/conversation?with=' + encodeURIComponent(withId));
      await renderMsgs(dd.messages);
      scroll.scrollTop = scroll.scrollHeight;
    } catch (err) { toast(err.message, true); }
  };
  chatPoll = setInterval(async () => {
    try {
      const dd = await api('/api/conversation?with=' + encodeURIComponent(withId));
      await renderMsgs(dd.messages);
    } catch (e) {}
  }, 4000);
}

/* ---------------- view: wallet ---------------- */
async function viewWallet() {
  const [d, bankDirectory] = await Promise.all([
    api('/api/wallet'),
    api('/api/payout-banks').catch(() => ({ banks: [] }))
  ]);
  // Keep the wallet screen safe if an older server response is cached.
  d.balance = Number(d.balance || 0);
  d.ledger = Array.isArray(d.ledger) ? d.ledger : [];
  d.withdrawals = Array.isArray(d.withdrawals) ? d.withdrawals : [];
  d.payouts = Array.isArray(d.payouts) ? d.payouts : [];
  d.escrowHeldBookings = Array.isArray(d.escrowHeldBookings) ? d.escrowHeldBookings : [];
  d.escrowIncoming = Number(d.escrowIncoming || 0);
  const payoutAccount = d.payoutAccount || null;
  const bankOptions = Array.isArray(bankDirectory.banks) ? bankDirectory.banks : [];
  const LED = {
    escrow_release: ['🔒 Escrow released', 'ok'], escrow_refund: ['↩ Escrow refunded', 'ok'],
    withdrawal_requested: ['🏧 Withdrawal requested', 'muted'], withdrawal_denied: ['↩ Withdrawal denied — returned', 'muted']
  };
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Escrow wallet</span>
      <h1>My wallet</h1>
      <p>Legacy wallet credits and normalized provider payout requests are shown here. A buyer confirmation alone is not proof of a bank credit; only provider-confirmed payout status completes a normalized sale.</p>
    </div>
    <div class="wallet-grid">
      <div class="wallet-card">
        <h2>💰 Available balance</h2>
        <p class="wallet-sub">Ready to withdraw</p>
        <div class="wallet-amount">${naira(d.balance)}</div>
        <form id="wdForm" style="margin-top:13px">
          <div class="form-field">
            <label for="wdAmt">Withdraw amount (min ₦500)</label>
            <div class="price-input"><span>₦</span><input id="wdAmt" type="number" min="500" max="${Math.max(0, Math.floor(Number(d.balance) || 0))}" step="1" placeholder="5000"></div>
            <small>Available to withdraw: ${naira(d.balance)}. You can withdraw the full available balance.</small>
          </div>
          <div class="form-actions" style="justify-content:space-between">
            <button class="button button-quiet button-small" type="button" id="wdAll" ${d.balance < 500 ? 'disabled' : ''}>Withdraw full balance</button>
            <button class="button button-primary" type="submit" ${d.balance < 500 ? 'disabled' : ''}>🏧 Request withdrawal</button>
          </div>
        </form>
      </div>
      <div class="wallet-card">
        <h2>🔒 Held in escrow</h2>
        <p class="wallet-sub">From your items awaiting buyer confirmation</p>
        <div class="wallet-amount">${naira(d.escrowIncoming)}</div>
        ${d.escrowHeldBookings.length ? `<div style="margin-top:10px">${d.escrowHeldBookings.map(b => `
          <div class="escrow-line"><span>${esc(b.title)}</span><b>${naira(b.price)}</b></div>`).join('')}</div>` : '<p class="wallet-sub" style="margin-top:10px">No items in escrow right now.</p>'}
      </div>
    </div>
    ${d.payoutMigrationApplied ? `<div class="form-card" style="max-width:none;margin-top:18px">
      <span class="eyebrow"><i></i>Bank payout setup</span>
      <h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0 8px">Where should CRI send seller payouts?</h2>
      <p class="muted">Paystack verifies the account before it can receive a payout. CRI stores only the recipient code, account name and last four digits — never the full account number.</p>
      ${payoutAccount ? `<div class="notice-card" style="margin:12px 0"><strong>Verified recipient</strong><p>${esc(payoutAccount.accountName || 'Account')} · ${esc(payoutAccount.bankName || payoutAccount.bankCode || 'Bank')} · account ending ${esc(payoutAccount.accountNumberLast4 || '—')}</p></div>` : ''}
      <form id="payoutAccountForm"><div class="form-grid"><div class="form-field"><label for="paBank">Bank</label><select id="paBank" required><option value="">Choose bank</option>${bankOptions.map(bank => `<option value="${esc(bank.code)}" data-bank-name="${esc(bank.name)}" ${payoutAccount && payoutAccount.bankCode === bank.code ? 'selected' : ''}>${esc(bank.name)}</option>`).join('')}</select>${!bankOptions.length ? '<small>Bank list is unavailable until the server has a Paystack key.</small>' : ''}</div><div class="form-field"><label for="paAccount">Account number</label><input id="paAccount" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" placeholder="10-digit account number" required></div><div class="form-actions full-field"><button class="button button-primary" type="submit" ${bankOptions.length ? '' : 'disabled'}>${payoutAccount ? 'Replace verified account' : 'Verify bank account'}</button></div></div></form>
    </div>` : '<div class="notice-card" style="margin-top:18px"><strong>Bank payout setup is pending</strong><p>The additive payout migration must be applied before this account can receive a provider-confirmed bank payout. Existing wallet records remain unchanged.</p></div>'}
    ${d.payouts.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>Escrow payout requests</span><h2>Bank payout status</h2></div></div>
    <table class="admin-table" style="margin-bottom:8px"><thead><tr><th>Requested</th><th>Amount</th><th>Status</th><th>Reference</th></tr></thead><tbody>${d.payouts.map(p => `<tr><td>${timeAgo(p.requestedAt || p.createdAt)}</td><td><b>${naira(p.amount)}</b></td><td><span class="status-badge ${p.status === 'successful' ? 'status-confirmed' : ['failed','reversed'].includes(p.status) ? 'status-declined' : 'status-active'}"><i></i>${esc(p.status)}</span>${p.failureMessage ? `<br><small style="color:var(--muted)">${esc(p.failureMessage)}</small>` : ''}</td><td><code>${esc(p.reference || '—')}</code></td></tr>`).join('')}</tbody></table>` : ''}
    ${d.withdrawals.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>Legacy wallet withdrawals</span><h2>My withdrawals</h2></div></div>
    <table class="admin-table" style="margin-bottom:8px">
      <thead><tr><th>Requested</th><th>Amount</th><th>Status</th></tr></thead>
      <tbody>${d.withdrawals.map(w => `<tr>
        <td>${timeAgo(w.requestedAt)}</td><td><b>${naira(w.amount)}</b></td>
        <td><span class="status-badge ${w.status === 'paid' ? 'status-confirmed' : w.status === 'pending' ? 'status-active' : 'status-declined'}"><i></i>${w.status === 'paid' ? 'Paid ✓' : w.status === 'pending' ? 'Processing' : 'Denied'}</span></td>
      </tr>`).join('')}</tbody>
    </table>` : ''}
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>History</span><h2>Wallet activity</h2></div></div>
    ${d.ledger.length ? `
    <table class="admin-table">
      <thead><tr><th>When</th><th>Entry</th><th>Amount</th></tr></thead>
      <tbody>${d.ledger.map(l => `<tr>
        <td>${timeAgo(l.createdAt || l.at)}</td>
        <td>${(LED[l.type] || [esc(l.type)])[0]}${l.note ? `<br><small style="color:var(--muted)">${esc(l.note)}</small>` : ''}</td>
        <td style="color:${l.amount >= 0 ? '#2f7a45' : '#a84436'};font-weight:800">${l.amount >= 0 ? '+' : ''}${naira(l.amount)}</td>
      </tr>`).join('')}</tbody>
    </table>` : emptyState('👛', 'No wallet activity yet', 'Provider-confirmed earnings or legacy wallet entries appear here with their audit state.')}
  </div>`;
  const payoutForm = $('#payoutAccountForm');
  if (payoutForm) payoutForm.onsubmit = async e => {
    e.preventDefault();
    const bank = $('#paBank');
    const selected = bank && bank.options[bank.selectedIndex];
    try {
      await api('/api/payout-account', { method: 'POST', body: { bankCode: bank.value, bankName: selected ? selected.dataset.bankName || selected.textContent : '', accountNumber: $('#paAccount').value.trim() } });
      toast('Bank account verified. Future payout requests will use this recipient.');
      viewWallet();
    } catch (err) { toast(err.message, true); }
  };
  const wdAll = $('#wdAll');
  if (wdAll) wdAll.onclick = () => { $('#wdAmt').value = String(Math.floor(Number(d.balance) || 0)); };
  $('#wdForm').onsubmit = async e => {
    e.preventDefault();
    const amount = Number($('#wdAmt').value);
    try {
      await api('/api/wallet/withdraw', { method: 'POST', body: { amount } });
      toast('Withdrawal requested — the administrator will pay out ' + naira(amount) + '.');
      viewWallet();
    } catch (err) { toast(err.message, true); }
  };
}

/* ---------------- Free Corner ---------------- */
function expressFreeInterest(it) {
  if (!me) return openAuth('signin');
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="fiClose" aria-label="Close">×</button><span class="eyebrow"><i></i>Free Corner</span><h2>Express interest</h2><p class="modal-intro">Tell the giver why this item would help. Do not share a home address.</p><div class="form-field"><label for="fiMessage">Message (optional)</label><textarea id="fiMessage" maxlength="500" placeholder="e.g. I can collect at the faculty car park after lectures."></textarea></div><button class="button button-primary button-wide" id="fiSubmit">Send interest</button></div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#fiClose').onclick = close;
  $('#fiSubmit').onclick = async () => { const btn = $('#fiSubmit'); btn.disabled = true; try { await api('/api/free-interests', { method: 'POST', body: { itemId: it.id, message: $('#fiMessage').value.trim() } }); close(); toast('Interest sent to the giver. 🎁'); route(); } catch (e) { btn.disabled = false; toast(e.message, true); } };
}
async function viewFreeCorner() {
  const q = new URLSearchParams({ search: '', state: 'All', institution: 'All' });
  const d = await api('/api/free-corner?' + q.toString());
  $('#screen').innerHTML = `<div class="page-shell"><div class="page-intro" style="display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap"><div><span class="eyebrow"><i></i>Give, receive, re-use</span><h1>Free Corner</h1><p>Usable items given away by students. No listing fee, no buyer commission and no seller commission. Agree collection at a safe public campus location.</p></div>${me ? '<button class="button button-primary" data-nav="sell">＋ Give an item</button>' : '<button class="button button-primary" id="freeJoin">Join to express interest</button>'}</div><div class="notice-card" style="margin-bottom:20px"><strong>Safety first</strong><p>Only share broad campus locations. The giver chooses a recipient through the interest workflow; never publish a room number or residential address.</p></div><div class="item-grid" id="freeGrid">${d.items.map(itemCardHtml).join('') || emptyState('🎁', 'No giveaways yet', 'When a student lists a Free Corner item, it will appear here.')}</div></div>`;
  const join = $('#freeJoin'); if (join) join.onclick = () => openAuth('signup');
  bindCards();
}

/* ---------------- I Need It ---------------- */
function respondToNeed(request) {
  if (!me) return openAuth('signin');
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="nrClose" aria-label="Close">×</button><span class="eyebrow"><i></i>I Need It</span><h2>Respond to this request</h2><p class="modal-intro">${esc(request.title)} · budget up to ${naira(request.maxBudget)}</p><div class="form-field"><label for="nrMessage">Your response</label><textarea id="nrMessage" maxlength="600" placeholder="Describe what you have and suggest a safe public campus meetup."></textarea></div><button class="button button-primary button-wide" id="nrSubmit">Send response</button></div></div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#nrClose').onclick = close;
  $('#nrSubmit').onclick = async () => { const btn = $('#nrSubmit'); btn.disabled = true; try { await api('/api/need-requests/' + request.id + '/responses', { method: 'POST', body: { message: $('#nrMessage').value.trim() } }); close(); toast('Response sent. The requester has been notified.'); } catch (e) { btn.disabled = false; toast(e.message, true); } };
}
async function viewNeedIt() {
  const d = await api('/api/need-requests');
  const own = me ? await api('/api/need-requests?mine=1').catch(() => ({ requests: [] })) : { requests: [] };
  const requestCard = r => `<div class="request-card"><div><span class="condition-badge">${esc(r.institution || r.state || 'Nationwide')}</span><h3>${esc(r.title)}</h3><p>${esc(r.description || 'No extra details.')}</p><div class="item-meta"><span class="meta-chip">Budget up to ${naira(r.maxBudget)}</span>${r.campus ? `<span class="meta-chip">📍 ${esc(r.campus)}</span>` : ''}${r.preferredLocation ? `<span class="meta-chip">Meetup: ${esc(r.preferredLocation)}</span>` : ''}<span class="meta-chip">Expires ${new Date(r.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span></div><small style="color:var(--muted)">Requested by ${esc(r.requester?.name || 'student')} · ${timeAgo(r.createdAt)}</small></div>${me && r.requesterId !== me.id ? '<button class="button button-primary button-small" data-need-response="' + esc(r.id) + '">I can help</button>' : ''}</div>`;
  $('#screen').innerHTML = `<div class="page-shell"><div class="page-intro"><span class="eyebrow"><i></i>Wanted on campus</span><h1>I Need It</h1><p>Post a request with a budget and broad location. Sellers can respond; use messages and escrow for any eventual sale.</p></div>${me ? `<form class="form-card" id="needForm" style="max-width:none;margin-bottom:26px"><div class="form-grid"><div class="form-field"><label for="needTitle">What do you need?</label><input id="needTitle" maxlength="100" placeholder="e.g. 200L engineering textbook" required></div><div class="form-field"><label for="needBudget">Maximum budget (₦)</label><input id="needBudget" type="number" min="0" step="50" placeholder="15000" required></div><div class="form-field full-field"><label for="needDesc">Details</label><textarea id="needDesc" maxlength="800" placeholder="Mention preferred condition, edition, size or other useful details."></textarea></div>${locationFields('need', {}, true)}<div class="form-actions full-field"><button class="button button-primary" type="submit">Post I Need It request</button></div></div></form>` : `<div class="notice-card" style="margin-bottom:22px"><strong>Want to request something?</strong><p>Create a free account to post a budgeted request and receive seller responses.</p><button class="button button-primary" id="needJoin">Join the market</button></div>`}<div class="section-heading"><div><span class="eyebrow"><i></i>Open requests</span><h2>Students looking for items</h2></div></div><div class="request-list">${d.requests.map(requestCard).join('') || emptyState('🔎', 'No open requests yet', 'Post the first request and help another student find what they need.')}</div>${own.requests.length ? `<div class="section-heading" style="margin-top:32px"><div><span class="eyebrow"><i></i>Your posts</span><h2>My I Need It requests</h2></div></div><div class="request-list">${own.requests.map(requestCard).join('')}</div>` : ''}</div>`;
  const join = $('#needJoin'); if (join) join.onclick = () => openAuth('signup');
  if (me) {
    bindLocationFields('need');
    $('#needForm').onsubmit = async e => { e.preventDefault(); try { await api('/api/need-requests', { method: 'POST', body: { title: $('#needTitle').value.trim(), maxBudget: Number($('#needBudget').value), description: $('#needDesc').value.trim(), state: $('#needState').value, institution: selectedInstitution('need'), campus: $('#needCampus').value, preferredLocation: $('#needLocation').value.trim() } }); toast('Request posted. Sellers can now respond.'); route(); } catch (err) { if (err.status === 401) { me = null; isAdmin = false; renderNav(); toast('Please sign in to post an I Need It request.', true); openAuth('signin'); } else toast(err.message, true); } };
  }
  $$('[data-need-response]').forEach(b => { const r = d.requests.find(x => x.id === b.dataset.needResponse); b.onclick = () => respondToNeed(r); });
}

/* ---------------- CRI Campus Rewards ---------------- */
async function viewRewards() {
  const d = await api('/api/rewards');
  const code = d.referralCode || 'Your code appears after registration';
  const shareText = `Join me on CRI Campus Thrift Hub, the nationwide Nigerian student marketplace. Use my referral code ${code}.`;
  $('#screen').innerHTML = `<div class="page-shell"><div class="page-intro"><span class="eyebrow"><i></i>CRI Campus Rewards</span><h1>Earn points for useful growth</h1><p>Share the hub with classmates, keep activity honest and redeem administrator-configured rewards. Referral and redemption events are recorded for fraud prevention.</p></div><div class="rewards-hero"><div><span class="eyebrow"><i></i>Your points</span><div class="rewards-points">${Number(d.pointsBalance || 0).toLocaleString()}</div><p>Points balance</p></div><div class="referral-code"><small>Your referral code</small><b>${esc(code)}</b><button class="button button-quiet button-small" id="copyReferral">Copy / share</button></div></div><div class="share-row"><button class="button button-primary" id="shareWhatsApp">WhatsApp</button><button class="button button-quiet" id="shareTelegram">Telegram</button><button class="button button-quiet" id="shareFacebook">Facebook</button></div><div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>Redeem</span><h2>Reward catalogue</h2><p>Rewards are fulfilled by CRI after administrator review.</p></div></div><div class="reward-grid">${(d.catalog || []).map(r => `<div class="reward-card"><span class="stat-icon">⭐</span><h3>${esc(r.name)}</h3><p>${esc(r.description)}</p><b>${Number(r.pointsCost).toLocaleString()} points</b><button class="button button-primary button-small" data-redeem="${esc(r.id)}" ${Number(d.pointsBalance || 0) < Number(r.pointsCost) ? 'disabled' : ''}>Redeem</button></div>`).join('') || emptyState('⭐', 'No rewards configured', 'An administrator can add rewards to the catalogue.')}</div><div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>History</span><h2>Points ledger</h2></div></div>${(d.ledger || []).length ? `<table class="admin-table"><thead><tr><th>When</th><th>Activity</th><th>Points</th></tr></thead><tbody>${d.ledger.map(x => `<tr><td>${timeAgo(x.createdAt)}</td><td>${esc(x.note || x.type)}</td><td style="font-weight:800;color:${x.points >= 0 ? '#2f7a45' : '#a84436'}">${x.points >= 0 ? '+' : ''}${x.points}</td></tr>`).join('')}</tbody></table>` : emptyState('🧾', 'No points activity yet', 'Invite classmates or complete eligible activity to begin building a ledger.')}</div>`;
  $('#copyReferral').onclick = () => shareUrl(shareText, location.origin + '/#/?ref=' + encodeURIComponent(code));
  $('#shareWhatsApp').onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent(shareText + ' ' + location.origin + '/#/?ref=' + encodeURIComponent(code)), '_blank', 'noopener');
  $('#shareTelegram').onclick = () => window.open('https://t.me/share/url?url=' + encodeURIComponent(location.origin + '/#/?ref=' + encodeURIComponent(code)) + '&text=' + encodeURIComponent(shareText), '_blank', 'noopener');
  $('#shareFacebook').onclick = () => window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(location.origin + '/#/?ref=' + encodeURIComponent(code)), '_blank', 'noopener');
  $$('[data-redeem]').forEach(b => b.onclick = async () => { if (!confirm('Redeem this reward? Points will be reserved and the request will go to the CRI administrator.')) return; try { const r = await api('/api/rewards/redeem', { method: 'POST', body: { rewardId: b.dataset.redeem } }); toast('Redemption submitted. Remaining points: ' + r.pointsBalance); viewRewards(); } catch (e) { toast(e.message, true); } });
}

/* ---------------- Campus ambassadors ---------------- */
async function viewAmbassador() {
  const d = await api('/api/ambassador');
  const a = d.ambassador;
  $('#screen').innerHTML = `<div class="page-shell"><div class="page-intro"><span class="eyebrow"><i></i>Campus leadership</span><h1>Campus ambassador</h1><p>Apply to represent CRI Campus Thrift Hub at your institution. Applications, referrals, targets and rewards are reviewed by CRI administrators.</p></div>${a ? `<div class="ambassador-card"><div><span class="eyebrow"><i></i>${esc(a.status)}</span><h2>${esc(a.institution)}</h2><p>${esc(a.campus)} · Ambassador code <b>${esc(a.code)}</b></p><p>${esc(a.notes || 'No administrator note yet.')}</p></div><div class="rewards-points">${d.events.length}<small>tracked referral events</small></div></div><div class="notice-card" style="margin-top:18px"><strong>What happens next?</strong><p>An administrator can activate, suspend or set a monthly target for your campus role. Never promise rewards outside the configured CRI catalogue.</p></div><table class="admin-table" style="margin-top:20px"><thead><tr><th>Event</th><th>Points</th><th>When</th></tr></thead><tbody>${d.events.map(e => `<tr><td>${esc(e.event)}</td><td>${e.points}</td><td>${timeAgo(e.createdAt)}</td></tr>`).join('') || '<tr><td colspan="3">No tracked events yet.</td></tr>'}</tbody></table>` : `<form class="form-card" id="ambassadorForm" style="max-width:none"><div class="form-grid"><div class="form-field"><label for="ambInstitution">Institution</label><select id="ambInstitution"><option value="">Choose institution</option>${institutionOpts(me.institution || '', false, me.state || '')}</select></div><div class="form-field full-field" id="ambInstitutionOtherWrap" style="display:${me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? '' : 'none'}"><label for="ambInstitutionOther">Institution name</label><input id="ambInstitutionOther" maxlength="160" value="${esc(me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? me.institution : '')}" placeholder="Enter recognised tertiary institution"></div><div class="form-field"><label for="ambCampus">Campus</label><select id="ambCampus"><option value="">Choose campus</option>${campusOpts(me.campus || '', me.institution || '', false)}</select></div><div class="form-field full-field"><label for="ambNotes">Why would you be a good ambassador?</label><textarea id="ambNotes" maxlength="500" placeholder="Tell CRI about your campus reach and interests."></textarea></div><div class="form-actions full-field"><button class="button button-primary" type="submit">Submit application</button></div></div></form>`}</div>`;
  if (!a) { const inst = $('#ambInstitution'); const campus = $('#ambCampus'); inst.onchange = () => { campus.innerHTML = '<option value="">Choose campus</option>' + campusOpts('', inst.value, false); const other = $('#ambInstitutionOtherWrap'); if (other) other.style.display = inst.value === '__other__' ? '' : 'none'; }; $('#ambassadorForm').onsubmit = async e => { e.preventDefault(); try { await api('/api/ambassador', { method: 'POST', body: { institution: selectedInstitution('amb'), campus: campus.value, notes: $('#ambNotes').value.trim() } }); toast('Ambassador application submitted.'); viewAmbassador(); } catch (err) { toast(err.message, true); } }; }
}

/* ---------------- view: account ---------------- */
async function viewAccount() {
  const d = await api('/api/items?mine=1&includeSold=1');
  const items = d.items || [];
  const sold = items.filter(i => i.status === 'sold').length;
  const orders = await api('/api/bookings').catch(() => ({ bookings: [] }));
  const bought = orders.bookings.filter(b => b.buyerId === me.id && b.status === 'confirmed').length;
  const pushState = await api('/api/push/status').catch(() => ({ enabled: false, migrationApplied: false, subscribed: false }));
  const localPushSubscription = await localPhonePushSubscription();
  const phonePushEnabled = !!(pushState.subscribed && localPushSubscription);
  const np = clientNotificationPreferences();
  const browserPermission = typeof Notification === 'undefined' ? 'not supported' : Notification.permission;
  const phonePushSupport = phonePushSupported();
  const phonePushMessage = !phonePushSupport
    ? 'This browser does not support Web Push. On iPhone, add CRI to the Home Screen and open the installed app first.'
    : !pushState.enabled
      ? 'The CRI server has not finished configuring phone notifications yet.'
      : !pushState.migrationApplied
        ? 'Phone notifications need the latest CRI database migration before they can be enabled.'
        : phonePushEnabled
          ? 'This phone is connected. CRI can show eligible alerts on the lock screen even when the app is closed.'
          : 'Enable this phone to receive eligible CRI alerts on the lock screen and in the phone notification centre.';
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="profile-hero">
      ${avatarHtml(me, 'agent-avatar agent-avatar-large')}
      <div>
        <span class="eyebrow"><i></i>${isAdmin ? 'Administrator' : 'Student trader'}</span>
        <h1>${esc(me.name)}</h1>
        <p>${esc(me.email)}${me.phone ? ' · ' + esc(me.phone) : ''} · Joined ${new Date(me.createdAt).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</p>
      </div>
      <div class="profile-stats">
        <div class="profile-stat"><b>${items.length}</b><span>listed</span></div>
        <div class="profile-stat"><b>${sold}</b><span>sold</span></div>
        <div class="profile-stat"><b>${bought}</b><span>bought</span></div>
      </div>
    </div>
    <div class="account-shortcuts"><button class="button button-quiet" data-nav="rewards">⭐ Campus Rewards · ${Number(me.pointsBalance || 0)} points</button><button class="button button-accent" id="accountInvite">🤝 Invite someone to join</button><button class="button button-quiet" id="ambassadorLink">🎓 Apply as campus ambassador</button></div>
    <div class="accordion">
      <details open>
        <summary>✏️ Edit profile</summary>
        <div class="accordion-body">
          <form class="form-card" id="profileForm" style="box-shadow:none;max-width:none">
            <div class="form-grid">
              <div class="form-field">
                <label for="pfName">Full name</label>
                <input id="pfName" type="text" maxlength="60" value="${esc(me.name)}" required>
              </div>
              <div class="form-field">
                <label for="pfPhone">Phone / WhatsApp</label>
                <input id="pfPhone" type="text" maxlength="25" value="${esc(me.phone || '')}" placeholder="080…">
              </div>
              <div class="form-field"><label for="pfState">State</label><select id="pfState"><option value="">Choose state</option>${stateOpts(me.state || '', false)}</select></div>
              <div class="form-field"><label for="pfInstitution">Institution</label><select id="pfInstitution"><option value="">Choose institution</option>${institutionOpts(me.institution || '', false, me.state || '')}</select></div>
              <div class="form-field full-field" id="pfInstitutionOtherWrap" style="display:${me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? '' : 'none'}"><label for="pfInstitutionOther">Institution name</label><input id="pfInstitutionOther" maxlength="160" value="${esc(me.institution && !(directory.institutions || []).some(x => x.name === me.institution) ? me.institution : '')}" placeholder="Enter recognised tertiary institution"></div>
              <div class="form-field"><label for="pfCampus">Campus</label><select id="pfCampus"><option value="">Choose campus</option>${campusOpts(me.campus || '', me.institution || '', false)}</select></div>
              <div class="form-field full-field"><label for="pfLocation">Preferred public meetup location</label><input id="pfLocation" maxlength="200" value="${esc(me.preferredLocation || '')}" placeholder="e.g. faculty car park, school gate"><small>Broad campus landmark only; never a precise residential address.</small></div>
              <div class="form-field full-field">
                <label for="pfBio">Short bio</label>
                <textarea id="pfBio" maxlength="300" placeholder="e.g. 300L Engineering. I sell textbooks and gadgets.">${esc(me.bio || '')}</textarea>
              </div>
              <div class="form-field full-field">
                <label>Profile photo</label>
                <button type="button" class="button button-quiet" id="pfAvatarBtn">📷 Upload new photo</button>
                <small>Shown next to your listings and messages.</small>
              </div>
            </div>
            <div class="form-actions"><button class="button button-primary" type="submit">Save profile</button></div>
          </form>
        </div>
      </details>
      <details class="account-more">
        <summary><span class="account-more-label"><span class="account-more-kebab" aria-hidden="true">•••</span> More account settings</span></summary>
        <div class="account-more-body">
      <details>
        <summary>🔑 Change password</summary>
        <div class="accordion-body">
          <form class="form-card" id="passForm" style="box-shadow:none;max-width:none">
            <div class="form-grid">
              <div class="form-field"><label for="cpOld">Current password</label><input id="cpOld" type="password" autocomplete="current-password" required></div>
              <div class="form-field"><label for="cpNew">New password</label><input id="cpNew" type="password" autocomplete="new-password" minlength="6" required></div>
            </div>
            <div class="form-actions"><button class="button button-primary" type="submit">Update password</button></div>
          </form>
        </div>
      </details>
      <details>
        <summary>🎨 Appearance</summary>
        <div class="accordion-body" style="display:flex;gap:9px;padding-top:17px">
          <button class="button ${document.documentElement.getAttribute('data-theme') === 'light' ? 'button-primary' : 'button-quiet'}" data-settheme="light">☀️ Light</button>
          <button class="button ${document.documentElement.getAttribute('data-theme') === 'dark' ? 'button-primary' : 'button-quiet'}" data-settheme="dark">🌙 Dark</button>
        </div>
      </details>
      <details>
        <summary>🔔 Notification preferences</summary>
        <div class="accordion-body">
          <p class="muted" style="margin:0 0 13px">New market items, bookings, payments and messages arrive immediately in your notification centre. App tips and announcements are grouped to no more than once every two days; browser summaries are optional and limited to one quiet reminder every five minutes.</p>
          <div class="notice-card" style="margin:0 0 14px;background:#eef7f1;border-color:#c7decf">
            <strong>📱 Phone lock-screen notifications</strong>
            <p>${esc(phonePushMessage)} These are standard Web Push alerts, like other apps in your phone notification centre. You choose the categories below; CRI does not send WhatsApp or Facebook messages.</p>
            <div style="display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin-top:9px"><button type="button" class="button ${phonePushEnabled ? 'button-quiet' : 'button-primary'}" id="npPushButton" ${!phonePushSupport || (!pushState.enabled || !pushState.migrationApplied) ? 'disabled' : ''}>${phonePushEnabled ? 'Turn off on this phone' : phonePushStateLabel(phonePushEnabled, pushState, phonePushSupport)}</button>${phonePushEnabled ? '<button type="button" class="button button-quiet" id="npPushTest">Send a test alert</button>' : ''}<small style="color:var(--muted)">Permission: ${esc(browserPermission)}</small></div>
          </div>
          <form id="notificationPrefsForm" class="notification-preferences-form">
            <label class="checkbox-line"><input type="checkbox" id="npMessages" ${np.messages ? 'checked' : ''}> <span><b>Messages</b><small>When someone sends you a message.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npTransactions" ${np.transactions ? 'checked' : ''}> <span><b>Bookings and payments</b><small>Bookings, escrow, delivery, payouts and refunds.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npOffers" ${np.offers ? 'checked' : ''}> <span><b>Offers</b><small>Offers and negotiations on your listings.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npNewItems" ${np.newItems ? 'checked' : ''}> <span><b>Nearby new items</b><small>Only matching your state, institution or campus; repeated uploads are grouped.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npFreeCorner" ${np.freeCorner ? 'checked' : ''}> <span><b>Free Corner</b><small>Giveaway interest and collection updates.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npNeeds" ${np.needs ? 'checked' : ''}> <span><b>I Need It</b><small>Responses to requests you make or answer.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npRewards" ${np.rewards ? 'checked' : ''}> <span><b>Rewards and community</b><small>Referral, reviews and ambassador updates.</small></span></label>
            <label class="checkbox-line"><input type="checkbox" id="npAppUpdates" ${np.appUpdates ? 'checked' : ''}> <span><b>App updates and tips</b><small>Important CRI announcements, feature updates and safety reminders.</small></span></label>
            <div class="notification-quiet-row"><label for="npQuietStart">Quiet browser hours</label><input id="npQuietStart" type="time" value="${esc(np.quietStart)}"><span>to</span><input id="npQuietEnd" type="time" value="${esc(np.quietEnd)}"></div>
            <label class="checkbox-line"><input type="checkbox" id="npBrowser" ${np.browser ? 'checked' : ''}> <span><b>Quiet browser summaries</b><small>Optional; only while CRI is open or installed, and never during quiet hours. Current permission: ${esc(browserPermission)}.</small></span></label>
            <div class="form-actions"><button class="button button-primary" type="submit">Save notification settings</button><button class="button button-quiet" type="button" id="npPermission">Allow browser alerts</button></div>
          </form>
        </div>
      </details>
      <details>
        <summary>📍 Location &amp; safety</summary>
        <div class="accordion-body" style="padding-top:17px">
          <div class="notice-card" style="margin:0 0 13px"><strong>📍 Precise location</strong><p>Sharing your location helps the authorities recover money if a fraudster ever takes it. Admins only; fraud investigations only — see the Terms &amp; Conditions.</p></div>
          <div id="locBox" style="margin-bottom:13px"></div>
          <button class="button button-quiet" id="locBtn">📍 ${me.location ? 'Update my location' : 'Share my location'}</button>
        </div>
      </details>
      <details>
        <summary>🛡️ VICX — your tracked data</summary>
        <div class="accordion-body" id="vicxSelf" style="padding-top:17px">
          <div class="notice-card" style="margin:0 0 14px"><strong>What is this?</strong><p>Under the Terms &amp; Conditions you agreed to, the VICX anti-fraud system records your phone number, IP address, device and sign-in history to protect the market against fraud. This is everything it currently holds about you — nothing more.</p></div>
          <div id="vicxSelfData"><p style="color:var(--muted);font-size:12px;margin:6px 0">Loading your VICX record…</p></div>
        </div>
      </details>
      <details>
        <summary>🚪 Sign out</summary>
        <div class="accordion-body" style="padding-top:17px">
          <button class="button button-danger" id="signoutBtn">Sign out of CRI Campus Thrift Hub</button>
        </div>
      </details>
      <details>
        <summary>🗑️ Delete my account</summary>
        <div class="accordion-body" style="padding-top:17px">
          <div class="notice-card" style="background:#fff0ed;border-color:#f0c3b9;color:#a84436;margin:0 0 13px">
            <strong>⚠️ Think carefully before deleting</strong>
            <p style="color:#a84436">Your listings and ongoing bookings will be removed. However, under the Terms &amp; Conditions (v3.0) you agreed to, <b>VICX records — your phone number, IP addresses, devices and activity history — are retained</b> for fraud tracking, and cannot be erased by deleting your account.</p>
          </div>
          <form class="form-card" id="deleteForm" style="box-shadow:none;max-width:none">
            <div class="form-field">
              <label for="delPass">Confirm with your password</label>
              <input id="delPass" type="password" autocomplete="current-password" required>
            </div>
            <div class="form-actions" style="justify-content:flex-start">
              <button class="button button-danger" type="submit" id="delBtn">Delete my account permanently</button>
            </div>
          </form>
        </div>
      </details>
        </div>
      </details>
    </div>
  </div>`;
  $('#profileForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const d2 = await api('/api/profile', { method: 'PATCH', body: { name: $('#pfName').value, phone: $('#pfPhone').value, bio: $('#pfBio').value, state: $('#pfState').value, institution: selectedInstitution('pf'), campus: $('#pfCampus').value, preferredLocation: $('#pfLocation').value } });
      me = d2.user;
      toast('Profile saved.');
      route();
    } catch (err) { toast(err.message, true); }
  };
  $('#pfAvatarBtn').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/jpeg,image/png,image/webp';
    inp.onchange = async () => {
      if (!inp.files[0]) return;
      try {
        const data = await compressImage(inp.files[0]);
        const d2 = await api('/api/profile', { method: 'PATCH', body: { avatar: data } });
        me = d2.user;
        toast('Photo updated.');
        route();
      } catch (e) { toast(e.message, true); }
    };
    inp.click();
  };
  $('#passForm').onsubmit = async e => {
    e.preventDefault();
    try {
      await api('/api/profile', { method: 'PATCH', body: { currentPassword: $('#cpOld').value, newPassword: $('#cpNew').value } });
      toast('Password updated.');
      $('#passForm').reset();
    } catch (err) { toast(err.message, true); }
  };
  $$('[data-settheme]').forEach(b => b.onclick = () => { applyTheme(b.dataset.settheme); route(); });
  bindLocationFields('pf');
  const notificationPrefsForm = $('#notificationPrefsForm');
  const notificationPermission = $('#npPermission');
  const phonePushButton = $('#npPushButton');
  if (phonePushButton) phonePushButton.onclick = async () => {
    phonePushButton.disabled = true;
    try {
      if (phonePushEnabled) {
        await disablePhonePush();
        toast('Phone notifications turned off on this device.');
      } else {
        await enablePhonePush();
        toast('Phone lock-screen notifications are enabled on this device. 📱');
      }
      await viewAccount();
    } catch (e) {
      phonePushButton.disabled = false;
      toast(e.message, true);
    }
  };
  const phonePushTest = $('#npPushTest');
  if (phonePushTest) phonePushTest.onclick = async () => {
    phonePushTest.disabled = true;
    try { await api('/api/push/test', { method: 'POST' }); toast('A test alert was sent. Lock the phone or close CRI to check it.'); }
    catch (e) { toast(e.message, true); }
    finally { phonePushTest.disabled = false; }
  };
  if (notificationPermission) notificationPermission.onclick = async () => {
    if (typeof Notification === 'undefined') return toast('Browser alerts are not supported on this device.', true);
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') { $('#npBrowser').checked = true; toast('Quiet browser alerts are enabled. Save settings to keep this choice.'); }
      else toast('Browser permission was not granted. In-app notifications will still work.', true);
    } catch (e) { toast('Browser permission could not be requested here. In-app notifications will still work.', true); }
  };
  if (notificationPrefsForm) notificationPrefsForm.onsubmit = async e => {
    e.preventDefault();
    const prefs = {
      messages: $('#npMessages').checked,
      transactions: $('#npTransactions').checked,
      offers: $('#npOffers').checked,
      newItems: $('#npNewItems').checked,
      freeCorner: $('#npFreeCorner').checked,
      needs: $('#npNeeds').checked,
      rewards: $('#npRewards').checked,
      appUpdates: $('#npAppUpdates').checked,
      browser: $('#npBrowser').checked,
      quietStart: $('#npQuietStart').value || '22:00',
      quietEnd: $('#npQuietEnd').value || '07:00'
    };
    try {
      const saved = await api('/api/profile', { method: 'PATCH', body: { notificationPreferences: prefs } });
      me = saved.user || me;
      me.notificationPreferences = prefs;
      try { localStorage.setItem('cri-notification-preferences', JSON.stringify(prefs)); } catch (e) {}
      if (saved.notificationPreferencesSaved === false) toast('Saved on this device. Apply the CRI notification migration to sync these choices across devices.', true);
      else toast('Notification settings saved.');
      renderNav();
    } catch (err) { toast(err.message, true); }
  };
  const ambassadorLink = $('#ambassadorLink');
  if (ambassadorLink) ambassadorLink.onclick = () => nav('ambassador');
  const accountInvite = $('#accountInvite');
  if (accountInvite) accountInvite.onclick = shareInvite;
  const locBtn = $('#locBtn');
  if (locBtn) {
    const box = $('#locBox');
    const renderLoc = () => {
      if (!box) return;
      box.innerHTML = me.location
        ? `<dl class="detail-meta-list"><dt>Last shared</dt><dd>${timeAgo(me.location.at)}</dd><dt>Coordinates</dt><dd>${me.location.lat.toFixed(4)}, ${me.location.lon.toFixed(4)} (±${me.location.accuracy}m)</dd></dl>`
        : '<p style="color:var(--muted);font-size:12px;margin:0">No location shared yet.</p>';
    };
    renderLoc();
    locBtn.onclick = () => {
      if (!navigator.geolocation) return toast('Location is not available on this device.', true);
      navigator.geolocation.getCurrentPosition(async pos => {
        try {
          const r = await api('/api/vicx/location', { method: 'POST', body: { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy } });
          me.location = r.location;
          renderLoc();
          toast('Location saved. 📍');
        } catch (e) { toast(e.message, true); }
      }, () => toast('Location permission denied — no problem.', true), { timeout: 12000 });
    };
  }
  // load the member's own VICX record (transparency)
  api('/api/vicx/me').then(d => {
    const EV = { signup: 'Account created', signin: 'Signed in', signin_failed: '✗ Failed sign-in attempt', item_created: 'Posted an item', booking_created: 'Booked an item' };
    const box = $('#vicxSelfData');
    if (!box) return;
    box.innerHTML = `
      <dl class="detail-meta-list" style="margin:0 0 14px">
        <dt>Phone on file</dt><dd>${esc(d.phone || '— none —')}</dd>
        <dt>T&amp;C agreement</dt><dd>${d.tnc ? 'Agreed to version ' + esc(d.tnc.version) + ' at sign-up' : 'Not recorded (account predates VICX)'}</dd>
        <dt>Events recorded</dt><dd>${d.events.length} most recent shown below</dd>
      </dl>
      <table class="admin-table"><thead><tr><th>When</th><th>Event</th><th>IP address</th><th>Device</th></tr></thead>
      <tbody>${d.events.map(v => `<tr><td>${timeAgo(v.at)}</td><td>${EV[v.event] || esc(v.event)}</td><td><code>${esc(v.ip || '—')}</code></td><td>${esc(v.device || '—')}</td></tr>`).join('') || '<tr><td colspan="4" style="color:var(--muted)">No events recorded yet.</td></tr>'}</tbody></table>`;
  }).catch(() => {});
  $('#signoutBtn').onclick = async () => {
    await api('/api/auth/signout', { method: 'POST' });
    me = null; isAdmin = false; setClientSessionToken('');
    toast('Signed out. See you soon!');
    nav('home');
  };
  const delForm = $('#deleteForm');
  if (delForm) delForm.onsubmit = async e => {
    e.preventDefault();
    if (!confirm('Really delete your account? This cannot be undone. VICX records will be retained under the Terms & Conditions.')) return;
    const btn = $('#delBtn');
    btn.disabled = true; btn.textContent = 'Deleting…';
    try {
      await api('/api/account/delete', { method: 'POST', body: { password: $('#delPass').value } });
      me = null; isAdmin = false; setClientSessionToken('');
      toast('Account deleted. VICX records retained per the Terms & Conditions.');
      nav('home');
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false; btn.textContent = 'Delete my account permanently';
    }
  };
}

/* ---------------- view: admin ---------------- */
async function viewAdmin() {
  const [d, fx, dir] = await Promise.all([api('/api/admin/data'), api('/api/vicx/data').catch(() => null), api('/api/directory').catch(() => directory)]);
  const s = d.stats;
  const finance = fx ? fx.finance : { commissionBalance: 0, escrowHeld: 0, withdrawals: [], companyLedger: [] };
  const payoutMonitor = d.payoutMonitor || { migrationApplied: false, rows: [], transfersEnabled: false, secretConfigured: false };
  const refundRequests = d.refundRequests || [];
  const secBanner = fx && fx.adminDefaultPassword ? `
    <div style="margin:0 0 16px;background:#fdeeee;border:1px solid #f2cec7;color:#a84436;border-radius:14px;padding:14px 17px;font-size:12.5px;line-height:1.55">
      <b>⚠️ Security warning — default admin password.</b> The admin account still uses the
      factory password. Change it now in <b>Settings → Change password</b> before the site goes live.
    </div>` : '';
  $('#screen').innerHTML = `
  <div class="page-shell">
    ${secBanner}
    <div class="page-intro">
      <span class="eyebrow"><i></i>Administration</span>
      <h1>Market control room</h1>
      <p>Oversee the marketplace. The policy is fixed: first three qualifying purchases are commission-free for buyers, later purchases carry 1%, and sellers pay 2.5%.</p>
      <p style="margin-top:10px"><button class="button button-quiet button-small" data-nav="vicx">🛡️ Open the VICX anti-fraud console</button></p>
    </div>
    <div class="admin-grid">
      <div class="stat-card"><span class="stat-icon">🎓</span><div><h3>${s.users}</h3><p>registered users</p></div></div>
      <div class="stat-card"><span class="stat-icon">🛍️</span><div><h3>${s.available}</h3><p>items available</p></div></div>
      <div class="stat-card"><span class="stat-icon">✅</span><div><h3>${s.sold}</h3><p>items sold</p></div></div>
      <div class="stat-card"><span class="stat-icon">💰</span><div><h3>${naira(s.commissionEarned)}</h3><p>commission earned</p></div></div>
    </div>

    <div class="wallet-grid" style="margin-top:16px">
      <div class="wallet-card">
        <h2>🏦 Company account</h2>
        <p class="wallet-sub">Commission balance — CRI Campus Thrift Hub</p>
        <div class="wallet-amount">${naira(finance.commissionBalance)}</div>
        ${finance.companyLedger.length ? `<div style="margin-top:10px;max-height:130px;overflow:auto">${finance.companyLedger.slice(0, 6).map(l => `<div class="escrow-line"><span>${esc(l.note)}</span><b>+${naira(l.amount)}</b></div>`).join('')}</div>` : ''}
      </div>
      <div class="wallet-card">
        <h2>🔒 Held in escrow</h2>
        <p class="wallet-sub">Buyer payments awaiting confirmation</p>
        <div class="wallet-amount">${naira(finance.escrowHeld)}</div>
        <p class="wallet-sub" style="margin-top:10px">Released to sellers when buyers confirm receipt; refunded to buyers on confirmed fraud.</p>
      </div>
    </div>

    <div class="form-card" style="max-width:none;margin-top:18px;margin-bottom:18px">
      <span class="eyebrow"><i></i>Escrow and payouts</span>
      <h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0">Provider payout control room</h2>
      <p class="muted">A buyer confirmation creates a payout request; it does not prove that a bank transfer completed. Only a verified Paystack success can move a request to completed.</p>
      <div class="notice-card" style="margin-top:12px"><strong>${payoutMonitor.migrationApplied ? (payoutMonitor.transfersEnabled && payoutMonitor.secretConfigured ? 'Paystack Transfers are enabled' : 'Bank transfers are gated') : 'Additive payout migration pending'}</strong><p>${payoutMonitor.migrationApplied ? `Migration applied. Secret configured: ${payoutMonitor.secretConfigured ? 'yes' : 'no'} · Transfers enabled: ${payoutMonitor.transfersEnabled ? 'yes' : 'no'}.` : 'The live system is still using the legacy internal-wallet compatibility path. No historical wallet credit is treated as a bank payout.'}</p></div>
    </div>
    ${payoutMonitor.rows.length ? `
    <table class="admin-table" style="margin-bottom:24px"><thead><tr><th>Booking / seller</th><th>Amount</th><th>State</th><th>Provider references</th><th>Action</th></tr></thead><tbody>${payoutMonitor.rows.map(p => `<tr>
      <td><strong>${esc(p.bookingId || '—')}</strong><br><small style="color:var(--muted)">${esc(p.sellerName || 'Seller')} · ${esc(p.sellerEmail || '')}</small></td>
      <td><b>${naira(p.amount)}</b></td>
      <td><span class="status-badge ${p.status === 'successful' ? 'status-confirmed' : ['failed','reversed','wallet_credited'].includes(p.status) ? 'status-declined' : 'status-active'}"><i></i>${esc(p.status)}</span><br><small style="color:var(--muted)">${esc(p.explanation || '')}</small></td>
      <td><small>Collection: <code>${esc(p.collectionReference || p.paymentReference || '—')}</code></small><br><small>Transfer: <code>${esc(p.reference || p.transferReference || '—')}</code></small></td>
      <td>${p.id && !String(p.id).startsWith('legacy:') && p.status !== 'successful' ? `<button class="button button-quiet button-small" data-payout-verify="${esc(p.id)}">Verify provider</button>${['failed','reversed','manual_review','action_required'].includes(p.status) ? `<button class="button button-danger button-small" data-payout-retry="${esc(p.id)}">Retry after verification</button>` : ''}` : '<small style="color:var(--muted)">No automatic action</small>'}</td>
    </tr>`).join('')}</tbody></table>` : '<div class="notice-card" style="margin-bottom:24px"><strong>No payout records yet</strong><p>New payout intents will appear here after the additive migration is applied.</p></div>'}
    ${finance.withdrawals.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>Legacy wallet</span><h2>Withdrawal requests</h2><p>These are internal-wallet withdrawals. Never mark one paid without external provider evidence.</p></div></div>
    <table class="admin-table" style="margin-bottom:10px">
      <thead><tr><th>Requested</th><th>Member</th><th>Amount</th><th>Status</th><th></th></tr></thead>
      <tbody>${finance.withdrawals.map(w => `<tr>
        <td>${timeAgo(w.requestedAt)}</td>
        <td><strong>${esc(w.userName)}</strong><br><small style="color:var(--muted)">${esc(w.email)}</small></td>
        <td><b>${naira(w.amount)}</b></td>
        <td><span class="status-badge ${w.status === 'paid' ? 'status-confirmed' : w.status === 'pending' ? 'status-active' : 'status-declined'}"><i></i>${w.status}</span></td>
        <td>${w.status === 'pending' ? `
          <button class="button button-primary button-small" data-wd="mark_paid" data-id="${esc(w.id)}">✅ Mark paid</button>
          <button class="button button-danger button-small" data-wd="deny" data-id="${esc(w.id)}">Deny</button>` : ''}
        </td>
      </tr>`).join('')}</tbody>
    </table>` : ''}
    <div id="wdActions"></div>
    ${refundRequests.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow" style="color:#a84436"><i style="background:#a84436;box-shadow:0 0 0 4px rgba(168,68,54,.15)"></i>Refund requests</span><h2>24-hour non-delivery refunds</h2><p>Buyers requested a refund because the seller did not deliver within 24 hours. Only you can authorize the refund.</p></div></div>
    <table class="admin-table" style="margin-bottom:10px">
      <thead><tr><th>Item</th><th>Buyer</th><th>Amount</th><th>Payment</th><th>Requested</th><th>Status</th><th></th></tr></thead>
      <tbody>${refundRequests.map(r => `<tr>
        <td><strong>${esc(r.itemTitle)}</strong><br><small style="color:var(--muted)">${esc(r.deliveryDetails ? 'Delivery details provided' : 'No delivery details provided')}</small></td>
        <td><strong>${esc(r.buyerName)}</strong><br><small style="color:var(--muted)">${esc(r.buyerEmail)}</small></td>
        <td><b>${naira(r.paymentAmount || r.total)}</b></td>
        <td>${timeAgo(r.paidAt)}</td>
        <td>${timeAgo(r.refundRequestedAt)}</td>
        <td><span class="status-badge status-${r.refundStatus === 'processed' || r.paymentStatus === 'refunded' ? 'released' : r.refundStatus === 'failed' || r.refundStatus === 'needs-attention' || r.refundStatus === 'manual_review' ? 'declined' : 'active'}"><i></i>${esc(r.refundStatus || 'awaiting admin')}</span></td>
        <td>
          ${r.paymentStatus === 'refunded' ? '<small>Provider processed</small>' : `<button class="button button-primary button-small" data-rr="authorize_refund" data-id="${esc(r.id)}">✅ Authorize refund</button><button class="button button-quiet button-small" data-rr="verify_refund" data-id="${esc(r.id)}">Verify provider</button><button class="button button-danger button-small" data-rr="deny_refund" data-id="${esc(r.id)}">Deny</button>`}
        </td>
      </tr>`).join('')}</tbody>
    </table>` : ''}
    <div class="form-card" style="max-width:none;margin-bottom:26px">
      <span class="eyebrow"><i></i>Settings</span>
      <h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0 12px">Commission policy</h2>
      <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
        <div class="form-field" style="max-width:270px">
          <label for="adRate">Fixed seller commission (%)</label>
          <input id="adRate" type="number" min="2.5" max="2.5" step="0.1" value="2.5" readonly aria-readonly="true">
        </div>
        <button class="button button-primary" id="adRateSave">Confirm policy</button>
      </div>
      <small>Buyer policy: first 3 qualifying purchases are 0%; purchase 4 onward is 1%. Existing booking records keep their stored historical split. New listings and bookings always snapshot seller 2.5% and the buyer's current fee tier.</small>
    </div>
    <div class="form-card" style="max-width:none;margin-bottom:26px">
      <span class="eyebrow"><i></i>Member updates</span><h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0 12px">Send a quiet app announcement</h2>
      <p class="muted">Announcements respect each member's App updates preference and are deduplicated for 48 hours.</p>
      <form id="adminAnnouncementForm"><div class="form-grid"><div class="form-field"><label for="adAnnouncementTitle">Title</label><input id="adAnnouncementTitle" maxlength="120" placeholder="e.g. New safety feature available" required></div><div class="form-field"><label for="adAnnouncementScope">Audience</label><select id="adAnnouncementScope"><option value="all">Everyone</option><option value="state">State</option><option value="institution">Institution</option><option value="campus">Campus</option></select></div><div class="form-field full-field"><label for="adAnnouncementValue">Audience value (only for a targeted announcement)</label><input id="adAnnouncementValue" maxlength="160" placeholder="e.g. Anambra or Awka Campus"></div><div class="form-field full-field"><label for="adAnnouncementBody">Message</label><textarea id="adAnnouncementBody" maxlength="500" placeholder="Keep it useful and concise." required></textarea></div><div class="form-actions full-field"><button class="button button-primary" type="submit">Send announcement</button></div></div></form>
    </div>
    <div class="form-card" style="max-width:none;margin-bottom:26px">
      <span class="eyebrow"><i></i>Nationwide directory</span><h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0 12px">Add an institution or campus</h2>
      <form id="adminInstitutionForm"><div class="form-grid"><div class="form-field"><label for="adInstName">Institution name</label><input id="adInstName" maxlength="180" placeholder="e.g. University of Nigeria, Nsukka" required></div><div class="form-field"><label for="adInstState">State</label><select id="adInstState"><option value="">Choose state</option>${stateOpts('', false)}</select></div><div class="form-field"><label for="adInstType">Institution type</label><select id="adInstType"><option value="university">University</option><option value="polytechnic">Polytechnic</option><option value="college_of_education">College of education</option><option value="other">Other recognised tertiary</option></select></div><div class="form-field"><label for="adInstCampuses">Campuses</label><input id="adInstCampuses" maxlength="500" placeholder="Main Campus, City Campus"></div><div class="form-actions full-field"><button class="button button-primary" type="submit">Add to directory</button></div></div></form><div class="directory-admin-list">${(dir.institutions || []).map(i => `<span class="meta-chip">${esc(i.name)} · ${esc(i.state)} · ${(i.campuses || []).length} campus${(i.campuses || []).length === 1 ? '' : 'es'}</span>`).join('')}</div>
    </div>
    <div class="section-heading"><div><span class="eyebrow"><i></i>People</span><h2>Users (${d.users.length})</h2></div></div>
    <table class="admin-table" style="margin-bottom:26px">
      <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Joined</th></tr></thead>
      <tbody>${d.users.map(u => `<tr><td><strong>${esc(u.name)}</strong></td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${timeAgo(u.createdAt)}</td></tr>`).join('')}</tbody>
    </table>
    <div class="section-heading"><div><span class="eyebrow"><i></i>Catalogue</span><h2>Items (${d.items.length})</h2></div></div>
    <table class="admin-table">
      <thead><tr><th>Item</th><th>Seller</th><th>Price</th><th>Fee</th><th>Status</th><th></th></tr></thead>
      <tbody>${d.items.map(i => `<tr>
        <td><strong>${esc(i.title)}</strong><br><small style="color:var(--muted)">${esc(i.category)}</small></td>
        <td>${esc(i.seller ? i.seller.name : '—')}</td>
        <td>${i.listingType === 'free' ? 'FREE' : naira(i.price)}</td><td>${i.listingType === 'free' ? 'No commission' : naira(i.sellerCommission)} (${i.sellerCommissionRate ?? i.commissionRate ?? settings.sellerCommissionRate}%)</td>
        <td><span class="status-badge ${i.status === 'sold' ? 'status-completed' : 'status-accepted'}"><i></i>${i.status}</span></td>
        <td><button class="button button-danger button-small" data-adm-del="${esc(i.id)}">Remove</button></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;
  $('#adRateSave').onclick = async () => {
    const rate = Number($('#adRate').value);
    try {
      const r = await api('/api/admin/settings', { method: 'PATCH', body: { sellerCommissionRate: 2.5 } });
      settings.commissionRate = r.commissionRate; settings.sellerCommissionRate = 2.5; settings.buyerCommissionRate = 0; settings.buyerRateAfterFree = 1; settings.buyerFreePurchases = 3;
      toast('Commission policy confirmed: 2.5% seller · first 3 buyer purchases free, then 1%.');
    } catch (e) { toast(e.message, true); }
  };
  const adminInstitutionForm = $('#adminInstitutionForm');
  if (adminInstitutionForm) adminInstitutionForm.onsubmit = async e => { e.preventDefault(); try { await api('/api/admin/institutions', { method: 'POST', body: { name: $('#adInstName').value.trim(), state: $('#adInstState').value, type: $('#adInstType').value, campuses: $('#adInstCampuses').value.split(',').map(x => x.trim()).filter(Boolean) } }); toast('Institution added to the nationwide directory.'); viewAdmin(); } catch (err) { toast(err.message, true); } };

  const adminAnnouncementForm = $('#adminAnnouncementForm');
  if (adminAnnouncementForm) adminAnnouncementForm.onsubmit = async e => {
    e.preventDefault();
    try {
      const result = await api('/api/admin/announcements', { method: 'POST', body: {
        title: $('#adAnnouncementTitle').value.trim(), body: $('#adAnnouncementBody').value.trim(),
        scope: $('#adAnnouncementScope').value, value: $('#adAnnouncementValue').value.trim()
      } });
      toast(`Announcement sent to ${result.sent} member${result.sent === 1 ? '' : 's'}.`);
      adminAnnouncementForm.reset();
    } catch (err) { toast(err.message, true); }
  };

  $$('[data-payout-verify]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Checking…';
    try { await api('/api/admin/payouts/' + b.dataset.payoutVerify + '/verify', { method: 'POST' }); toast('Provider status checked.'); viewAdmin(); }
    catch (e) { b.disabled = false; b.textContent = 'Verify provider'; toast(e.message, true); }
  });
  $$('[data-payout-retry]').forEach(b => b.onclick = async () => {
    if (!confirm('CRI will verify Paystack first and will retry only if no successful transfer exists. Continue?')) return;
    b.disabled = true; b.textContent = 'Verifying…';
    try { await api('/api/admin/payouts/' + b.dataset.payoutRetry + '/retry', { method: 'POST', body: { confirmation: 'no_successful_transfer' } }); toast('Payout retry submitted with the same reference.'); viewAdmin(); }
    catch (e) { b.disabled = false; b.textContent = 'Retry after verification'; toast(e.message, true); }
  });
  $$('[data-wd]').forEach(b => b.onclick = async () => {
    try {
      await api('/api/admin/withdrawals/' + b.dataset.id, { method: 'PATCH', body: { action: b.dataset.wd } });
      toast(b.dataset.wd === 'mark_paid' ? 'Withdrawal marked as paid. ✅' : 'Withdrawal denied — amount returned to the wallet.');
      viewAdmin();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-rr]').forEach(b => b.onclick = async () => {
    const action = b.dataset.rr;
    if (action === 'verify_refund') {
      try { await api('/api/admin/refunds/' + b.dataset.id + '/verify', { method: 'POST' }); toast('Provider refund status checked.'); viewAdmin(); } catch (e) { toast(e.message, true); }
      return;
    }
    const label = action === 'authorize_refund'
      ? 'Authorize refunding this buyer? Paystack will process the return to the original payment method where available.'
      : 'Deny this refund request? The money stays in escrow.';
    if (!confirm(label)) return;
    try {
      const result = await api('/api/admin/refunds/' + b.dataset.id, { method: 'PATCH', body: { action } });
      toast(action === 'authorize_refund' ? (result.booking && result.booking.paymentStatus === 'refunded' ? 'Provider refund processed. ✅' : 'Refund authorized — Paystack refund requested and remains auditable.') : 'Refund request denied.');
      viewAdmin();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-adm-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove this listing?')) return;
    try { await api('/api/items/' + b.dataset.admDel, { method: 'DELETE' }); toast('Listing removed.'); viewAdmin(); }
    catch (e) { toast(e.message, true); }
  });
}

/* ---------------- view: terms & conditions ---------------- */
function viewTerms() {
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Legal · Version 3.0</span>
      <h1>Terms &amp; Conditions</h1>
      <p>These plain-language terms govern CRI Campus Thrift Hub, operated by Classic Resource Innovation Ltd. Please read them before listing, booking or paying.</p>
      ${supportHtml()}
    </div>
    <div class="policy-card">
      <h2>1. What CRI is</h2>
      <p>CRI Campus Thrift Hub is a student marketplace. It helps students discover listings, communicate, book items and complete safer campus handovers. CRI does not own, inspect or guarantee every item listed by a member. Members are responsible for accurate descriptions, lawful ownership and safe handover.</p>
      <h2>2. Accounts and acceptable use</h2>
      <p>Use accurate account information, protect your password and do not share access. List only legal items you own or are authorised to sell. Counterfeit, stolen, dangerous or prohibited goods, payment scams, harassment and attempts to bypass CRI safeguards are not allowed. CRI may restrict or suspend accounts where necessary to protect members or comply with law.</p>
      <h2>3. Pricing and fees</h2>
      <p>CRI currently charges sellers a transparent <b>${sellerRate()}% marketplace commission</b> on completed paid sales. The first three qualifying purchases may have a 0% CRI buyer service commission, followed by the displayed buyer service rate. Where Paystack processing fees are passed through, the exact processor fee is displayed before checkout; it is separate from CRI's seller commission and is not hidden in the item price. The checkout total, seller payout estimate and each fee split are recorded on the booking. Historical bookings are never silently repriced.</p>
      <h2>4. Booking and escrow-style payment workflow</h2>
      <p>A booking reserves an item for the stated payment window. When Paystack is enabled, the buyer pays through Paystack and CRI records an escrow-style transaction hold. The seller cannot treat a buyer payment as a completed bank payout. The seller must deliver the item and the buyer should inspect it before confirming receipt.</p>
      <p>After the buyer confirms receipt, CRI creates one idempotent payout request to the seller's verified Paystack recipient. The sale is marked complete only after Paystack reports a conclusive successful transfer. A provider-pending, OTP, failed, reversed or inconclusive response may delay completion and may require review. Provider settlement timing, transfer eligibility, fees and bank processing are controlled by Paystack and the recipient bank.</p>
      <h2>5. Delivery, disputes and refunds</h2>
      <p>Use public campus meeting points, keep delivery details inside CRI messages and never share a home address unnecessarily. If an item is not delivered or a serious problem occurs, open a report promptly with evidence. Only an authorised CRI administrator can approve a refund or dispute resolution, and CRI may request evidence from both parties. A refund or payout decision is never based solely on a screenshot or an unverified claim.</p>
      <h2>6. Security and fraud prevention</h2>
      <p>CRI uses account, device, IP and activity signals to prevent account takeover, payment fraud and repeated abuse. Access to security evidence is restricted to authorised administrators and is reviewed only for legitimate safety, dispute, legal or operational purposes. We do not promise that any online service or fraud investigation can recover every loss.</p>
      <h2>7. Privacy</h2>
      <p>Our <button class="text-button" data-nav="privacy">Privacy Policy</button> explains the personal data we collect, why we use it, the payment information handled by Paystack, retention, deletion requests and your choices. By creating an account, you confirm that you have read these terms and the Privacy Policy.</p>
      <h2>8. Changes and contact</h2>
      <p>We may update these terms as the service, fees or payment providers change. Material changes will be announced where appropriate. Questions, complaints, privacy requests and payout disputes can be sent to the support contacts below.</p>
      ${supportHtml()}
    </div>
  </div>`;
  $$('[data-nav="privacy"]', $('#screen')).forEach(b => b.onclick = () => nav('privacy'));
}

/* ---------------- view: VICX console (admin) ---------------- */
async function viewVicx() {
  const d = await api('/api/vicx/data');
  const EV = {
    signup: 'Account created', signin: 'Signed in', signin_failed: '✗ Failed sign-in', signout: 'Signed out',
    item_created: 'Posted an item', booking_created: 'Booked an item', fraud_reported: '⚠ Fraud reported',
    account_deleted: '🗑 Account deleted', account_suspended: '🚫 Account suspended', account_restored: 'Account restored',
    vicx_alert: '🚨 VICX ALERT'
  };
  const ALERT_EVENTS = ['fraud_reported', 'vicx_alert', 'account_deleted', 'account_suspended'];
  const caseStat = { open: 'status-active', reviewing: 'status-active', confirmed: 'status-declined', dismissed: 'status-expired', resolved: 'status-confirmed' };
  $('#screen').innerHTML = `
  <div class="page-shell">
    <section class="vicx-hero">
      <div>
        <span class="eyebrow home-hero-eyebrow"><i></i>Anti-fraud system</span>
        <h1 style="color:#fff;font-size:clamp(30px,4vw,44px);letter-spacing:-.06em;margin:12px 0 8px">🛡️ VICX</h1>
        <p style="color:rgba(246,249,242,.85);font-size:13px;margin:0;max-width:600px"><b style="color:#fff">V</b>erified <b style="color:#fff">I</b>dentity &amp; <b style="color:#fff">C</b>onnection e<b style="color:#fff">X</b>change — every account's phone, IP address, devices and activity, recorded under the Terms &amp; Conditions each member agreed to at sign-up. Confirmed fraudsters have their devices blacklisted — VICX raises an alert if they ever return.</p>
      </div>
      <div class="vicx-stats">
        <div><b>${d.stats.tracked}</b><span>accounts tracked</span></div>
        <div><b>${d.stats.events}</b><span>events recorded</span></div>
        <div><b>${d.stats.openCases}</b><span>open fraud cases</span></div>
        <div><b>${d.stats.blacklisted}</b><span>blacklisted devices/IPs</span></div>
      </div>
    </section>

    ${d.cases.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow" style="color:#a84436"><i style="background:#a84436;box-shadow:0 0 0 4px rgba(168,68,54,.15)"></i>Fraud case files</span><h2>Non-delivery reports</h2><p>Buyers who paid but did not receive their item. Evidence is snapshotted — it survives account deletion.</p></div></div>
    ${d.cases.map(c => `
      <div class="case-card">
        <div class="case-head">
          <div>
            <h3>Case ${esc(c.id)} · ${esc(c.itemTitle)}</h3>
            <p>🧾 ${esc(c.reporterName)} paid <b>${naira(c.amount)}</b> → accused: <b>${esc(c.evidence.accusedName)}</b>${c.evidence.accusedSuspended === 'account deleted' ? ' <span class="vicx-flag danger">account deleted</span>' : ''}</p>
          </div>
          <span class="status-badge ${caseStat[c.status] || 'status-active'}"><i></i>${esc(c.status)}</span>
        </div>
        <dl class="detail-meta-list case-timeline">
          <dt>Payment recorded</dt><dd>${timeAgo(c.paidAt)}</dd>
          <dt>Seller's last reply</dt><dd>${c.evidence.lastSellerMessageAt ? timeAgo(c.evidence.lastSellerMessageAt) : '✗ never replied'} (${c.evidence.messagesFromSeller} msgs vs buyer's ${c.evidence.messagesFromBuyer})</dd>
          <dt>Case opened</dt><dd>${timeAgo(c.createdAt)}</dd>
          ${c.resolution ? `<dt>Resolution</dt><dd>${esc(c.resolution)}</dd>` : ''}
        </dl>
        <p class="case-statement">“${esc(c.statement)}”</p>
        <div class="case-evidence">
          <span class="vicx-flag danger">📞 ${esc(c.evidence.accusedPhone || 'no phone')}</span>
          <span class="vicx-flag warn">✉ ${esc(c.evidence.accusedEmail)}</span>
          ${c.evidence.gpsLocation ? `<span class="vicx-flag danger">📍 GPS: ${c.evidence.gpsLocation.lat.toFixed(4)}, ${c.evidence.gpsLocation.lon.toFixed(4)}</span>` : ''}
          ${Object.values(c.evidence.ipLocations || {}).slice(0, 3).map(l => `<span class="vicx-flag warn">📍 ${esc([l.city, l.region, l.country].filter(Boolean).join(', '))}${l.isp ? ' · ' + esc(l.isp) : ''}</span>`).join('')}
          ${c.evidence.ips.slice(0, 4).map(ip => `<span class="vicx-flag muted">🌐 ${esc(ip)}</span>`).join('')}
          ${c.evidence.devices.slice(0, 3).map(dev => `<span class="vicx-flag muted">💻 ${esc(dev)}</span>`).join('')}
          ${c.evidence.deviceIds.slice(0, 3).map(id => `<span class="vicx-flag muted">🆔 ${esc(id.slice(0, 14))}</span>`).join('')}
          ${c.evidence.linkedAccounts.length ? `<span class="vicx-flag warn">🔗 linked: ${c.evidence.linkedAccounts.map(esc).join(', ')}</span>` : ''}
        </div>
        <div class="case-actions">
          ${c.status === 'open' || c.status === 'reviewing' ? `
          <button class="button button-danger button-small" data-case="confirm_fraud" data-id="${esc(c.id)}">⛔ Confirm fraud — refund buyer, blacklist, suspend</button>
          <button class="button button-quiet button-small" data-case="resolve" data-id="${esc(c.id)}">✓ Resolved — release escrow to seller</button>
          <button class="button button-quiet button-small" data-case="dismiss" data-id="${esc(c.id)}">Dismiss — no fraud</button>` : ''}
          <a class="button button-quiet button-small" href="#/case/${esc(c.id)}" style="text-decoration:none">🖨 Law-enforcement report</a>
        </div>
      </div>`).join('')}` : ''}

    ${d.blacklist.length ? `
    <div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>Device blacklist</span><h2>Blacklisted devices &amp; IPs</h2><p>If any of these return — even under a new account — VICX raises an alert in the event trail below.</p></div></div>
    <table class="admin-table" style="margin-bottom:8px">
      <thead><tr><th>Kind</th><th>Identifier</th><th>Reason</th><th>Since</th></tr></thead>
      <tbody>${d.blacklist.map(b => `<tr>
        <td>${b.kind === 'device' ? '💻 Device' : '🌐 IP address'}</td>
        <td><code>${esc(b.value)}</code></td>
        <td>${esc(b.reason)}</td>
        <td>${timeAgo(b.createdAt || b.at)}</td>
      </tr>`).join('')}</tbody>
    </table>` : ''}

    <div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>Tracked accounts</span><h2>Search accounts</h2></div></div>
    <div class="market-toolbar" style="grid-template-columns:1fr;margin:0 0 16px">
      <div class="feed-search">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>
        <input id="vxQ" type="text" placeholder="Investigate: search by name, email, phone or IP address…" aria-label="Search tracked accounts">
      </div>
    </div>
    <div id="vxUsers">${d.users.map(vicxUserCard).join('') || emptyState('🛡️', 'No tracked accounts yet', 'VICX begins recording from the first sign-up.')}</div>

    <div class="section-heading" style="margin-top:30px"><div><span class="eyebrow"><i></i>Live trail</span><h2>Recent VICX events</h2><p>The latest ${d.events.length} recorded events. 🚨 rows are alerts.</p></div></div>
    <table class="admin-table">
      <thead><tr><th>Time</th><th>Account</th><th>Event</th><th>IP</th><th>Device</th><th>Note</th></tr></thead>
      <tbody>${d.events.map(v => `<tr${ALERT_EVENTS.includes(v.event) ? ' class="alert-row"' : ''}>
        <td>${timeAgo(v.at)}</td>
        <td><strong>${esc(v.userName)}</strong></td>
        <td>${EV[v.event] || esc(v.event)}</td>
        <td><code>${esc(v.ip || '—')}</code></td>
        <td>${esc(v.device || '—')}${v.deviceId ? `<br><small style="color:var(--muted)">🆔 ${esc(v.deviceId.slice(0, 12))}</small>` : ''}</td>
        <td>${v.note ? '<em>' + esc(v.note.slice(0, 90)) + '</em>' : '—'}</td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;

  const rerender = () => {
    const q = $('#vxQ').value.toLowerCase().trim();
    const list = d.users.filter(u =>
      !q || (u.name + ' ' + u.email + ' ' + u.phone + ' ' + (u.signupIp || '') + ' ' + (u.lastIp || '') + ' ' + u.devices.join(' ')).toLowerCase().includes(q));
    $('#vxUsers').innerHTML = list.map(vicxUserCard).join('') ||
      emptyState('🔍', 'No match', 'No tracked account matches that search.');
    bindUserActions();
  };
  let deb;
  $('#vxQ').oninput = () => { clearTimeout(deb); deb = setTimeout(rerender, 200); };

  $$('[data-case]').forEach(b => b.onclick = async () => {
    const label = { confirm_fraud: 'Confirm fraud, blacklist devices and suspend the seller?', resolve: 'Mark this case resolved (item was delivered)?', dismiss: 'Dismiss this case as unfounded?' }[b.dataset.case];
    if (!confirm(label)) return;
    try {
      await api('/api/fraud-cases/' + b.dataset.id, { method: 'PATCH', body: { action: b.dataset.case } });
      toast({ confirm_fraud: 'Fraud confirmed — devices and IPs blacklisted, seller suspended. ⛔', resolve: 'Case resolved.', dismiss: 'Case dismissed.' }[b.dataset.case]);
      viewVicx();
    } catch (e) { toast(e.message, true); }
  });

  function bindUserActions() {
    $$('[data-suspend]').forEach(b => b.onclick = async () => {
      const suspend = b.dataset.suspend === '1';
      if (!confirm(suspend ? 'Suspend this account? They will be signed out and blocked from signing in.' : 'Restore this account?')) return;
      try {
        await api('/api/admin/users/' + b.dataset.id, { method: 'PATCH', body: { action: suspend ? 'suspend' : 'restore' } });
        toast(suspend ? 'Account suspended.' : 'Account restored.');
        viewVicx();
      } catch (e) { toast(e.message, true); }
    });
  }
  bindUserActions();
}

function vicxUserCard(u) {
  const flags = [];
  if (u.suspended) flags.push('<span class="vicx-flag danger">🚫 Suspended</span>');
  if (u.flagged) flags.push('<span class="vicx-flag danger">🚨 VICX-flagged</span>');
  if (u.linked.length) flags.push(`<span class="vicx-flag warn">🔗 Linked accounts: ${u.linked.map(esc).join(', ')}</span>`);
  if (u.failed >= 3) flags.push(`<span class="vicx-flag danger">⚠ ${u.failed} failed sign-ins</span>`);
  if (!u.phone) flags.push('<span class="vicx-flag muted">📞 No phone on file</span>');
  const risky = u.suspended || u.flagged || u.linked.length > 0 || u.failed >= 3;
  return `
  <div class="order-card" style="align-items:flex-start">
    ${avatarHtml(u, 'order-avatar')}
    <div class="order-copy">
      <h3>${esc(u.name)} ${u.role === 'admin' ? '<span class="vicx-flag ok">ADMIN</span>' : ''}</h3>
      <p>${esc(u.email)}${u.phone ? ' · 📞 ' + esc(u.phone) : ''} · joined ${timeAgo(u.createdAt)}</p>
      <div class="order-breakdown">
        <span>T&amp;C: ${u.tnc ? 'agreed v' + esc(u.tnc.version) : 'not recorded (pre-VICX)'}</span>
        <span>Sign-up IP: <code>${esc(u.signupIp || '—')}</code></span>
        <span>Last IP: <code>${esc(u.lastIp || '—')}</code></span>
        <span>Events: ${u.eventsCount}</span>
      </div>
      <div class="vicx-devices">${u.devices.map(dev => `<span class="meta-chip">💻 ${esc(dev)}</span>`).join('') || '<span class="meta-chip">no device recorded</span>'}</div>
      ${u.deviceIds.length ? `<div class="vicx-devices">${u.deviceIds.map(id => `<span class="meta-chip">🆔 ${esc(id.slice(0, 18))}</span>`).join('')}</div>` : ''}
      ${u.gpsLocation ? `<div class="vicx-devices"><span class="meta-chip" style="background:#fff0ed;color:#a84436">📍 GPS ${u.gpsLocation.lat.toFixed(4)}, ${u.gpsLocation.lon.toFixed(4)} (±${u.gpsLocation.accuracy}m, ${timeAgo(u.gpsLocation.at)})</span></div>` : ''}
      ${Object.entries(u.ipLocations || {}).length ? `<div class="vicx-devices">${Object.values(u.ipLocations).slice(0, 3).map(l => `<span class="meta-chip">📍 ${esc([l.city, l.region, l.country].filter(Boolean).join(', '))}${l.isp ? ' · ' + esc(l.isp) : ''}</span>`).join('')}</div>` : ''}
      ${flags.length ? `<div class="vicx-flags">${flags.join('')}</div>` : ''}
    </div>
    <div class="order-side">
      <span class="status-badge ${risky ? 'status-declined' : 'status-confirmed'}"><i></i>${u.suspended ? 'Suspended' : risky ? 'Review ⚠' : 'Clear ✓'}</span>
      ${u.walletBalance > 0 ? `<span style="font-size:10px;color:var(--muted)">wallet ${naira(u.walletBalance)}</span>` : ''}
      ${u.lastAt ? `<span style="font-size:10px;color:var(--muted)">last seen ${timeAgo(u.lastAt)}</span>` : ''}
      ${u.role !== 'admin' ? `<button class="button ${u.suspended ? 'button-quiet' : 'button-danger'} button-small" data-suspend="${u.suspended ? '0' : '1'}" data-id="${esc(u.id)}">${u.suspended ? 'Restore' : 'Suspend'}</button>` : ''}
    </div>
  </div>`;
}

/* ---------------- view: printable law-enforcement case report ---------------- */
async function viewCaseReport(r) {
  let d;
  try { d = await api('/api/fraud-cases/' + encodeURIComponent(r.arg)); }
  catch (e) {
    $('#screen').innerHTML = emptyState('⚠️', 'Case not found', e.message);
    return;
  }
  const c = d.case;
  const ev = c.evidence;
  const dt = ts => new Date(ts).toLocaleString('en-GB', { date: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const locLines = ev.ips.map(ip => {
    const l = (ev.ipLocations || {})[ip] || d.ipLocations[ip];
    return `<tr><td><code>${esc(ip)}</code></td><td>${l ? esc([l.city, l.region, l.country].filter(Boolean).join(', ') || '—') : '—'}</td><td>${l && l.isp ? esc(l.isp) : '—'}</td><td>${l && l.lat != null ? l.lat.toFixed(4) + ', ' + l.lon.toFixed(4) : '—'}</td></tr>`;
  }).join('');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="no-print" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:18px">
      <button class="text-button" data-nav="vicx">← Back to VICX console</button>
      <button class="button button-primary" onclick="window.print()">🖨 Print / Save as PDF</button>
    </div>
    <div class="report">
      <div class="report-head">
        <div>
          <div class="report-brand">CRI CAMPUS THRIFT HUB</div>
          <div class="report-sub">by Classic Resource Innovation Ltd</div>
        </div>
        <div style="text-align:right">
          <div class="report-brand">🛡️ VICX EVIDENCE FILE</div>
          <div class="report-sub">Case ${esc(c.id)} · prepared ${dt(Date.now())}</div>
        </div>
      </div>
      <h2>1. Nature of the case</h2>
      <table class="report-table">
        <tr><td>Allegation</td><td><b>Payment accepted for an item that was never delivered (non-delivery fraud)</b></td></tr>
        <tr><td>Item</td><td>${esc(c.itemTitle)}</td></tr>
        <tr><td>Amount paid (held in escrow)</td><td><b>${naira(c.amount)}</b> — transaction total held in CRI escrow</td></tr>
        <tr><td>Payment recorded</td><td>${dt(c.paidAt)}</td></tr>
        <tr><td>Case opened</td><td>${dt(c.createdAt)}</td></tr>
        <tr><td>Case status</td><td><b>${esc(c.status).toUpperCase()}</b>${c.resolution ? ' — ' + esc(c.resolution) : ''}</td></tr>
      </table>
      <h2>2. Complainant (buyer)</h2>
      <table class="report-table">
        <tr><td>Name</td><td>${esc(d.reporter ? d.reporter.name : '—')}</td></tr>
        <tr><td>Email</td><td>${esc(d.reporter ? d.reporter.email : '—')}</td></tr>
      </table>
      <h2>3. Accused (seller)</h2>
      <table class="report-table">
        <tr><td>Name</td><td><b>${esc(ev.accusedName)}</b></td></tr>
        <tr><td>Email</td><td>${esc(ev.accusedEmail)}</td></tr>
        <tr><td>Phone on file</td><td>${esc(ev.accusedPhone || 'not provided')}</td></tr>
        <tr><td>Account status</td><td>${ev.accusedSuspended === 'account deleted' ? 'DELETED by the user (recorded by VICX at deletion)' : ev.accusedSuspended ? 'SUSPENDED' : 'active'}</td></tr>
        <tr><td>GPS location (voluntarily shared)</td><td>${ev.gpsLocation ? ev.gpsLocation.lat.toFixed(5) + ', ' + ev.gpsLocation.lon.toFixed(5) + ' (±' + ev.gpsLocation.accuracy + 'm) — shared ' + dt(ev.gpsLocation.at) : 'not shared'}</td></tr>
        <tr><td>Current GPS (if account still active)</td><td>${d.accusedNowLocation ? d.accusedNowLocation.lat.toFixed(5) + ', ' + d.accusedNowLocation.lon.toFixed(5) : '—'}</td></tr>
      </table>
      <h2>4. Devices used by the accused</h2>
      <table class="report-table">
        <tr><th>Device / browser</th><th>Device fingerprint</th></tr>
        ${ev.devices.map(dev => `<tr><td>${esc(dev)}</td><td>—</td></tr>`).join('')}
        ${ev.deviceIds.map(id => `<tr><td>(fingerprinted device)</td><td><code>${esc(id)}</code></td></tr>`).join('') || ''}
      </table>
      ${ev.deviceIds.length ? `<p class="report-note">Devices with the fingerprints above are blacklisted${c.status === 'confirmed' ? '' : ' (will be blacklisted if the case is confirmed)'} — VICX automatically alerts administrators if they return.</p>` : ''}
      <h2>5. IP addresses &amp; locations</h2>
      <table class="report-table">
        <tr><th>IP address</th><th>Location (IP geolocation)</th><th>Network / ISP</th><th>Coordinates</th></tr>
        ${locLines || '<tr><td colspan="4">—</td></tr>'}
      </table>
      <p class="report-note">IP geolocation indicates the network's registered area — the ISP can provide the exact subscriber identity upon a lawful request from law enforcement. Coordinates above can be entered directly into mapping tools.</p>
      ${ev.linkedAccounts.length ? `<h2>6. Linked accounts (same IP)</h2><p class="report-note">${ev.linkedAccounts.map(esc).join(' · ')}</p>` : ''}
      <h2>${ev.linkedAccounts.length ? 7 : 6}. Communication record</h2>
      <table class="report-table">
        <tr><td>Messages sent by accused</td><td>${ev.messagesFromSeller}</td></tr>
        <tr><td>Messages sent by complainant</td><td>${ev.messagesFromBuyer}</td></tr>
        <tr><td>Accused's last reply</td><td>${ev.lastSellerMessageAt ? dt(ev.lastSellerMessageAt) : '<b>NEVER REPLIED</b>'}</td></tr>
      </table>
      <h2>${ev.linkedAccounts.length ? 8 : 7}. Complainant's statement</h2>
      <p class="report-quote">“${esc(c.statement)}”</p>
      <div class="report-foot">
        This evidence file was generated automatically by the VICX anti-fraud system of CRI Campus Thrift Hub
        (Classic Resource Innovation Ltd) from records collected under the Terms &amp; Conditions the accused agreed to
        at sign-up (version ${esc((c.evidence.accusedTncVersion) || '1.x')}). Data is available in full to law enforcement upon lawful request.
      </div>
    </div>
  </div>`;
}

/* ---------------- view: privacy ---------------- */
function viewPrivacy() {
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Legal · Version 3.0</span>
      <h1>Privacy Policy</h1>
      <p>How Classic Resource Innovation Ltd, operator of CRI Campus Thrift Hub, handles information about members and visitors.</p>
      ${supportHtml()}
    </div>
    <div class="policy-card">
      <h2>1. Who controls your data</h2>
      <p>Classic Resource Innovation Ltd operates CRI Campus Thrift Hub. For privacy questions, access requests, corrections or deletion requests, contact <a href="mailto:classicresourceinnovationltd@gmail.com">classicresourceinnovationltd@gmail.com</a> or call/WhatsApp <a href="tel:07040755204">07040755204</a>.</p>
      <h2>2. Information we collect</h2>
      <ul>
        <li><b>Account information:</b> name, email, optional phone number, profile image, institution, campus and broad location details you choose to provide.</li>
        <li><b>Marketplace information:</b> listings, photographs, videos, prices, offers, messages, bookings, delivery details, reviews, notifications and support/dispute records.</li>
        <li><b>Payment and payout records:</b> payment references, amounts, status, masked recipient details and provider event records. Paystack handles card, bank and sensitive payment credentials; CRI does not store full card numbers or full bank account numbers.</li>
        <li><b>Security information:</b> IP address, browser/device signals, sign-in events and failed sign-in attempts. Approximate location is collected only when you choose to share it.</li>
        <li><b>Technical information:</b> session cookies, local preferences and basic logs needed to keep the website secure and usable.</li>
      </ul>
      <h2>3. Why we use it</h2>
      <p>We use information to create and secure accounts, publish listings, provide messages and notifications, process bookings and payments, hold and release transaction records, verify payout recipients, prevent fraud and account takeover, investigate disputes, provide support, improve reliability, comply with legal obligations and protect members.</p>
      <h2>4. Payment providers and service providers</h2>
      <p>Paystack processes payment collections and, where enabled, seller transfers under its own terms and privacy documentation. Supabase provides database/authentication infrastructure and Render hosts the application. We share only the information needed for the relevant service, such as payment amount/reference or payout recipient details. We do not sell member personal information.</p>
      <h2>5. Security safeguards</h2>
      <p>CRI uses HTTPS, secure HTTP-only session cookies, salted password hashing, access controls, rate limits, security headers, restricted server-side database access and redacted provider event records. No internet service is completely risk-free, so protect your password, sign out of shared devices and report suspicious activity immediately.</p>
      <h2>6. Fraud and safety records</h2>
      <p>Security signals are restricted to authorised personnel and used proportionately for fraud prevention, disputes, account protection and lawful requests. We may preserve relevant evidence after an account is closed when needed to prevent repeat abuse, resolve a financial dispute or meet a legal obligation. We do not use security data for unrelated advertising.</p>
      <h2>7. Retention</h2>
      <p>We keep active-account and marketplace information while needed to provide the service. Payment, payout, accounting, dispute and fraud records may be retained for the period needed for settlement, chargeback, safety and legal obligations. When information is no longer needed, we aim to delete it, anonymise it or securely restrict access.</p>
      <h2>8. Your choices</h2>
      <p>You can update profile information, change your password, manage notification preferences, decline optional location sharing, request access or correction, and request account deletion. Deletion does not erase records that must be retained for an active transaction, financial reconciliation, fraud prevention or legal compliance. Contact support and include the email on the account; we may verify ownership before responding.</p>
      <h2>9. Children and lawful use</h2>
      <p>CRI is intended for students who can lawfully create an account and enter marketplace transactions where they live. If you are not legally able to use the service independently, use it only with the required parent, guardian or institutional permission.</p>
      <h2>10. Updates</h2>
      <p>We may update this policy when the product, providers, law or security practices change. The version and effective date shown on the published policy will be updated, and material changes will be communicated where appropriate.</p>
      <p class="policy-note"><b>Last reviewed:</b> 13 November 2026 · This policy is written in plain language for launch review. Obtain local legal advice before relying on it as a complete statutory notice.</p>
    </div>
  </div>`;
}

/* ---------------- card click binding ---------------- */
function bindCards() {
  $$('[data-item]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-edit],[data-toggle],[data-delete],.text-button')) return;
      nav('item', el.dataset.item);
    });
  });
}

/* ---------------- mobile menu ---------------- */
function openMobileMenu() {
  const root = $('#modalRoot');
  const links = me
    ? [['market', '🛍️ Market'], ['free', '🎁 Free Corner'], ['need', '🔎 I Need It'], ['rewards', '⭐ Campus Rewards'], ['messages', '💬 Messages'], ['bookings', '🗓️ Bookings'], ['wallet', '👛 Wallet'], ['my-listings', '📦 My listings'], ['account', '👤 Account'], ['sell', '＋ Sell an item'], ...(isAdmin ? [['admin', '🛠️ Admin'], ['vicx', '🛡️ VICX']] : [])]
    : [['home', '🏠 Home'], ['privacy', '🔒 Privacy']];
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" style="width:min(380px,100%)">
      <button class="modal-close" id="mmClose" aria-label="Close">×</button>
      <h2 style="font-size:19px">Menu</h2>
      <div style="display:flex;flex-direction:column;gap:7px;margin-top:14px">
        ${links.map(([n, l]) => `<button class="button button-quiet" data-nav="${n}" style="justify-content:flex-start">${l}</button>`).join('')}
        ${me ? '<button class="button button-accent" id="mmInvite" style="justify-content:flex-start">🤝 Invite someone to join</button><button class="button button-danger" id="mmSignout">Sign out</button>' : '<button class="button button-primary" id="mmSignin">Sign in / Join</button>'}
      </div>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#mmClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $$('[data-nav]', root).forEach(b => { b.onclick = () => close(); });
  if ($('#mmInvite')) $('#mmInvite').onclick = () => { close(); shareInvite(); };
  if ($('#mmSignout')) $('#mmSignout').onclick = async () => { await api('/api/auth/signout', { method: 'POST' }); me = null; isAdmin = false; setClientSessionToken(''); close(); nav('home'); };
  if ($('#mmSignin')) $('#mmSignin').onclick = () => { close(); openAuth('signin'); };
}

/* ---------------- boot ---------------- */
document.addEventListener('click', e => {
  const navBtn = e.target.closest('[data-nav]');
  if (navBtn && !e.target.closest('#modalRoot')) {
    e.preventDefault();
    nav(navBtn.dataset.nav);
    return;
  }
  const card = e.target.closest('[data-item]');
  if (card && !e.target.closest('.text-button')) {
    e.preventDefault();
    if (!me) { openAuth('signin'); return; }
    nav('item', card.dataset.item);
  }
});
$('#mobileMenuBtn').onclick = openMobileMenu;
window.addEventListener('hashchange', route);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstallPrompt = e; renderNav(); });
window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; toast('CRI Campus Thrift Hub is installed.'); renderNav(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) refreshNotifications(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

(async function boot() {
  try {
    const [s, m, dir] = await Promise.all([api('/api/settings'), api('/api/me'), api('/api/directory').catch(() => directory)]);
    settings = { ...settings, ...s, sellerCommissionRate: 2.5, commissionRate: 2.5, buyerRateAfterFree: 1, buyerFreePurchases: 3, buyerCommissionRate: Number(s.buyerCommissionRate ?? 0) };
    directory = dir || directory;
    me = m.user;
    if (!me) setClientSessionToken('');
    isAdmin = !!m.admin;
    const oauthParams = new URL(window.location.href).searchParams;
    const oauthError = oauthParams.get('oauth_error');
    const oauthSuccess = oauthParams.get('oauth') === 'success';
    if (oauthError || oauthSuccess) {
      history.replaceState({}, '', window.location.pathname + window.location.hash);
      setTimeout(() => toast(oauthError || 'Social sign-in successful. Welcome to CRI Campus Thrift Hub! 🎉', !!oauthError), 100);
    }
    const paymentReference = new URL(window.location.href).searchParams.get('paystack_reference');
    if (paymentReference && me) {
      try {
        await api('/api/payments/verify', { method: 'POST', body: { reference: paymentReference } });
        history.replaceState({}, '', window.location.pathname + window.location.hash);
        setTimeout(() => toast('Paystack payment verified — your money is now protected in escrow. 🔒'), 100);
      } catch (e) {
        history.replaceState({}, '', window.location.pathname + window.location.hash);
        setTimeout(() => toast(e.message, true), 100);
      }
    }
  } catch (e) { console.error(e); }
  renderNav();
  route();
})();
