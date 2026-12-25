// public/js/waiter.js  (waiter dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, fmtDateTime, fmtTime, parseDate, statusBadge } = Dash;
  const $ = (id) => document.getElementById(id);
  const TYPE_LABEL = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Home delivery' };

  // state for the "new order" page (declared before Dash.init on purpose)
  let info = {};
  let menuReady = false;
  let menuItems = [];
  let lines = [];                 // { id, name, price, qty }

  try { info = await api('/api/menu/info'); } catch (e) { /* ignore */ }

  const user = await Dash.init({
    role: 'waiter',
    title: 'Waiter',
    nav: [
      { key: 'orders', label: 'Orders', icon: '🧾' },
      { key: 'tables', label: 'Tables', icon: '🪑' },
      { key: 'neworder', label: 'New Order', icon: '➕' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: { orders: loadOrders, tables: loadTables, neworder: setupNewOrder }
  });
  if (!user) return;

  setInterval(() => {
    if (document.hidden) return;
    const key = Dash.current().key;
    if (key === 'orders') loadOrders();
    else if (key === 'tables') loadTables();
  }, 8000);

  const empty = (icon, text) => `<div class="empty-state" style="padding:24px"><div class="big">${icon}</div><p>${text}</p></div>`;
  const waited = (o) => Math.max(0, Math.round((Date.now() - parseDate(o.placed_at)) / 60000));

  // ============================================================
  // ORDERS
  // ============================================================
  function itemsHtml(o) {
    return `<ul class="klines">${o.items.map((i) => `<li><b>${i.quantity} ×</b> ${esc(i.name)}</li>`).join('')}</ul>`;
  }

  function readyCard(o) {
    let where = '';
    let button = '';
    if (o.order_type === 'dine_in') {
      where = '🍽️ Serve at <b>Table ' + esc(o.table_number || '?') + '</b>';
      button = `<button class="btn btn-success btn-sm" data-serve="${o.id}">Serve food</button>`;
    } else if (o.order_type === 'takeaway') {
      where = '🥡 Takeaway for <b>' + esc(o.customer_name) + '</b>';
      button = `<button class="btn btn-success btn-sm" data-serve="${o.id}">Give to customer</button>`;
    } else if (o.handed_over) {
      where = '🛵 Handed to rider <b>' + esc(o.rider_name) + '</b>';
      button = '<span class="badge badge-success">Handed over · waiting for rider pickup</span>';
    } else if (o.rider_name) {
      where = '🛵 Rider: <b>' + esc(o.rider_name) + '</b>';
      button = `<button class="btn btn-primary btn-sm" data-handover="${o.id}" data-number="${esc(o.order_number)}" data-rider="${esc(o.rider_name)}">Hand over to rider</button>`;
    } else {
      where = '🛵 Delivery: <b>no rider assigned yet</b>';
      button = '<span class="badge badge-warning">Waiting for a rider (admin can assign)</span>';
    }
    return `
      <div class="kcard ready-card">
        <div class="kcard-head"><strong>${esc(o.order_number)}</strong><span class="type-pill">${TYPE_LABEL[o.order_type]}</span></div>
        <div class="small">${where}</div>
        ${itemsHtml(o)}
        ${o.notes ? `<div class="knote">📝 ${esc(o.notes)}</div>` : ''}
        ${button}
      </div>`;
  }

  async function loadOrders() {
    try {
      const d = await api('/api/waiter/orders');
      const ready = d.orders.filter((o) => o.status === 'ready');
      const cooking = d.orders.filter((o) => o.status !== 'ready');

      $('waiterStats').innerHTML = `
        <div class="stat-card"><div class="num">${ready.length}</div><div class="lbl">Ready now</div></div>
        <div class="stat-card"><div class="num">${cooking.length}</div><div class="lbl">In the kitchen</div></div>
        <div class="stat-card"><div class="num">${d.served_today}</div><div class="lbl">Served by me today</div></div>`;

      $('readyList').innerHTML = ready.length
        ? '<div class="grid-food" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">' + ready.map(readyCard).join('') + '</div>'
        : empty('🍽️', 'No orders are ready right now.');

      $('kitchenList').innerHTML = cooking.length ? cooking.map((o) => `
        <div class="order-card">
          <div><strong>${esc(o.order_number)}</strong> ${statusBadge(o.status)}
            <div class="small muted">${TYPE_LABEL[o.order_type]}${o.table_number ? ' · Table ' + esc(o.table_number) : ''} · waiting ${waited(o)} min</div>
            <div class="small">${o.items.map((i) => i.quantity + ' × ' + esc(i.name)).join(', ')}</div></div>
        </div>`).join('') : '<p class="muted">The kitchen is empty.</p>';
    } catch (e) {
      $('readyList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  document.addEventListener('click', async (e) => {
    const serve = e.target.closest('[data-serve]');
    if (serve) {
      serve.disabled = true;
      try { toast((await api(`/api/waiter/orders/${serve.dataset.serve}/serve`, { method: 'POST' })).message, 'success'); }
      catch (err) { toast(err.message, 'error'); }
      loadOrders();
      return;
    }

    const ho = e.target.closest('[data-handover]');
    if (ho) {
      const id = ho.dataset.handover;
      Dash.modal(`
        <h3>Hand over to rider</h3>
        <p>Rider: <b>${esc(ho.dataset.rider)}</b></p>
        <p class="muted small">To make sure the right bag goes to the right rider, type the order number printed on the bag (for example <b>${esc(ho.dataset.number)}</b>).</p>
        <div class="form-alert error hidden" id="hoAlert"></div>
        <div class="form-group"><input class="input" id="hoNumber" maxlength="30" placeholder="${esc(ho.dataset.number)}" autocomplete="off"></div>
        <button class="btn btn-primary btn-block" id="hoSend" type="button">Confirm hand-over</button>`);
      setTimeout(() => { const i = $('hoNumber'); if (i) i.focus(); }, 50);
      $('hoSend').addEventListener('click', async () => {
        const box = $('hoAlert');
        box.className = 'form-alert hidden';
        try {
          const r = await api(`/api/waiter/orders/${id}/handover`, { method: 'POST', body: { order_number: $('hoNumber').value } });
          Dash.closeModal();
          toast(r.message, 'success');
          loadOrders();
        } catch (err) { box.className = 'form-alert error'; box.textContent = err.message; }
      });
    }
  });

  // ============================================================
  // TABLES
  // ============================================================
  async function loadTables() {
    try {
      const { tables, reservations } = await api('/api/waiter/tables');
      const resByTable = {};
      reservations.forEach((r) => { (resByTable[r.table_number] = resByTable[r.table_number] || []).push(fmtTime(r.reservation_time)); });

      $('tileGrid').innerHTML = tables.map((t) => `
        <div class="tile ${t.status}">
          <h4>${esc(t.table_number)}</h4>
          <div class="small muted">${t.capacity} seats</div>
          <div style="margin:6px 0"><span class="badge ${t.status === 'free' ? 'badge-success' : t.status === 'booked' ? 'badge-danger' : 'badge-warning'}">${t.status}</span></div>
          ${t.active_orders ? `<div class="small">🧾 ${esc(t.active_orders)}</div>` : ''}
          ${t.served_orders ? `<div class="small muted">Served: ${esc(t.served_orders)}</div>` : ''}
          ${resByTable[t.table_number] ? `<div class="small">📅 Reserved: ${resByTable[t.table_number].join(', ')}</div>` : ''}
          <div class="row-gap">
            ${t.status !== 'free' ? `<button class="btn btn-outline btn-sm" data-table="${t.id}" data-status="free">Free table</button>` : ''}
            ${t.status !== 'occupied' ? `<button class="btn btn-outline btn-sm" data-table="${t.id}" data-status="occupied">Occupied</button>` : ''}
            ${t.status !== 'booked' ? `<button class="btn btn-outline btn-sm" data-table="${t.id}" data-status="booked">Booked</button>` : ''}
          </div>
        </div>`).join('');

      $('todayRes').innerHTML = reservations.length ? reservations.map((r) => `
        <div class="order-card">
          <div><strong>${fmtTime(r.reservation_time)} · Table ${esc(r.table_number)}</strong>
            <div class="small">${esc(r.customer_name)} · ${r.guests} guests · 📞 ${esc(r.phone)}</div>
            ${r.notes ? `<div class="small muted">${esc(r.notes)}</div>` : ''}</div>
          <button class="btn btn-primary btn-sm" data-seat="${r.id}">Guests arrived: seat them</button>
        </div>`).join('') : '<p class="muted">No reservations for today.</p>';
    } catch (e) {
      $('tileGrid').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  $('sec-tables').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-table]');
    const s = e.target.closest('[data-seat]');
    try {
      if (t) {
        const r = await api(`/api/waiter/tables/${t.dataset.table}/status`, { method: 'POST', body: { status: t.dataset.status } });
        toast(r.message, 'success');
        loadTables();
      } else if (s) {
        const r = await api(`/api/waiter/reservations/${s.dataset.seat}/seat`, { method: 'POST' });
        toast(r.message, 'success');
        loadTables();
      }
    } catch (err) { toast(err.message, 'error'); }
  });

  // ============================================================
  // NEW ORDER (walk-in customer)
  // ============================================================
  async function setupNewOrder() {
    // refresh the table list every time the page is opened
    try {
      const { tables } = await api('/api/waiter/tables');
      const keep = $('noTable').value;
      $('noTable').innerHTML = '<option value="">— Select table —</option>' +
        tables.map((t) => `<option value="${t.id}">Table ${esc(t.table_number)} (${t.capacity} seats) · ${t.status}</option>`).join('');
      if (keep) $('noTable').value = keep;
    } catch (e) { toast(e.message, 'error'); }

    if (menuReady) return;
    menuReady = true;
    try {
      const [{ items }, { categories }] = await Promise.all([api('/api/menu/items'), api('/api/menu/categories')]);
      menuItems = items;
      $('noCat').innerHTML = '<option value="">All categories</option>' + categories.map((c) => `<option value="${esc(c.slug)}">${esc(c.name)}</option>`).join('');
      renderMenu();
    } catch (e) { $('noMenu').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`; }
    renderLines();
  }

  function renderMenu() {
    const q = $('noSearch').value.trim().toLowerCase();
    const cat = $('noCat').value;
    const list = menuItems.filter((i) => (!cat || i.category_slug === cat) && (!q || i.name.toLowerCase().includes(q)));
    $('noMenu').innerHTML = list.length ? list.map((i) => `
      <div class="menu-row ${i.available ? '' : 'off'}">
        <div><strong>${esc(i.name)}</strong><div class="small muted">${esc(i.category_name)} · ${money(i.price)}</div></div>
        <button class="btn btn-outline btn-sm" data-add="${i.id}" ${i.available ? '' : 'disabled'}>${i.available ? '+ Add' : 'Unavailable'}</button>
      </div>`).join('') : empty('🔍', 'No dishes found.');
  }
  $('noSearch').addEventListener('input', renderMenu);
  $('noCat').addEventListener('change', renderMenu);

  $('noMenu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-add]');
    if (!b) return;
    const item = menuItems.find((i) => i.id === Number(b.dataset.add));
    if (!item) return;
    const found = lines.find((l) => l.id === item.id);
    if (found) found.qty = Math.min(20, found.qty + 1);
    else lines.push({ id: item.id, name: item.name, price: item.price, qty: 1 });
    renderLines();
  });

  function renderLines() {
    $('noLines').innerHTML = lines.length ? lines.map((l) => `
      <div class="line-row">
        <span>${esc(l.name)}<br><small class="muted">${money(l.price)} each</small></span>
        <span class="qty"><button type="button" data-lq="-1" data-id="${l.id}">−</button><span>${l.qty}</span><button type="button" data-lq="1" data-id="${l.id}">+</button></span>
        <strong>${money(l.price * l.qty)}</strong>
      </div>`).join('') : '<p class="muted">No items yet. Use the menu on the left.</p>';

    const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
    const discount = Math.round(subtotal * (info.discount_percent_today || 0)) / 100;
    const tax = Math.round((subtotal - discount) * (info.tax_percent || 0)) / 100;
    $('noTotals').innerHTML = lines.length ? `
      <div class="sum-row"><span>Subtotal</span><span>${money(subtotal)}</span></div>
      ${discount > 0 ? `<div class="sum-row discount"><span>Weekend discount (${info.discount_percent_today}%)</span><span>− ${money(discount)}</span></div>` : ''}
      <div class="sum-row"><span>Tax (${info.tax_percent}%)</span><span>${money(tax)}</span></div>
      <div class="sum-row total"><span>Total</span><span>${money(subtotal - discount + tax)}</span></div>` : '';
  }

  $('noLines').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lq]');
    if (!b) return;
    const l = lines.find((x) => x.id === Number(b.dataset.id));
    if (!l) return;
    l.qty += Number(b.dataset.lq);
    if (l.qty <= 0) lines = lines.filter((x) => x !== l);
    l.qty = Math.min(20, l.qty);
    renderLines();
  });

  document.querySelectorAll('input[name="noType"]').forEach((r) => r.addEventListener('change', () => {
    $('noTableBox').classList.toggle('hidden', document.querySelector('input[name="noType"]:checked').value !== 'dine_in');
  }));

  $('noSend').addEventListener('click', async () => {
    const box = $('noAlert');
    box.className = 'form-alert hidden';
    const type = document.querySelector('input[name="noType"]:checked').value;
    if (!lines.length) { box.className = 'form-alert error'; box.textContent = 'Please add at least one item.'; return; }
    if (type === 'dine_in' && !$('noTable').value) { box.className = 'form-alert error'; box.textContent = 'Please select a table.'; return; }

    $('noSend').disabled = true;
    try {
      const r = await api('/api/waiter/walkin-orders', {
        method: 'POST',
        body: {
          items: lines.map((l) => ({ id: l.id, qty: l.qty })),
          order_type: type,
          table_id: type === 'dine_in' ? Number($('noTable').value) : null,
          name: $('noName').value, phone: $('noPhone').value, notes: $('noNotes').value
        }
      });
      toast(r.message, 'success');
      lines = [];
      ['noName', 'noPhone', 'noNotes'].forEach((id) => { $(id).value = ''; });
      renderLines();
      window.location.hash = '#orders';
    } catch (err) {
      box.className = 'form-alert error';
      box.textContent = err.message;
    }
    $('noSend').disabled = false;
  });
})();