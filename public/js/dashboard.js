// public/js/dashboard.js
// Shared helper for all dashboards: login check, sidebar, top bar, notifications, popups.
const Dash = (() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const money = (n) => 'Rs. ' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

  // order status -> [label, badge colour]
  const STATUS = {
    placed: ['Placed', 'info'], accepted: ['Accepted', 'info'], preparing: ['Preparing', 'warning'],
    ready: ['Ready', 'success'], out_for_delivery: ['On the way', 'info'], served: ['Served', 'success'],
    delivered: ['Delivered', 'success'], cancelled: ['Cancelled', 'danger'], failed: ['Failed', 'danger']
  };
  function statusBadge(s) {
    const x = STATUS[s] || [s, ''];
    return `<span class="badge badge-${x[1]}">${esc(x[0])}</span>`;
  }

  // MySQL gives "2026-12-19 14:30:00" -> JavaScript Date
  const parseDate = (s) => (s ? new Date(String(s).replace(' ', 'T')) : null);
  function fmtDateTime(s) {
    const d = parseDate(s);
    return d && !isNaN(d) ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }) : '-';
  }
  function fmtDate(s) {
    const d = parseDate(String(s || '').slice(0, 10) + 'T00:00:00');
    return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) : '-';
  }
  function fmtTime(s) {
    const m = /^(\d{2}):(\d{2})/.exec(s || '');
    if (!m) return s || '';
    let h = Number(m[1]);
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + m[2] + ' ' + ap;
  }

  async function api(url, options = {}) {
    const opts = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    let res;
    try { res = await fetch(url, opts); }
    catch (e) { throw new Error('Cannot reach the server. Make sure it is running (npm start).'); }
    let data = {};
    try { data = await res.json(); } catch (e) { /* no JSON */ }
    if (res.status === 401) { window.location.href = '/login.html'; throw new Error('Please log in.'); }
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed (' + res.status + ')');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function toast(message, type = '') {
    const wrap = $('toastWrap');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  function modal(html) { $('modalBody').innerHTML = html; $('modal').classList.add('open'); }
  function closeModal() { $('modal').classList.remove('open'); }
  function print(html) { $('printArea').innerHTML = html; window.print(); }

  // ------------------------------------------------------------
  let cfg = null;
  let user = null;
  let current = { key: '', param: '' };
  let notifList = [];

  function buildShell(restaurantName) {
    document.body.classList.add('dash');

    $('sidebar').innerHTML = `
      <div class="side-brand">
        <img src="/assets/images/logo.png" data-fallback="/assets/images/logo-placeholder.svg" alt="Logo">
        <div><strong>${esc(restaurantName)}</strong><small>${esc(cfg.title)}</small></div>
      </div>
      <nav class="side-nav">
        ${cfg.nav.map((n) => `<a href="#${n.key}" data-nav="${n.key}"><span>${n.icon}</span>${esc(n.label)}</a>`).join('')}
      </nav>
      <div class="side-foot">
        <a href="/">🌐 Visit website</a>
        <a href="#" data-logout>🚪 Log out</a>
      </div>`;

    $('topbar').innerHTML = `
      <button class="menu-btn" id="menuBtn" aria-label="Menu">☰</button>
      <h2 id="pageTitle"></h2>
      <div class="top-right">
        <div class="bell-wrap">
          <button class="bell" id="bellBtn" aria-label="Notifications">🔔<span class="bell-count hidden" id="bellCount">0</span></button>
          <div class="bell-panel hidden" id="bellPanel"></div>
        </div>
        <div class="user-chip"><span class="avatar">${esc((user.first_name || '?').charAt(0).toUpperCase())}</span><span class="user-name">${esc(user.name)}</span></div>
      </div>`;

    const extra = document.createElement('div');
    extra.innerHTML = `
      <div class="modal" id="modal"><div class="modal-box"><button class="modal-close" data-close-modal aria-label="Close">✕</button><div class="modal-pad" id="modalBody"></div></div></div>
      <div class="toast-wrap" id="toastWrap"></div>
      <div id="printArea"></div>`;
    while (extra.firstChild) document.body.appendChild(extra.firstChild);
  }

  function route() {
    const hash = window.location.hash.replace('#', '');
    const parts = hash.split('-');
    let key = parts[0];
    let param = parts.slice(1).join('-');
    if (!cfg.nav.some((n) => n.key === key)) { key = cfg.nav[0].key; param = ''; }

    document.querySelectorAll('.dash-section').forEach((s) => s.classList.toggle('hidden', s.id !== 'sec-' + key));
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
    const item = cfg.nav.find((n) => n.key === key);
    $('pageTitle').textContent = item.label;
    $('sidebar').classList.remove('open');
    current = { key, param };
    if (cfg.onShow && typeof cfg.onShow[key] === 'function') cfg.onShow[key](param);
  }

  async function loadNotifications() {
    try {
      const d = await api('/api/notifications');
      notifList = d.notifications;
      const badge = $('bellCount');
      badge.textContent = d.unread > 99 ? '99+' : d.unread;
      badge.classList.toggle('hidden', d.unread === 0);
    } catch (e) { /* ignore */ }
  }

  async function toggleBell() {
    const panel = $('bellPanel');
    if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
    await loadNotifications();
    panel.innerHTML = '<h4>Notifications</h4>' + (notifList.length
      ? notifList.map((n) => `<div class="notif ${n.is_read ? '' : 'unread'}">${esc(n.message)}<small>${fmtDateTime(n.created_at)}</small></div>`).join('')
      : '<div class="notif-empty">No notifications yet.</div>');
    panel.classList.remove('hidden');
    try {
      await api('/api/notifications/read-all', { method: 'POST' });
      $('bellCount').classList.add('hidden');
    } catch (e) { /* ignore */ }
  }

  document.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-logout]')) {
      e.preventDefault();
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (err) { /* ignore */ }
      window.location.href = '/login.html';
      return;
    }
    if (t.closest('#menuBtn')) { $('sidebar').classList.toggle('open'); return; }
    if (t.closest('#bellBtn')) { toggleBell(); return; }
    if (!t.closest('.bell-wrap') && $('bellPanel')) $('bellPanel').classList.add('hidden');
    if (t.closest('[data-close-modal]') || (t.classList && t.classList.contains('modal'))) closeModal();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('modal')) closeModal(); });
  // a broken picture is replaced instead of showing a broken icon
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (el && el.tagName === 'IMG' && !el.dataset.failed) {
      el.dataset.failed = '1';
      el.src = el.dataset.fallback || '/assets/images/placeholder.svg';
    }
  }, true);

  // ------------------------------------------------------------
  // init({ role, title, nav:[{key,label,icon}], onShow:{ key: fn(param) } })
  // ------------------------------------------------------------
  async function init(config) {
    cfg = config;
    let data = { user: null };
    try { data = await api('/api/auth/me'); } catch (e) { /* api() already redirects on 401 */ }
    if (!data.user || data.user.role !== cfg.role) {
      window.location.href = '/login.html?next=' + encodeURIComponent(window.location.pathname);
      return null;
    }
    user = data.user;

    let name = 'Restaurant';
    try { name = (await api('/api/menu/info')).restaurant_name || name; } catch (e) { /* ignore */ }

    buildShell(name);
    window.addEventListener('hashchange', route);
    setTimeout(route, 0);   // wait until the page script has finished setting up
    loadNotifications();
    setInterval(loadNotifications, 20000);
    return user;
  }

  return {
    init, api, esc, money, toast, modal, closeModal, print, statusBadge, parseDate,
    fmtDateTime, fmtDate, fmtTime, $,
    get user() { return user; },
    current: () => current
  };
})();