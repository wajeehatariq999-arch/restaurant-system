// public/js/app.js
// Shared code for every public page. Everything is inside one object called "Rms".
const Rms = (() => {
  'use strict';

  const CART_KEY = 'rms_cart';
  const COOKIE_KEY = 'rms_cookie_ok';
  const PLACEHOLDER = '/assets/images/placeholder.svg';
  const LOGO = '/assets/images/logo.png';
  const LOGO_FALLBACK = '/assets/images/logo-placeholder.svg';

  const state = { info: null, user: null, items: {} };
  let infoPromise = null;
  let userPromise = null;

  // ------------------------------------------------------------
  // small helpers
  // ------------------------------------------------------------
  // Makes text safe before putting it into HTML (stops script injection)
  const esc = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const money = (n) => 'Rs. ' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const $ = (sel, root = document) => root.querySelector(sel);

  // "24:00" -> "12:00 AM"
  function formatTime(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
    if (!m) return t || '';
    let h = Number(m[1]) % 24;
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + m[2] + ' ' + ap;
  }

  // Talks to the server. Returns the JSON, or throws an Error with a readable message.
  async function api(url, options = {}) {
    const opts = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(url, opts);
    } catch (e) {
      throw new Error('Cannot reach the server. Make sure it is running (npm start).');
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* no JSON body */ }
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed (' + res.status + ')');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function getInfo() {
    if (!infoPromise) {
      infoPromise = api('/api/menu/info').catch(() => ({
        restaurant_name: 'Spice Garden Restaurant', phone: '', address: '', open_time: '09:00', close_time: '24:00',
        is_open: true, is_weekend: false, weekend_discount_percent: 40, discount_percent_today: 0,
        tax_percent: 5, delivery_fee: 150, gateways: {}
      })).then((i) => { state.info = i; return i; });
    }
    return infoPromise;
  }

  function getUser() {
    if (!userPromise) {
      userPromise = api('/api/auth/me')
        .then((d) => (d.user ? { ...d.user, dashboard: d.dashboard } : null))
        .catch(() => null)
        .then((u) => { state.user = u; return u; });
    }
    return userPromise;
  }

  // ------------------------------------------------------------
  // toast (small message at the bottom)
  // ------------------------------------------------------------
  function toast(message, type = '') {
    const wrap = $('#toastWrap');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  // ------------------------------------------------------------
  // cart (saved in the browser; the server re-checks prices at checkout)
  // ------------------------------------------------------------
  function getCart() {
    try {
      const c = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      return Array.isArray(c) ? c.filter((i) => i && i.id && i.qty > 0) : [];
    } catch (e) { return []; }
  }
  function saveCart(cart) {
    try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch (e) { /* storage blocked */ }
    document.dispatchEvent(new Event('cart:changed'));
  }
  function addToCart(item, qty = 1) {
    const cart = getCart();
    const found = cart.find((i) => i.id === item.id);
    if (found) found.qty = Math.min(20, found.qty + qty);
    else cart.push({ id: item.id, name: item.name, price: item.price, image_url: item.image_url, prep_minutes: item.prep_minutes, qty: Math.min(20, qty) });
    saveCart(cart);
  }
  function setQty(id, qty) {
    let cart = getCart();
    if (qty <= 0) cart = cart.filter((i) => i.id !== id);
    else cart.forEach((i) => { if (i.id === id) i.qty = Math.min(20, qty); });
    saveCart(cart);
  }
  function clearCart() { saveCart([]); }
  const cartCount = () => getCart().reduce((s, i) => s + i.qty, 0);
  const cartSubtotal = () => getCart().reduce((s, i) => s + i.price * i.qty, 0);

  function openCart() { $('#cartDrawer').classList.add('open'); $('#overlay').classList.add('open'); }
  function closeCart() { $('#cartDrawer').classList.remove('open'); $('#overlay').classList.remove('open'); }

  function renderCart() {
    const body = $('#cartBody');
    const foot = $('#cartFoot');
    const badge = $('#cartBadge');
    const cart = getCart();
    if (badge) { badge.textContent = cartCount(); badge.style.display = cartCount() ? '' : 'none'; }
    if (!body) return;

    if (!cart.length) {
      body.innerHTML = '<div class="empty-state"><div class="big">🛒</div><p>Your cart is empty.</p><a class="btn btn-primary" href="/menu.html">Browse the menu</a></div>';
      foot.innerHTML = '';
      return;
    }

    body.innerHTML = cart.map((i) => `
      <div class="cart-row">
        <img src="${esc(i.image_url || PLACEHOLDER)}" alt="${esc(i.name)}">
        <div class="cart-info"><strong>${esc(i.name)}</strong><span>${money(i.price)} each</span></div>
        <div class="qty">
          <button data-qty="-1" data-id="${i.id}" aria-label="Decrease">−</button>
          <span>${i.qty}</span>
          <button data-qty="1" data-id="${i.id}" aria-label="Increase">+</button>
        </div>
        <button class="icon-btn" data-remove="${i.id}" aria-label="Remove">✕</button>
      </div>`).join('');

    const info = state.info || {};
    const subtotal = cartSubtotal();
    const pct = Number(info.discount_percent_today) || 0;
    const discount = Math.round(subtotal * pct) / 100;
    foot.innerHTML = `
      <div class="sum-row"><span>Subtotal</span><span>${money(subtotal)}</span></div>
      ${pct ? `<div class="sum-row discount"><span>Weekend discount (${pct}%)</span><span>− ${money(discount)}</span></div>` : ''}
      <div class="sum-row total"><span>Estimated total</span><span>${money(subtotal - discount)}</span></div>
      <p class="field-hint" style="margin-bottom:12px">Tax and delivery fee (if any) are added at checkout.</p>
      <a class="btn btn-primary btn-block" href="/checkout.html">Proceed to Checkout</a>
      <button class="btn btn-outline btn-block btn-sm" style="margin-top:8px" data-clear-cart>Clear cart</button>`;
  }

  // ------------------------------------------------------------
  // food cards + details popup (shared by home and menu pages)
  // ------------------------------------------------------------
  function foodCard(item) {
    const out = !item.available;
    return `
      <article class="food-card ${out ? 'is-unavailable' : ''}">
        <div class="food-img">
          <img loading="lazy" src="${esc(item.image_url)}" alt="${esc(item.name)}">
          ${item.is_featured ? '<span class="tag tag-featured">★ Featured</span>' : ''}
          ${out ? '<span class="tag tag-out">Unavailable</span>' : ''}
        </div>
        <div class="food-body">
          <span class="food-cat">${esc(item.category_name)}</span>
          <h3>${esc(item.name)}</h3>
          <p>${esc(item.description)}</p>
          <div class="food-meta"><span class="price">${money(item.price)}</span><span class="time">⏱ ${item.prep_minutes} min</span></div>
          <div class="food-actions">
            <button class="btn btn-outline btn-sm" data-details="${item.id}">Details</button>
            <button class="btn btn-primary btn-sm" data-add="${item.id}" ${out ? 'disabled' : ''}>${out ? 'Unavailable' : 'Add to Cart'}</button>
          </div>
        </div>
      </article>`;
  }

  function renderFoodCards(container, items) {
    items.forEach((i) => { state.items[i.id] = i; });
    container.innerHTML = items.map(foodCard).join('');
  }

  async function openDetails(id) {
    const modal = $('#detailModal');
    const body = $('#detailBody');
    body.innerHTML = '<div class="loading">Loading…</div>';
    modal.classList.add('open');
    try {
      const { item } = await api('/api/menu/items/' + id);
      state.items[item.id] = item;
      const ings = item.ingredients ? item.ingredients.split(',').map((s) => s.trim()).filter(Boolean) : [];
      body.innerHTML = `
        <div class="detail-img"><img src="${esc(item.image_url)}" alt="${esc(item.name)}"></div>
        <div class="detail-body">
          <span class="food-cat">${esc(item.category_name)}</span>
          <h2 style="margin-bottom:6px">${esc(item.name)}</h2>
          <p class="muted">${esc(item.description)}</p>
          <h4 style="font:700 15px var(--font);margin:0">Ingredients</h4>
          <div class="ing-list">${ings.length ? ings.map((g) => `<span class="ing">${esc(g)}</span>`).join('') : '<span class="muted">Not listed</span>'}</div>
          <p><strong>Estimated time:</strong> ⏱ ${item.prep_minutes} minutes
            ${item.available ? '<span class="badge badge-success" style="margin-left:8px">Available</span>' : `<span class="badge badge-danger" style="margin-left:8px">${esc(item.unavailable_reason)}</span>`}</p>
          <div class="detail-foot">
            <span class="price" style="font-size:26px">${money(item.price)}</span>
            ${item.available ? `
              <div style="display:flex;gap:12px;align-items:center">
                <div class="qty"><button data-dqty="-1">−</button><span id="dQty">1</span><button data-dqty="1">+</button></div>
                <button class="btn btn-primary" data-dadd="${item.id}">Add to Cart</button>
              </div>` : ''}
          </div>
        </div>`;
    } catch (e) {
      body.innerHTML = `<div class="detail-body"><div class="form-alert error">${esc(e.message)}</div></div>`;
    }
  }

  // ------------------------------------------------------------
  // building the shared page parts
  // ------------------------------------------------------------
  function renderHeader(info, user) {
    const host = $('#site-header');
    if (!host) return;
    const page = document.body.dataset.page || '';
    const link = (href, label, key) => `<a href="${href}" class="${page === key ? 'active' : ''}">${label}</a>`;
    const auth = user
      ? `<a class="btn btn-primary btn-sm" href="${esc(user.dashboard)}">My Dashboard</a><button class="btn btn-outline btn-sm" data-logout>Log out</button>`
      : '<a class="btn btn-outline btn-sm" href="/login.html">Log in</a><a class="btn btn-primary btn-sm" href="/register.html">Register</a>';

    host.innerHTML = `
      <div class="topbar"><div class="container topbar-inner">
        <span><span class="status-dot ${info.is_open ? 'open' : 'closed'}"></span>${info.is_open ? 'Open now' : 'Closed now'} · ${formatTime(info.open_time)} – ${formatTime(info.close_time)}</span>
        <span>${info.phone ? '📞 ' + esc(info.phone) : ''}</span>
      </div></div>
      <nav class="navbar"><div class="container nav-inner">
        <a class="brand" href="/"><img src="${LOGO}" data-fallback="${LOGO_FALLBACK}" alt="Logo"><span>${esc(info.restaurant_name)}</span></a>
        <div class="nav-links" id="navLinks">
          ${link('/', 'Home', 'home')}
          ${link('/menu.html', 'Menu', 'menu')}
          <a href="/#reviews">Reviews</a>
          <a href="#contact">Contact</a>
          <div class="nav-auth">${auth}</div>
        </div>
        <div class="nav-actions">
          <button class="cart-btn" id="cartBtn" aria-label="Open cart">🛒<span class="cart-badge" id="cartBadge">0</span></button>
          <button class="nav-toggle" id="navToggle" aria-label="Open menu">☰</button>
        </div>
      </div></nav>`;

    $('#navToggle').addEventListener('click', () => $('#navLinks').classList.toggle('open'));
  }

  function renderFooter(info) {
    const host = $('#site-footer');
    if (!host) return;
    host.className = 'footer';
    host.id = 'contact';
    host.innerHTML = `
      <div class="container footer-grid">
        <div>
          <a class="brand" href="/"><img src="${LOGO}" data-fallback="${LOGO_FALLBACK}" alt="Logo"><span>${esc(info.restaurant_name)}</span></a>
          <p>Fresh food, made with love. Dine in, take away or get it delivered to your door.</p>
        </div>
        <div>
          <h4>Quick Links</h4>
          <a href="/">Home</a><a href="/menu.html">Menu</a><a href="/login.html">Log in</a><a href="/register.html">Create account</a>
        </div>
        <div>
          <h4>Contact Us</h4>
          <p>📍 ${esc(info.address)}</p>
          <p>📞 ${esc(info.phone)}</p>
          <p>🕘 ${formatTime(info.open_time)} – ${formatTime(info.close_time)} (every day)</p>
        </div>
        <div>
          <h4>Policies</h4>
          <a href="/policy.html#privacy">Privacy Policy</a><a href="/policy.html#terms">Terms and Conditions</a><a href="/policy.html#cookies">Cookie Policy</a>
        </div>
      </div>
      <div class="footer-bottom">© ${new Date().getFullYear()} ${esc(info.restaurant_name)}. Student project — Online Restaurant Management and Food Ordering System.${info.policy_text ? '<br>' + esc(info.policy_text) : ''}</div>`;
  }

  // Cart drawer, details popup and toast area are added to every page
  function injectShell() {
    const shell = document.createElement('div');
    shell.innerHTML = `
      <div class="overlay" id="overlay"></div>
      <aside class="drawer" id="cartDrawer" aria-label="Shopping cart">
        <div class="drawer-head"><h3>Your Cart</h3><button class="icon-btn" data-close-drawer aria-label="Close cart">✕</button></div>
        <div class="drawer-body" id="cartBody"></div>
        <div class="drawer-foot" id="cartFoot"></div>
      </aside>
      <div class="modal" id="detailModal"><div class="modal-box"><button class="modal-close" data-close-modal aria-label="Close">✕</button><div id="detailBody"></div></div></div>
      <div class="toast-wrap" id="toastWrap"></div>
      <div class="cookie-banner" id="cookieBanner">
        <span>🍪 We use cookies to keep you logged in and remember your cart. See our <a href="/policy.html#cookies">Cookie Policy</a>.</span>
        <button class="btn btn-primary btn-sm" id="cookieAccept">Accept</button>
      </div>`;
    while (shell.firstChild) document.body.appendChild(shell.firstChild);

    // cookie notice (shown only on the first visit)
    let accepted = false;
    try { accepted = localStorage.getItem(COOKIE_KEY) === '1'; } catch (e) { /* ignore */ }
    if (!accepted) $('#cookieBanner').classList.add('show');
    $('#cookieAccept').addEventListener('click', () => {
      try { localStorage.setItem(COOKIE_KEY, '1'); } catch (e) { /* ignore */ }
      $('#cookieBanner').classList.remove('show');
    });
  }

  // ------------------------------------------------------------
  // one click handler for the whole page (event delegation)
  // ------------------------------------------------------------
  document.addEventListener('click', async (e) => {
    const t = e.target;

    const add = t.closest('[data-add]');
    if (add) {
      const item = state.items[add.dataset.add];
      if (item && item.available) { addToCart(item, 1); toast(item.name + ' added to cart', 'success'); }
      return;
    }
    const det = t.closest('[data-details]');
    if (det) { openDetails(Number(det.dataset.details)); return; }

    if (t.closest('#cartBtn')) { openCart(); return; }
    if (t.closest('[data-close-drawer]') || t.id === 'overlay') { closeCart(); return; }
    if (t.closest('[data-close-modal]')) { t.closest('.modal').classList.remove('open'); return; }
    if (t.classList && t.classList.contains('modal')) { t.classList.remove('open'); return; }

    const q = t.closest('[data-qty]');
    if (q) {
      const id = Number(q.dataset.id);
      const row = getCart().find((i) => i.id === id);
      if (row) setQty(id, row.qty + Number(q.dataset.qty));
      return;
    }
    const rm = t.closest('[data-remove]');
    if (rm) { setQty(Number(rm.dataset.remove), 0); return; }
    if (t.closest('[data-clear-cart]')) { clearCart(); return; }

    const dq = t.closest('[data-dqty]');
    if (dq) {
      const span = $('#dQty');
      const next = Math.min(20, Math.max(1, Number(span.textContent) + Number(dq.dataset.dqty)));
      span.textContent = next;
      return;
    }
    const dadd = t.closest('[data-dadd]');
    if (dadd) {
      const item = state.items[dadd.dataset.dadd];
      const qty = Number($('#dQty').textContent) || 1;
      if (item) { addToCart(item, qty); toast(qty + ' × ' + item.name + ' added to cart', 'success'); }
      $('#detailModal').classList.remove('open');
      return;
    }

    if (t.closest('[data-logout]')) {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (err) { /* ignore */ }
      window.location.href = '/';
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal.open').forEach((m) => m.classList.remove('open'));
      if ($('#cartDrawer')) closeCart();
    }
  });

  // If any picture fails to load, show the placeholder instead (never a broken image)
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (el && el.tagName === 'IMG' && !el.dataset.failed) {
      el.dataset.failed = '1';
      el.src = el.dataset.fallback || PLACEHOLDER;
    }
  }, true);

  document.addEventListener('cart:changed', renderCart);
  window.addEventListener('storage', (e) => { if (e.key === CART_KEY) renderCart(); }); // other browser tab

  // ------------------------------------------------------------
  // start-up
  // ------------------------------------------------------------
  async function init() {
    injectShell();
    const [info, user] = await Promise.all([getInfo(), getUser()]);
    renderHeader(info, user);
    renderFooter(info);
    renderCart();
  }

  const ready = new Promise((resolve) => {
    const start = () => init().then(resolve, resolve);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  });

  return {
    api, esc, money, formatTime, toast, ready, state,
    getInfo, getUser, getCart, addToCart, setQty, clearCart, cartCount, cartSubtotal,
    openCart, closeCart, foodCard, renderFoodCards, openDetails
  };
})();