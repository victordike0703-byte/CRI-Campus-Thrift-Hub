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
  const d = Date.now() - ts;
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

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: {
      'X-VICX-Device': vicxDevice(),
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin'
  });
  let data = {};
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) {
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
let settings = { commissionRate: 5, categories: [], conditions: [], paystackEnabled: false };
let marketFilters = { search: '', category: 'All', condition: 'All', sort: 'newest' };
let chatPoll = null;
let itemTimer = null;
let hero3dStop = null;

/* ---------------- theme ---------------- */
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('cri-theme', t); } catch (e) {}
}
applyTheme((() => { try { return localStorage.getItem('cri-theme') || 'light'; } catch (e) { return 'light'; } })());

/* ---------------- router ---------------- */
const routes = {
  '': { view: viewHome, public: true },
  'market': { view: viewMarket },
  'item': { view: viewItem },
  'sell': { view: viewSell },
  'my-listings': { view: viewMyListings },
  'messages': { view: viewMessages },
  'bookings': { view: viewBookings },
  'wallet': { view: viewWallet },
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
  if (hero3dStop) { try { hero3dStop(); } catch (e) {} hero3dStop = null; }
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
  const badge = sold
    ? `<span class="availability-badge sold">SOLD</span>`
    : booked
      ? `<span class="availability-badge booked">🔒 Booked${it.bookedExpiresAt ? ' · ' + esc(fmtRemaining(it.bookedExpiresAt - Date.now())) : ''}</span>`
      : `<span class="availability-badge">${esc(it.condition)}</span>`;
  return `<button class="item-card" data-item="${esc(it.id)}" aria-label="${esc(it.title)}">
    <span class="item-photo">
      ${photo}${sold ? sealHtml() : ''}${badge}
    </span>
    <span class="item-card-body">
      <h3>${esc(it.title)}</h3>
      <span class="price-row">
        <span class="price-tag">${naira(it.price)}</span>
        <span class="commission-note">+ ${naira(it.commission)} fee</span>
      </span>
      <span class="item-meta">
        <span class="meta-chip">${esc(it.category)}</span>
        <span class="meta-chip">${esc(it.condition)}</span>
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
      <button class="nav-link" data-nav="messages">Messages <span class="nav-dot" id="unreadDot" style="display:none">0</span></button>
      <button class="nav-link" data-nav="bookings">Bookings</button>
      <button class="nav-link" data-nav="wallet">Wallet</button>
      <button class="nav-link" data-nav="my-listings">My listings</button>
      ${isAdmin ? '<button class="nav-link" data-nav="admin">Admin</button><button class="nav-link" data-nav="vicx">🛡️ VICX</button>' : ''}`;
    actEl.innerHTML = `
      <button class="theme-toggle" id="themeToggle" title="Toggle light / dark theme" aria-label="Toggle theme">${document.documentElement.getAttribute('data-theme') === 'dark' ? '☀️' : '🌙'}</button>
      <button class="button button-primary" data-nav="sell">＋ Sell an item</button>
      <button class="avatar-chip" data-nav="account" aria-label="My account" title="${esc(me.name)}">${me.avatar ? `<img src="${esc(me.avatar)}" alt="">` : esc(initials(me.name))}</button>`;
    refreshUnread();
  } else {
    navEl.innerHTML = `
      <button class="nav-link" data-nav="home">Home</button>
      <button class="nav-link" data-nav="privacy">Privacy</button>`;
    actEl.innerHTML = `
      <button class="theme-toggle" id="themeToggle" title="Toggle light / dark theme" aria-label="Toggle theme">${document.documentElement.getAttribute('data-theme') === 'dark' ? '☀️' : '🌙'}</button>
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
      <button id="bnSignin"><span class="bn-icon">🔐</span>Sign in</button>`;
    $('#bnSignin').onclick = () => openAuth('signin');
  }
  const tt = $('#themeToggle');
  if (tt) tt.onclick = () => {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    renderNav();
  };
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
      <p class="modal-intro">${isSignup ? 'Create a free account to buy and sell fairly-used items with other students.' : 'Sign in to browse the market and manage your listings.'}</p>
      <div class="auth-error hidden" id="authError"></div>
      <form id="authForm" novalidate>
        ${isSignup ? `
        <div class="form-field">
          <label for="aName">Full name</label>
          <input id="aName" name="name" type="text" placeholder="e.g. Chiamaka Eze" autocomplete="name" maxlength="60" required>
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
          <h4>Terms &amp; Conditions — CRI Campus Thrift Hub (v1.3)</h4>
          <b>1. Accounts.</b> One account per person, with your real name and details you may prove are yours.<br>
          <b>2. Trading.</b> Only legal, fairly-used items you own, described honestly. No fakes, no scams.<br>
          <b>3. Commission fees.</b> A <b>5% commission</b> is charged to <b>both buyer and seller</b> on every transaction. The buyer pays 5% on top of the item price, and the seller pays 5% deducted from their payout. Example: Item priced ₦10,000 → Buyer pays ₦10,500 (₦10,000 + ₦500 commission) → Seller receives ₦9,500 (₦10,000 − ₦500 commission). CRI receives ₦1,000 total commission.<br>
          <b>4. Escrow payments.</b> Buyer payments are <b>held in escrow</b> — the seller can see the payment but <b>cannot withdraw it</b> until the buyer confirms receiving the item. On confirmation the seller receives the price minus 5% commission, and CRI receives the commission. Bookings hold items for 24 hours pending payment.<br>
          <b>5. VICX anti-fraud tracking.</b> The <b>VICX</b> system records your <b>phone number, IP address, devices (including a device fingerprint), sign-in and sign-out history (including failed attempts)</b>, key activity, and — if you choose to share it — your <b>GPS location</b>. Used <b>only</b> to investigate fraud or misconduct, visible only to administrators, and shared with <b>law enforcement</b> to recover funds where required.<br>
          <b>6. Non-delivery fraud.</b> Taking payment without delivering is fraud. Confirmed fraudsters are suspended, the buyer's escrow is refunded, and their <b>devices and IPs are blacklisted</b> — VICX alerts administrators if they ever return.<br>
          <b>7. Deleting your account does not erase VICX records.</b><br>
          <b>8. Safety.</b> Meet in public campus places and inspect items before confirming receipt.<br>
          <em>Full terms are available under “Terms” in the footer of every page.</em>
        </div>
        <div class="tnc-check">
          <input type="checkbox" id="aTnc">
          <label for="aTnc">✅ I have read and agree to these Terms &amp; Conditions — including <b>escrow</b> payment protection and <b>VICX</b> tracking of my phone number, IP address, devices and (if I share it) location, for fraud prevention and fund recovery. If I do not agree, I cannot create an account.</label>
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
        ? { name: $('#aName').value, email: $('#aEmail').value, password: $('#aPass').value, tnc: true }
        : { email: $('#aEmail').value, password: $('#aPass').value };
      const d = await api('/api/auth/' + (isSignup ? 'signup' : 'signin'), { method: 'POST', body });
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
  setTimeout(() => $(isSignup ? '#aName' : '#aEmail').focus(), 60);
}

/* ---------------- view: home ---------------- */
async function viewHome() {
  const [stats, feat] = await Promise.all([
    api('/api/stats'),
    api('/api/items?featured=6').catch(() => ({ items: [] }))
  ]);
  const catOpts = ['All', ...settings.categories].map(c => `<option>${esc(c)}</option>`).join('');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <section class="home-hero">
      <div class="home-hero-shade"></div>
      <div class="home-hero-inner">
        <div class="home-hero-copy">
          <span class="eyebrow home-hero-eyebrow"><i></i>CRI · Classic Resource Innovation Ltd</span>
          <h1>Buy smart, sell fast —<br>everything <span>fairly used.</span></h1>
          <p>The student marketplace for textbooks, gadgets, furniture and everyday essentials. Every listing shows its price tag and the exact commission charged — no surprises.</p>
          <form class="home-hero-search" id="heroSearch">
            <div class="form-field">
              <label for="hsCat">Category</label>
              <select id="hsCat">${catOpts}</select>
            </div>
            <div class="form-field">
              <label for="hsQ">What are you looking for?</label>
              <input id="hsQ" type="text" placeholder='e.g. "engineering textbook", "fan", "sneakers"'>
            </div>
            <button class="button button-primary home-search-button" type="submit">Browse the market</button>
          </form>
        </div>
        <div class="hero-art" aria-hidden="true">
          <div class="hero-art-map"></div>
          <div class="hero-3d" id="hero3d"></div>
          <div class="hero-tag t1"><b>📐 Textbook</b><small>₦4,500 · Like new</small></div>
          <div class="hero-tag t2"><b>💻 Laptop</b><small>₦95,000 · Fairly used</small></div>
          <div class="hero-tag t3"><b>👟 Sneakers</b><small>₦12,000 · Fairly used</small></div>
          <div class="hero-tag t4"><b>🎧 Headphones</b><small>₦8,000 · Like new</small></div>
          <span class="hero-3d-hint">drag ✦ click a crystal ✦ scroll to scatter</span>
        </div>
      </div>
    </section>

    <div class="home-stats">
      <div class="stat-card"><span class="stat-icon">🛍️</span><div><h3>${stats.items}</h3><p>items on the market</p></div></div>
      <div class="stat-card"><span class="stat-icon">🎓</span><div><h3>${stats.students}</h3><p>students trading</p></div></div>
      <div class="stat-card"><span class="stat-icon">✅</span><div><h3>${stats.sold}</h3><p>items re-homed</p></div></div>
    </div>

    <section style="margin-top:38px">
      <div class="section-heading">
        <div>
          <span class="eyebrow"><i></i>Fresh on the market</span>
          <h2>Latest listings</h2>
          <p>Newest fairly-used items from students on campus.</p>
        </div>
        <button class="button button-quiet" data-nav="market">View all items</button>
      </div>
      <div class="item-grid">${feat.items.map(itemCardHtml).join('') || emptyState('📦', 'Nothing listed yet', 'Be the first to sell something — your listing will appear right here.')}</div>
    </section>

    <section style="margin-top:38px">
      <div class="section-heading">
        <div>
          <span class="eyebrow"><i></i>How it works</span>
          <h2>Selling is simple, buying is honest</h2>
        </div>
      </div>
      <div class="how-grid">
        <div class="how-card"><span class="how-num">1</span><h3>Snap &amp; list</h3><p>Take photos of your fairly-used item, add a price tag and post it in under two minutes. The commission is calculated for you.</p></div>
        <div class="how-card"><span class="how-num">2</span><h3>Browse &amp; chat</h3><p>Buyers sign in, explore the market and message sellers directly to ask questions or negotiate.</p></div>
        <div class="how-card"><span class="how-num">3</span><h3>Pay safely — escrow</h3><p>Book it, pay, and your money is <b>held in escrow</b>: the seller only gets paid after you confirm you've received the item. Sold items carry the official CRI SOLD seal.</p></div>
      </div>
    </section>

    <section class="cta-band">
      <div>
        <h2>Got something you no longer use?</h2>
        <p>Turn it into cash for the next semester. Listing is free — a transparent ${settings.commissionRate}% commission is charged on every sale.</p>
      </div>
      <button class="button button-accent" data-nav="sell" style="position:relative">＋ Sell an item</button>
    </section>
  </div>`;

  $('#heroSearch').onsubmit = e => {
    e.preventDefault();
    marketFilters = { search: $('#hsQ').value.trim(), category: $('#hsCat').value, condition: 'All', sort: 'newest' };
    if (me) nav('market'); else { openAuth('signup'); }
  };
  bindCards();
  mountHero3D();
}

/* ---------------- 3D hero + card tilt ---------------- */
const scriptLoads = {};
function loadScript(src) {
  if (scriptLoads[src]) return scriptLoads[src];
  scriptLoads[src] = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => { delete scriptLoads[src]; reject(new Error('failed to load ' + src)); };
    document.head.appendChild(s);
  });
  return scriptLoads[src];
}

function mountHero3D() {
  const el = $('#hero3d');
  if (!el) return;
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || hero3dStop) return; // static hero for reduced-motion users
  Promise.all([loadScript('/vendor/three.min.js'), loadScript('/hero3d.js?v=2')])
    .then(() => {
      if (!document.body.contains(el)) return; // user already navigated away
      hero3dStop = window.initHero3D(el) || null;
    })
    .catch(() => { /* CDN-free local files — if even these fail, CSS hero stands */ });
}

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
  const q = new URLSearchParams({ search: f.search, category: f.category, condition: f.condition, sort: f.sort, includeSold: '1' });
  const d = await api('/api/items?' + q.toString());
  const catOpts = ['All', ...settings.categories].map(c => `<option ${c === f.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const condOpts = ['All', ...settings.conditions].map(c => `<option ${c === f.condition ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>The market</span>
      <h1>Browse fairly-used items</h1>
      <p>Every price tag includes a clear ${settings.commissionRate}% marketplace commission, shown before you buy.</p>
    </div>
    <div class="market-toolbar">
      <div class="feed-search">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>
        <input id="mkQ" type="text" placeholder="Search items…" value="${esc(f.search)}" aria-label="Search items">
      </div>
      <select class="pill-select" id="mkCat" aria-label="Category">${catOpts}</select>
      <select class="pill-select" id="mkCond" aria-label="Condition">${condOpts}</select>
      <select class="pill-select" id="mkSort" aria-label="Sort">
        <option value="newest" ${f.sort === 'newest' ? 'selected' : ''}>Newest first</option>
        <option value="price-asc" ${f.sort === 'price-asc' ? 'selected' : ''}>Price: low → high</option>
        <option value="price-desc" ${f.sort === 'price-desc' ? 'selected' : ''}>Price: high → low</option>
      </select>
    </div>
    <p class="result-count" id="mkCount">${d.items.length} item${d.items.length === 1 ? '' : 's'} found</p>
    <div class="item-grid" id="mkGrid">${d.items.map(itemCardHtml).join('') || emptyState('🔍', 'No items match', 'Try a different search, category or condition.')}</div>
  </div>`;
  const rerun = () => {
    marketFilters = { search: $('#mkQ').value.trim(), category: $('#mkCat').value, condition: $('#mkCond').value, sort: $('#mkSort').value };
    viewMarket();
  };
  let deb;
  $('#mkQ').oninput = e => { clearTimeout(deb); deb = setTimeout(() => { marketFilters.search = e.target.value.trim(); viewMarket(); }, 380); };
  $('#mkCat').onchange = rerun;
  $('#mkCond').onchange = rerun;
  $('#mkSort').onchange = rerun;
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
  const photoHtml = main.length
    ? `<img src="${esc(main[0])}" id="galleryMain" alt="${esc(it.title)}">`
    : `<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='600'%3E%3Crect width='800' height='600' fill='%23eef1ec'/%3E%3Ctext x='400' y='310' font-size='90' text-anchor='middle' fill='%23b7c4b9' font-family='Arial'%3E%F0%9F%93%A6%3C/text%3E%3C/svg%3E" alt="">`;

  /* status panel: sold / booked (buyer, seller, or other student) */
  const bkSt = bk ? bk.status : null; // active | paid | delivered
  const inEscrow = bkSt === 'paid' || bkSt === 'delivered';
  let statusBlock = '';
  if (sold) {
    statusBlock = `<div class="notice-card"><strong>✅ This item is sold</strong><p>It now carries the official CRI SOLD seal. Browse the market for something similar.</p></div>`;
  } else if (booked && bk && bk.isMine && bkSt === 'active') {
    statusBlock = `
      <div class="booked-panel">
        <h4>⏳ Your booking — payment window</h4>
        <div class="booked-countdown" data-countdown>…</div>
        <p>You owe <b>${naira(it.total)}</b> (${naira(it.price)} price + ${naira(it.commission)} commission).${it.paymentNote ? '<br>💳 ' + esc(it.paymentNote) : ''}${it.seller && it.seller.phone ? '<br>📞 ' + esc(it.seller.phone) : ''}</p>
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
        <h4>🔒 ${bkSt === 'delivered' ? 'Item delivered — please confirm' : 'Payment held in escrow'}</h4>
        <p>You paid <b>${naira(it.total)}</b> on <b>${new Date(bk.paidAt || Date.now()).toLocaleString('en-GB', { date: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b>. The seller can see the payment but <b>cannot withdraw it</b> — the money is only released when you confirm you have received the item.</p>
        ${bkSt === 'delivered' ? '<p>📦 The seller marked this item as delivered. Check it carefully, then confirm to release the payment.</p>' : '<p>Waiting for the seller to deliver the item.</p>'}
        <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:8px">
          <button class="button button-primary" data-release="${esc(bk.id)}" data-price="${it.price}" data-fee="${it.commission}" data-seller="${it.sellerReceives}" data-seller-fee="${it.sellerCommission}" data-total="${it.total}">✅ Confirm item received</button>
          <button class="button button-danger" data-report="${esc(bk.id)}" data-itemtitle="${esc(it.title)}">⚠ Report a problem</button>
        </div>
        <p style="margin-top:9px;font-size:10.5px">Seller gone silent or item never arrived? Open a case — your money stays frozen in escrow while it is investigated.</p>
      </div>`;
  } else if (booked && own && bk) {
    statusBlock = `
      <div class="booked-panel">
        <h4>${inEscrow ? '🔒 Payment held in escrow' : '🔒 Booked — awaiting payment'}</h4>
        ${inEscrow ? '' : '<div class="booked-countdown" data-countdown>…</div>'}
        <p>Booked by <b>${esc(bk.buyerName || 'a student')}</b>.${inEscrow
          ? ` Their payment of <b>${naira(it.total)}</b> is <b>held in escrow</b> — you will receive <b>${naira(it.price)}</b> in your wallet once they confirm receiving the item (${naira(it.commission)} commission goes to CRI). Deliver the item, then mark it delivered.`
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
      <button class="button button-primary" id="editPriceBtn">Edit price</button>
      <button class="button button-quiet" id="toggleSoldBtn">${sold ? 'Mark as available' : 'Mark as sold'}</button>
      <button class="button button-danger" id="deleteItemBtn">Delete listing</button>
      <a class="button button-quiet" href="#/my-listings" style="text-decoration:none">Go to my listings</a>`;
  } else if (!sold) {
    actions = `
      ${booked ? '' : '<button class="button button-primary" id="bookBtn">🗓️ Book for 24 hours</button>'}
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
            <h4>💰 Price breakdown</h4>
            <dl>
              <dt>Price tag</dt><dd>${naira(it.price)}</dd>
              <dt>Buyer commission (5%)</dt><dd>${naira(it.buyerCommission || it.commission)}</dd>
              <div class="grand"><dt>Buyer pays</dt><dd>${naira(it.totalBuyerPays || it.total)}</dd></div>
              <dt>Seller commission (5%)</dt><dd>−${naira(it.sellerCommission)}</dd>
              <div class="grand"><dt>Seller receives after confirmation</dt><dd>${naira(it.sellerReceives)}</dd></div>
            </dl>
          </div>
          ${statusBlock}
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
  const paystackPay = $('#paystackPayBtn');
  if (paystackPay) paystackPay.onclick = async () => {
    paystackPay.disabled = true; paystackPay.textContent = 'Opening Paystack…';
    try {
      const p = await api('/api/payments/initialize', { method: 'POST', body: { bookingId: bk.id } });
      window.location.href = p.authorizationUrl;
    } catch (e) { paystackPay.disabled = false; paystackPay.textContent = '💳 Pay securely with Paystack'; toast(e.message, true); }
  };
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
          <dt>Seller payout after 5% fee</dt><dd>${naira(d.seller || (Number(d.price) - Number(d.fee)))}</dd>
          <dt>Buyer commission (5%)</dt><dd>${naira(d.fee)}</dd>
          <dt>Seller commission (5%)</dt><dd>${naira(d.sellerFee || Number(d.price) * 0.05)}</dd>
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
      await api('/api/bookings/' + d.release, { method: 'PATCH', body: { action: 'release' } });
      close();
      toast('Payment released — the seller has been paid and the item is SOLD. 🎉');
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

function confirmBook(it) {
  const root = $('#modalRoot');
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <button class="modal-close" id="cbClose" aria-label="Close">×</button>
      <span class="eyebrow"><i></i>Booking</span>
      <h2>${esc(it.title)}</h2>
      <p class="modal-intro">Reserve this item for 24 hours and pay before the timer ends.</p>
      <div class="commission-preview">
        <h4>💰 You will pay</h4>
        <dl>
          <dt>Price tag</dt><dd>${naira(it.price)}</dd>
          <dt>Commission (${it.commissionRate}%)</dt><dd>${naira(it.commission)}</dd>
          <div class="grand"><dt>Total</dt><dd>${naira(it.total)}</dd></div>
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
      <p class="modal-intro">A new commission is calculated automatically at the current rate.</p>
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
      <p>Add clear photos and an honest price. Buyers see the full cost — price plus commission — upfront.</p>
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
          <label for="sfPrice">Price tag (₦)</label>
          <div class="price-input"><span>₦</span><input id="sfPrice" type="number" min="100" step="50" placeholder="15000" required></div>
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

  function renderPreview() {
    const price = Number($('#sfPrice').value) || 0;
    const buyerFee = Math.round(price * 0.05); // 5% buyer commission
    const sellerFee = Math.round(price * 0.05); // 5% seller commission
    const buyerPays = price + buyerFee;
    const sellerReceives = price - sellerFee;
    $('#sellPreview').innerHTML = price >= 100 ? `
      <h4>💰 Transaction breakdown (5% buyer / 5% seller)</h4>
      <dl>
        <dt>Your price tag</dt><dd>${naira(price)}</dd>
        <dt>Buyer commission (5%)</dt><dd>${naira(buyerFee)}</dd>
        <div class="grand"><dt>Buyer pays</dt><dd>${naira(buyerPays)}</dd></div>
        <dt>Seller commission (5%)</dt><dd>−${naira(sellerFee)}</dd>
        <div class="grand"><dt>You receive</dt><dd>${naira(sellerReceives)}</dd></div>
      </dl>` : `
      <h4>💰 Transaction breakdown (5% buyer / 5% seller)</h4>
      <dl><dt>Your price tag</dt><dd>—</dd><dt>Buyer commission (5%)</dt><dd>—</dd><div class="grand"><dt>Buyer pays</dt><dd>Enter a price to preview</dd></div></dl>`;
  }
  $('#sfPrice').oninput = renderPreview;
  renderPreview();

  $('#sellForm').onsubmit = async e => {
    e.preventDefault();
    const title = $('#sfTitle').value.trim();
    const price = Number($('#sfPrice').value);
    if (title.length < 3) return toast('Give your item a clear title.', true);
    if (!photos.length) return toast('Add at least one photo — listings with photos sell faster.', true);
    if (!(price >= 100)) return toast('Enter a price of at least ₦100.', true);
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
          title, price,
          category: $('#sfCat').value,
          condition: $('#sfCond').value,
          description: $('#sfDesc').value.trim(),
          paymentNote: $('#sfPay').value.trim(),
          photos: uploadPhotos,
          videoUrl: video || null
        }
      });
      toast('Listing published! 🎉');
      nav('item', d.item.id);
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false; btn.textContent = 'Post my listing';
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
          <p>${naira(it.price)} + ${naira(it.commission)} commission (${it.commissionRate}%) · ${timeAgo(it.createdAt)}</p>
          <div class="order-breakdown">
            <span class="condition-badge" data-condition="${esc(it.condition)}">${esc(it.condition)}</span>
            <span class="status-badge ${it.status === 'sold' ? 'status-completed' : it.status === 'booked' ? 'status-active' : 'status-accepted'}"><i></i>${it.status === 'sold' ? 'Sold ✓' : it.status === 'booked' ? 'Booked ⏳' : 'Available'}</span>
            ${it.status === 'booked' && it.bookedExpiresAt ? `<span>⏳ ${fmtRemaining(it.bookedExpiresAt - Date.now())} to payment</span>` : ''}
            <button class="text-button" data-item="${esc(it.id)}" style="margin-left:6px">View page</button>
          </div>
        </div>
        <div class="order-side">
          <button class="button button-quiet button-small" data-edit="${esc(it.id)}" data-price="${it.price}">Edit price</button>
          <button class="button button-quiet button-small" data-toggle="${esc(it.id)}" data-status="${it.status}">${it.status === 'sold' ? 'Mark available' : 'Mark sold'}</button>
          <button class="button button-danger button-small" data-delete="${esc(it.id)}">Delete</button>
        </div>
      </div>`).join('') : emptyState('📦', 'You have no listings yet', 'When you list an item, it appears here so you can manage it.', 'Sell your first item', 'sell')}
  </div>`;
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
  const labels = { active: 'Booked ⏳', paid: '🔒 In escrow', delivered: '📦 Delivered', released: '✓ Paid out', confirmed: '✓ Completed', refunded: '↩ Refunded', expired: 'Expired · released', declined: 'Declined', cancelled: 'Cancelled' };
  const card = (b, side) => {
    const kase = caseByBooking[b.id];
    return `
    <div class="order-card">
      <img class="order-thumb" src="${(b.itemPhotos && b.itemPhotos[0]) || 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2296%22 height=%2276%22%3E%3Crect width=%2296%22 height=%2276%22 fill=%22%23eef1ec%22/%3E%3C/svg%3E'}" alt="">
      <div class="order-copy">
        <h3>${esc(b.itemTitle)}</h3>
        <p>${side === 'buyer' ? 'From ' + esc(b.seller ? b.seller.name : 'seller') : 'Booked by ' + esc(b.buyer ? b.buyer.name : 'buyer')} · ${timeAgo(b.createdAt)}</p>
        <div class="order-breakdown">
          <span>Price ${naira(b.price)}</span><span>Fee ${naira(b.commission)}</span><span>Total ${naira(b.total)}</span>
          ${b.status === 'active' ? `<span>⏳ ${fmtRemaining(b.remaining)} to pay</span>` : ''}
          ${(b.status === 'paid' || b.status === 'delivered') ? `<span>🔒 escrow</span>` : ''}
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
        ${side === 'buyer' && (b.status === 'paid' || b.status === 'delivered') ? `
          <button class="button button-primary button-small" data-release2="${esc(b.id)}" data-price="${b.price}" data-fee="${b.commission}" data-seller="${b.sellerReceives || (Number(b.price) - Number(b.sellerCommission || b.commission))}" data-seller-fee="${b.sellerCommission || b.commission}" data-total="${b.total}" data-title="${esc(b.itemTitle)}">✅ Confirm received</button>
          ${!kase ? `<button class="button button-danger button-small" data-report="${esc(b.id)}" data-itemtitle="${esc(b.itemTitle)}">⚠ Report</button>` : ''}` : ''}
        ${side === 'seller' && b.status === 'paid' ? `
          <div style="margin-top:8px">${b.deliveryDetails ? deliveryDetailsHtml(b) : deliveryFormHtml(b)}</div>
          <button class="button button-primary button-small" data-bk="delivered" data-id="${esc(b.id)}">📦 Mark delivered</button>` : ''}
        ${side === 'seller' && b.status === 'active' ? `
          <button class="button button-danger button-small" data-bk="decline" data-id="${esc(b.id)}">Decline</button>` : ''}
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
    ${incoming.length ? incoming.map(b => card(b, 'seller')).join('') : emptyState('📥', 'No bookings on your items yet', 'When a student books your item, confirm their payment here to place the SOLD seal.')}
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
  $$('[data-release2]').forEach(b => b.onclick = () => confirmRelease({ release: b.dataset.release2, price: b.dataset.price, fee: b.dataset.fee, seller: b.dataset.seller, sellerFee: b.dataset.sellerFee, total: b.dataset.total }, b.dataset.title));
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
  const d = await api('/api/wallet');
  // Keep the wallet screen safe if an older server response is cached.
  d.balance = Number(d.balance || 0);
  d.ledger = Array.isArray(d.ledger) ? d.ledger : [];
  d.withdrawals = Array.isArray(d.withdrawals) ? d.withdrawals : [];
  d.escrowHeldBookings = Array.isArray(d.escrowHeldBookings) ? d.escrowHeldBookings : [];
  d.escrowIncoming = Number(d.escrowIncoming || 0);
  const LED = {
    escrow_release: ['🔒 Escrow released', 'ok'], escrow_refund: ['↩ Escrow refunded', 'ok'],
    withdrawal_requested: ['🏧 Withdrawal requested', 'muted'], withdrawal_denied: ['↩ Withdrawal denied — returned', 'muted']
  };
  $('#screen').innerHTML = `
  <div class="page-shell">
    <div class="page-intro">
      <span class="eyebrow"><i></i>Escrow wallet</span>
      <h1>My wallet</h1>
      <p>Money from completed sales lands here after the buyer confirms receipt. Request a withdrawal and the administrator pays it out.</p>
    </div>
    <div class="wallet-grid">
      <div class="wallet-card">
        <h2>💰 Available balance</h2>
        <p class="wallet-sub">Ready to withdraw</p>
        <div class="wallet-amount">${naira(d.balance)}</div>
        <form id="wdForm" style="margin-top:13px">
          <div class="form-field">
            <label for="wdAmt">Withdraw amount (min ₦500)</label>
            <div class="price-input"><span>₦</span><input id="wdAmt" type="number" min="500" step="100" placeholder="5000"></div>
          </div>
          <button class="button button-primary button-wide" type="submit" ${d.balance < 500 ? 'disabled' : ''}>🏧 Request withdrawal</button>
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
    ${d.withdrawals.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>Payouts</span><h2>My withdrawals</h2></div></div>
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
    </table>` : emptyState('👛', 'No wallet activity yet', 'When a buyer confirms receiving your item, your earnings appear here.')}
  </div>`;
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

/* ---------------- view: account ---------------- */
async function viewAccount() {
  const d = await api('/api/items?mine=1&includeSold=1');
  const items = d.items || [];
  const sold = items.filter(i => i.status === 'sold').length;
  const orders = await api('/api/bookings').catch(() => ({ bookings: [] }));
  const bought = orders.bookings.filter(b => b.buyerId === me.id && b.status === 'confirmed').length;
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
            <p style="color:#a84436">Your listings and ongoing bookings will be removed. However, under the Terms &amp; Conditions (v1.1) you agreed to, <b>VICX records — your phone number, IP addresses, devices and activity history — are retained</b> for fraud tracking, and cannot be erased by deleting your account.</p>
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
  </div>`;
  $('#profileForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const d2 = await api('/api/profile', { method: 'PATCH', body: { name: $('#pfName').value, phone: $('#pfPhone').value, bio: $('#pfBio').value } });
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
    me = null; isAdmin = false;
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
      me = null; isAdmin = false;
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
  const [d, fx] = await Promise.all([api('/api/admin/data'), api('/api/vicx/data').catch(() => null)]);
  const s = d.stats;
  const finance = fx ? fx.finance : { commissionBalance: 0, escrowHeld: 0, withdrawals: [], companyLedger: [] };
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
      <p>Oversee the marketplace and set the commission rate charged on every sale.</p>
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

    ${finance.withdrawals.length ? `
    <div class="section-heading" style="margin-top:26px"><div><span class="eyebrow"><i></i>Payouts</span><h2>Withdrawal requests</h2><p>Sellers requesting their escrow earnings.</p></div></div>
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
      <thead><tr><th>Item</th><th>Buyer</th><th>Amount</th><th>Payment</th><th>Requested</th><th></th></tr></thead>
      <tbody>${refundRequests.map(r => `<tr>
        <td><strong>${esc(r.itemTitle)}</strong><br><small style="color:var(--muted)">${esc(r.deliveryDetails ? 'Delivery details provided' : 'No delivery details provided')}</small></td>
        <td><strong>${esc(r.buyerName)}</strong><br><small style="color:var(--muted)">${esc(r.buyerEmail)}</small></td>
        <td><b>${naira(r.total)}</b></td>
        <td>${timeAgo(r.paidAt)}</td>
        <td>${timeAgo(r.refundRequestedAt)}</td>
        <td>
          <button class="button button-primary button-small" data-rr="authorize_refund" data-id="${esc(r.id)}">✅ Authorize refund</button>
          <button class="button button-danger button-small" data-rr="deny_refund" data-id="${esc(r.id)}">Deny</button>
        </td>
      </tr>`).join('')}</tbody>
    </table>` : ''}
    <div class="form-card" style="max-width:none;margin-bottom:26px">
      <span class="eyebrow"><i></i>Settings</span>
      <h2 style="font-size:20px;letter-spacing:-.03em;margin:8px 0 12px">Commission rate</h2>
      <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
        <div class="form-field" style="max-width:220px">
          <label for="adRate">Rate charged to buyers (%)</label>
          <input id="adRate" type="number" min="0" max="50" step="0.5" value="${settings.commissionRate}">
        </div>
        <button class="button button-primary" id="adRateSave">Save rate</button>
      </div>
      <small>Existing listings keep the rate they were posted with. New listings and new orders use the updated rate.</small>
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
        <td>${naira(i.price)}</td><td>${naira(i.commission)} (${i.commissionRate}%)</td>
        <td><span class="status-badge ${i.status === 'sold' ? 'status-completed' : 'status-accepted'}"><i></i>${i.status}</span></td>
        <td><button class="button button-danger button-small" data-adm-del="${esc(i.id)}">Remove</button></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;
  $('#adRateSave').onclick = async () => {
    const rate = Number($('#adRate').value);
    try {
      const r = await api('/api/admin/settings', { method: 'PATCH', body: { commissionRate: rate } });
      settings.commissionRate = r.commissionRate;
      toast('Commission rate set to ' + r.commissionRate + '%.');
    } catch (e) { toast(e.message, true); }
  };
  $$('[data-wd]').forEach(b => b.onclick = async () => {
    try {
      await api('/api/admin/withdrawals/' + b.dataset.id, { method: 'PATCH', body: { action: b.dataset.wd } });
      toast(b.dataset.wd === 'mark_paid' ? 'Withdrawal marked as paid. ✅' : 'Withdrawal denied — amount returned to the wallet.');
      viewAdmin();
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-rr]').forEach(b => b.onclick = async () => {
    const action = b.dataset.rr;
    const label = action === 'authorize_refund'
      ? 'Authorize refunding this buyer? Their escrow payment will be returned.'
      : 'Deny this refund request? The money stays in escrow.';
    if (!confirm(label)) return;
    try {
      await api('/api/admin/refunds/' + b.dataset.id, { method: 'PATCH', body: { action } });
      toast(action === 'authorize_refund' ? 'Refund authorized — buyer has been paid back.' : 'Refund request denied.');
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
      <span class="eyebrow"><i></i>Legal · Version 1.3</span>
      <h1>Terms &amp; Conditions</h1>
      <p>The rules of CRI Campus Thrift Hub, operated by Classic Resource Innovation Ltd. By creating an account you agree to everything on this page — including the <b>5% buyer fee, 5% seller fee and VICX</b> anti-fraud tracking system. If you do not agree, please do not create an account.</p>
    </div>
    <div class="policy-card">
      <h2>1. About the market</h2>
      <p>CRI Campus Thrift Hub is a student marketplace operated by CRI — Classic Resource Innovation Ltd. It connects student sellers with student buyers of fairly-used items. The platform arranges listings, bookings, escrow and messages; it does not own the items. Where Paystack is enabled, payment is processed through Paystack and governed by the escrow rules below.</p>
      <h2>2. Your account</h2>
      <p>You must provide your real full name, a valid email address, and — optionally but recommended — a phone number. One account per person. You are responsible for keeping your password safe and for everything done through your account.</p>
      <h2>3. Trading rules</h2>
      <p>List only legal items you truly own, describe them honestly, and price them fairly. Prohibited: stolen goods, counterfeit items, weapons, drugs, and any form of payment scam. Misleading listings will be removed and repeat offenders suspended.</p>
      <h2>4. Commission, escrow and bookings</h2>
      <p>Every transaction has a <b>5% buyer commission</b> added to the item price and a separate <b>5% seller commission</b> deducted from the seller's payout. For example, a ₦10,000 item means the buyer pays ₦10,500, the seller receives ₦9,500 after delivery is confirmed, and CRI receives ₦1,000 total commission. The exact breakdown is shown before booking.</p>
      <p>When a buyer books an item, it is reserved for 24 hours. After the buyer records payment, the money is held in escrow: the seller can see payment but cannot withdraw it. The seller must promptly provide a phone number, delivery time and meeting location. The seller is paid only after the buyer confirms receipt. If delivery has not happened within 24 hours of payment, the buyer may request a refund; <b>only an administrator can authorize that refund</b>. Completed purchases are stamped with the official SOLD seal.</p>
      <h2>5. VICX — anti-fraud tracking and disclosure</h2>
      <p>To protect honest students from fraud and misconduct, our <b>VICX</b> system (Verified Identity &amp; Connection eXchange) records, for every account:</p>
      <ul>
        <li>the <b>phone number</b> on the account;</li>
        <li>the <b>IP address</b> used at sign-up and at every sign-in;</li>
        <li>the <b>devices and browsers</b> used, including a persistent <b>device fingerprint</b>;</li>
        <li><b>sign-in and sign-out history</b>, including failed sign-in attempts;</li>
        <li>key activity — items posted and bookings made.</li>
      </ul>
      <p>This information is collected <b>only</b> to investigate suspected fraud, scams or misconduct, is visible only to market administrators, and may be shared with law enforcement or the school authorities where the law or an investigation requires it. Accounts created from the same IP address or device may be linked during an investigation. You may view the data tracked about you at any time on your Account page. <b>If you do not agree to this tracking, do not create an account.</b></p>
      <h2>6. Non-delivery fraud &amp; the device blacklist</h2>
      <p>Accepting a buyer's payment without delivering the item is fraud. A buyer who has paid may open a <b>fraud case</b>; VICX then snapshots the seller's phone number, email, IP addresses, devices and message history. If the company confirms the fraud, the seller's account is <b>suspended</b> and their <b>devices and IP addresses are permanently blacklisted</b> — if that device or connection ever returns to the market, even under a new account, VICX automatically raises an alert for the administrators.</p>
      <h2>7. Account deletion does not erase VICX records</h2>
      <p>You may delete your account at any time from your Account page. Deleting removes your listings and ongoing bookings — but <b>not</b> your VICX records (phone, IP addresses, devices, activity, and any record of violations), which are retained under these terms for fraud prevention. Signing up again with a previously deleted email is flagged to the administrators.</p>
      <h2>8. Misconduct and enforcement</h2>
      <p>Fraud, fake listings, harassment, or circumventing the market's rules may lead to immediate suspension, removal of listings, cancellation of bookings, and a permanent VICX record of the violation.</p>
      <h2>9. Safety</h2>
      <p>Meet buyers and sellers in public campus locations during the day, inspect items before paying, and keep conversations inside the market's messages so there is a record if anything goes wrong.</p>
      <h2>10. Changes to these terms</h2>
      <p>We may update these terms as the market grows. Material changes will be announced, and continued use of the market means you accept the updated version.</p>
      <h2>11. Contact</h2>
      <p>Questions about these terms, or a fraud report? Contact the market administrator from your Account page.</p>
    </div>
  </div>`;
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
        <td>${timeAgo(b.at)}</td>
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
        <tr><td>Amount paid (held in escrow)</td><td><b>${naira(c.amount)}</b> (${naira(c.amount - Math.round(c.amount / 11))} price + commission)</td></tr>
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
      <span class="eyebrow"><i></i>Legal</span>
      <h1>Privacy policy</h1>
      <p>How CRI Campus Thrift Hub handles your information.</p>
    </div>
    <div class="policy-card">
      <h2>1. Who we are</h2>
      <p>CRI Campus Thrift Hub is a student marketplace operated by CRI — Classic Resource Innovation Ltd. This policy explains what we collect, why, and the choices you have.</p>
      <h2>2. What we collect</h2>
      <p>We store the account details you give us (name, email, optional phone and photo), the listings you post (photos, price, description), your messages with other users, and your bookings. Passwords are stored only as salted hashes — never in plain text.</p>
      <h2>3. VICX anti-fraud data</h2>
      <p>Under the Terms &amp; Conditions you agreed to at sign-up, our VICX system also records your phone number, the IP address and device used at sign-up and every sign-in (including failed attempts), and key activity such as items posted and bookings made. This is used <b>only</b> to investigate suspected fraud or misconduct, is visible only to market administrators, and may be shared with the authorities where the law requires. You can review everything tracked about you on your Account page.</p>
      <h2>3. How we use it</h2>
      <p>Your name and photo appear next to your listings and in chats so buyers and sellers can recognise each other. Your email is used only for account purposes and is never shown to other users. We never sell your data.</p>
      <h2>4. Your choices</h2>
      <p>You can edit your profile, change your password, or delete your listings at any time from your account page. To have your account erased completely, contact the marketplace administrator.</p>
      <h2>5. Trading safely</h2>
      <p>CRI Campus Thrift Hub connects buyers and sellers and, where Paystack is enabled, routes payments through Paystack escrow. We do not own the items or guarantee their condition. Meet in public campus locations, inspect items before confirming receipt, and keep agreements inside the app's messages.</p>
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
    ? [['market', '🛍️ Market'], ['messages', '💬 Messages'], ['bookings', '🗓️ Bookings'], ['wallet', '👛 Wallet'], ['my-listings', '📦 My listings'], ['account', '👤 Account'], ['sell', '＋ Sell an item'], ...(isAdmin ? [['admin', '🛠️ Admin'], ['vicx', '🛡️ VICX']] : [])]
    : [['home', '🏠 Home'], ['privacy', '🔒 Privacy']];
  root.innerHTML = `
  <div class="modal-backdrop">
    <div class="modal" style="width:min(380px,100%)">
      <button class="modal-close" id="mmClose" aria-label="Close">×</button>
      <h2 style="font-size:19px">Menu</h2>
      <div style="display:flex;flex-direction:column;gap:7px;margin-top:14px">
        ${links.map(([n, l]) => `<button class="button button-quiet" data-nav="${n}" style="justify-content:flex-start">${l}</button>`).join('')}
        ${me ? '<button class="button button-danger" id="mmSignout">Sign out</button>' : '<button class="button button-primary" id="mmSignin">Sign in / Join</button>'}
      </div>
    </div>
  </div>`;
  document.body.classList.add('modal-open');
  const close = () => { root.innerHTML = ''; document.body.classList.remove('modal-open'); };
  $('#mmClose').onclick = close;
  root.querySelector('.modal-backdrop').onclick = e => { if (e.target.classList.contains('modal-backdrop')) close(); };
  $$('[data-nav]', root).forEach(b => { b.onclick = () => close(); });
  if ($('#mmSignout')) $('#mmSignout').onclick = async () => { await api('/api/auth/signout', { method: 'POST' }); me = null; isAdmin = false; close(); nav('home'); };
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

(async function boot() {
  try {
    const [s, m] = await Promise.all([api('/api/settings'), api('/api/me')]);
    settings = s;
    me = m.user;
    isAdmin = !!m.admin;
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
