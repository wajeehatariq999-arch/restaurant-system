// public/js/customer.js  (customer dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, statusBadge, fmtDateTime, fmtDate, fmtTime, parseDate } = Dash;
  const $ = (id) => document.getElementById(id);

  const RESTAURANT = [31.5204, 74.3587];              // restaurant position on the map
  const FALLBACK_CUSTOMER = [31.5497, 74.3436];       // used when the customer did not drop a pin
  const ACTIVE = ['placed', 'accepted', 'preparing', 'ready', 'out_for_delivery'];
  const TYPE_LABEL = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Home delivery' };
  const PAY_LABEL = { jazzcash: 'JazzCash', easypaisa: 'Easypaisa', sadapay: 'SadaPay', bank: 'Bank account', cod: 'Cash on delivery', cash: 'Cash at restaurant' };
  const FLOW_DELIVERY = [['placed', 'Order placed'], ['accepted', 'Accepted by the kitchen'], ['preparing', 'Being prepared'], ['ready', 'Ready for dispatch'], ['out_for_delivery', 'On the way to you'], ['delivered', 'Delivered']];

  let info = {};
  try { info = await api('/api/menu/info'); } catch (e) { /* ignore */ }

  const user = await Dash.init({
    role: 'customer',
    title: 'Customer',
    nav: [
      { key: 'overview', label: 'Overview', icon: '🏠' },
      { key: 'orders', label: 'My Orders', icon: '🧾' },
      { key: 'reservations', label: 'Reservations', icon: '📅' },
      { key: 'complaints', label: 'Complaints', icon: '💬' },
      { key: 'profile', label: 'My Profile', icon: '👤' }
    ],
    onShow: { overview: loadOverview, orders: showOrders, reservations: loadReservations, complaints: showComplaints, profile: fillProfile }
  });
  if (!user) return;

  // refresh live data every 10 seconds while the page is open
  setInterval(() => {
    if (document.hidden) return;
    const key = Dash.current().key;
    if (key === 'orders') { if (currentOrderId) refreshOrder(); else loadOrderList(); }
    else if (key === 'overview') loadOverview();
  }, 10000);

  const alertBox = (el, msg, type = 'error') => { el.className = 'form-alert ' + type; el.textContent = msg; };
  const hideBox = (el) => { el.className = 'form-alert hidden'; el.textContent = ''; };
  const empty = (icon, text) => `<div class="empty-state"><div class="big">${icon}</div><p>${text}</p></div>`;

  // ============================================================
  // OVERVIEW
  // ============================================================
  async function loadOverview() {
    try {
      const [s, o] = await Promise.all([api('/api/customer/summary'), api('/api/customer/orders')]);
      $('statGrid').innerHTML = `
        <div class="stat-card"><div class="num">${s.active_orders}</div><div class="lbl">Active orders</div></div>
        <div class="stat-card"><div class="num">${s.total_orders}</div><div class="lbl">Total orders</div></div>
        <div class="stat-card"><div class="num">${s.upcoming_reservations}</div><div class="lbl">Upcoming reservations</div></div>
        <div class="stat-card"><div class="num">${money(s.total_spent)}</div><div class="lbl">Total spent</div></div>`;
      const active = o.orders.filter((x) => ACTIVE.includes(x.status));
      $('activeOrders').innerHTML = active.length ? active.map(orderCard).join('') : empty('🍽️', 'You have no active orders. Hungry?');
    } catch (e) {
      $('activeOrders').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // ORDERS: list
  // ============================================================
  function orderCard(o) {
    return `
      <div class="order-card">
        <div>
          <strong>${esc(o.order_number)}</strong> ${statusBadge(o.status)}
          <div class="muted small">${TYPE_LABEL[o.order_type]} · ${fmtDateTime(o.placed_at)}</div>
          <div class="small">${esc(o.items_text || '')}</div>
        </div>
        <div class="order-right">
          <strong>${money(o.total)}</strong>
          <a class="btn btn-outline btn-sm" href="#orders-${o.id}">${ACTIVE.includes(o.status) ? 'Track' : 'View'}</a>
        </div>
      </div>`;
  }

  async function loadOrderList() {
    try {
      const { orders } = await api('/api/customer/orders');
      $('orderList').innerHTML = orders.length ? orders.map(orderCard).join('') : empty('🧾', 'You have not placed any orders yet.');
    } catch (e) {
      $('orderList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // ORDERS: detail + tracking
  // ============================================================
  let currentOrderId = null;
  let lastDetail = null;
  let lastActionKey = null;
  let lastReviewKey = null;
  let ratings = { food: 0, service: 0, management: 0 };
  let map = null, mapOrder = null, markers = {}, lastRiderKey = '';

  function showOrders(param) {
    if (param) {
      $('orderListView').classList.add('hidden');
      $('orderDetailView').classList.remove('hidden');
      openOrder(Number(param));
    } else {
      currentOrderId = null;
      destroyMap();
      $('orderDetailView').classList.add('hidden');
      $('orderListView').classList.remove('hidden');
      loadOrderList();
    }
  }

  function openOrder(id) {
    if (currentOrderId !== id) {
      currentOrderId = id;
      lastActionKey = null; lastReviewKey = null;
      ratings = { food: 0, service: 0, management: 0 };
      destroyMap();
      ['odHead', 'odTimeline', 'odItems', 'odActions'].forEach((k) => { $(k).innerHTML = '<div class="loading">Loading…</div>'; });
      $('odReview').classList.add('hidden');
      $('odTrackPanel').classList.add('hidden');
    }
    refreshOrder();
  }

  async function refreshOrder() {
    if (!currentOrderId) return;
    try {
      const d = await api('/api/customer/orders/' + currentOrderId);
      if (d.order.id !== currentOrderId) return;
      lastDetail = d;
      renderOrder(d);
    } catch (e) {
      $('odHead').innerHTML = `<div class="form-alert error">${esc(e.message)}</div><a class="btn btn-outline btn-sm" href="#orders">Back to my orders</a>`;
    }
  }

  function renderOrder(d) {
    const o = d.order;
    const isActive = ACTIVE.includes(o.status);

    // header
    let detailLines = `<div class="kv"><b>Type</b><span>${TYPE_LABEL[o.order_type]}${o.table_number ? ' · Table ' + esc(o.table_number) : ''}</span>
      <b>Placed</b><span>${fmtDateTime(o.placed_at)}</span>`;
    if (o.order_type === 'delivery') detailLines += `<b>Deliver to</b><span>${esc(o.delivery_address)}</span>`;
    if (isActive) {
      const due = parseDate(o.placed_at); due.setMinutes(due.getMinutes() + o.estimated_minutes);
      const left = Math.round((due - new Date()) / 60000);
      detailLines += `<b>Expected</b><span>${due.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true })} ${left > 0 ? '(about ' + left + ' min)' : '(arriving shortly)'}</span>`;
    }
    if (o.notes) detailLines += `<b>Your note</b><span>${esc(o.notes)}</span>`;
    detailLines += '</div>';
    $('odHead').innerHTML = `<div class="order-head"><div><h2>${esc(o.order_number)}</h2>${detailLines}</div><div>${statusBadge(o.status)}</div></div>`;

    $('odTimeline').innerHTML = timelineHtml(o);
    updateTracking(d);

    // items and bill
    $('odItems').innerHTML = `
      <table class="bill-lines">
        <tr><th>Item</th><th>Qty</th><th>Price</th></tr>
        ${d.items.map((i) => `<tr><td>${esc(i.item_name)}</td><td>${i.quantity}</td><td>${money(i.subtotal)}</td></tr>`).join('')}
        <tr><td colspan="2">Subtotal</td><td>${money(o.subtotal)}</td></tr>
        ${o.discount_amount > 0 ? `<tr class="disc"><td colspan="2">Weekend discount (${o.discount_percent}%)</td><td>− ${money(o.discount_amount)}</td></tr>` : ''}
        <tr><td colspan="2">Tax</td><td>${money(o.tax_amount)}</td></tr>
        ${o.delivery_fee > 0 ? `<tr><td colspan="2">Delivery fee</td><td>${money(o.delivery_fee)}</td></tr>` : ''}
        <tr class="total"><td colspan="2">Total</td><td>${money(o.total)}</td></tr>
      </table>
      ${d.payment ? `<p class="small muted" style="margin:12px 0 0">Payment: <b>${esc(PAY_LABEL[d.payment.method])}</b> ·
        <span class="badge ${d.payment.status === 'paid' ? 'badge-success' : d.payment.status === 'refunded' ? 'badge-info' : 'badge-warning'}">${esc(d.payment.status)}</span>
        ${d.payment.is_demo && d.payment.status === 'paid' ? ' · demo payment' : ''}
        ${d.payment.transaction_ref ? '<br>Ref: ' + esc(d.payment.transaction_ref) : ''}</p>` : ''}`;

    // actions (re-drawn only when something changes)
    const actionKey = d.can_cancel + '|' + o.status;
    if (actionKey !== lastActionKey) {
      lastActionKey = actionKey;
      $('odActions').innerHTML = `
        <h3>Actions</h3>
        <div class="row-gap">
          ${d.can_cancel ? '<button class="btn btn-danger btn-sm" data-act="cancel">Cancel order</button>' : ''}
          <button class="btn btn-outline btn-sm" data-act="print">🖨️ Print bill</button>
          <button class="btn btn-outline btn-sm" data-act="reorder">🔁 Order again</button>
          <a class="btn btn-outline btn-sm" href="#complaints-${o.id}">Report a problem</a>
        </div>
        ${d.can_cancel ? '<p class="field-hint">You can cancel only before the kitchen starts preparing your order.</p>' : ''}`;
    }

    // review (re-drawn only when its state changes, so typing is not lost)
    const reviewKey = d.feedback ? 'done' : d.can_review ? 'form' : 'none';
    if (reviewKey !== lastReviewKey) {
      lastReviewKey = reviewKey;
      const box = $('odReview');
      if (reviewKey === 'none') box.classList.add('hidden');
      else { box.classList.remove('hidden'); box.innerHTML = reviewKey === 'done' ? reviewDoneHtml(d.feedback) : reviewFormHtml(); }
    }
  }

  function timelineHtml(o) {
    if (o.status === 'cancelled') {
      return `<div class="form-alert error">This order was cancelled.${o.cancel_reason ? ' Reason: ' + esc(o.cancel_reason) : ''}</div>`;
    }
    if (o.status === 'failed') {
      return '<div class="form-alert error">The delivery of this order could not be completed. Please contact the restaurant.</div>';
    }
    const flow = o.order_type === 'delivery'
      ? FLOW_DELIVERY
      : [['placed', 'Order placed'], ['accepted', 'Accepted by the kitchen'], ['preparing', 'Being prepared'], ['ready', o.order_type === 'dine_in' ? 'Ready to serve' : 'Ready for pickup'], ['served', o.order_type === 'dine_in' ? 'Served at your table' : 'Picked up / served']];
    const idx = flow.findIndex((s) => s[0] === o.status);
    const finished = ['delivered', 'served'].includes(o.status);
    return '<ol class="timeline">' + flow.map((s, i) => {
      const cls = i < idx || (finished && i === idx) ? 'done' : i === idx ? 'current' : '';
      return `<li class="${cls}"><span class="dot">${cls === 'done' ? '✓' : i + 1}</span><div>${s[1]}</div></li>`;
    }).join('') + '</ol>';
  }

  // ---------- map ----------
  function destroyMap() {
    if (map) { map.remove(); map = null; }
    mapOrder = null; markers = {}; lastRiderKey = '';
  }
  const emoji = (symbol) => L.divIcon({ className: 'emoji-marker', html: symbol, iconSize: [30, 30], iconAnchor: [15, 15] });

  function updateTracking(d) {
    const o = d.order;
    const panel = $('odTrackPanel');
    if (o.order_type !== 'delivery' || o.status === 'cancelled') { panel.classList.add('hidden'); destroyMap(); return; }
    panel.classList.remove('hidden');

    const del = d.delivery;
    const hasRider = del && del.rider_name;
    let text;
    if (o.status === 'delivered') text = '✅ Delivered' + (del && del.delivered_at ? ' at ' + fmtDateTime(del.delivered_at) : '') + '.';
    else if (o.status === 'failed') text = '⚠️ Delivery failed' + (del && del.failure_reason ? ': ' + esc(del.failure_reason) : '') + '.';
    else if (o.status === 'out_for_delivery') text = '🛵 Your rider is on the way. The map updates automatically.';
    else if (hasRider) text = '🥡 A rider has been assigned and will pick up your food soon.';
    else text = '⏳ Your rider will appear here once your food is ready.';

    $('odTrackInfo').innerHTML = `<p style="margin-bottom:6px">${text}</p>` +
      (hasRider ? `<p class="small muted" style="margin:0">Rider: <b>${esc(del.rider_name)}</b> · 📞 ${esc(del.rider_phone || '')}${del.allowed_minutes ? ' · allowed time ' + del.allowed_minutes + ' min' : ''}</p>` : '');

    const mapDiv = $('trackMap');
    if (typeof L === 'undefined') {
      mapDiv.innerHTML = '<div class="empty-state">The map could not be loaded (internet connection needed).</div>';
      return;
    }
    const customerPos = o.latitude !== null && o.longitude !== null ? [o.latitude, o.longitude] : FALLBACK_CUSTOMER;
    if (!map || mapOrder !== o.id) {
      destroyMap();
      mapOrder = o.id;
      map = L.map('trackMap').setView(RESTAURANT, 13);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
      markers.restaurant = L.marker(RESTAURANT, { icon: emoji('🍽️') }).addTo(map).bindPopup('Restaurant');
      markers.customer = L.marker(customerPos, { icon: emoji('🏠') }).addTo(map)
        .bindPopup(o.latitude !== null ? 'Delivery location' : 'Delivery area (approximate)');
      map.fitBounds([RESTAURANT, customerPos], { padding: [40, 40], maxZoom: 15 });
      setTimeout(() => map && map.invalidateSize(), 150);
    }

    const showRider = del && del.latitude !== null && del.longitude !== null && ['out_for_delivery', 'ready'].includes(o.status);
    if (showRider) {
      const pos = [del.latitude, del.longitude];
      if (!markers.rider) markers.rider = L.marker(pos, { icon: emoji('🛵') }).addTo(map).bindPopup('Your rider');
      else markers.rider.setLatLng(pos);
      const key = 'on';
      if (lastRiderKey !== key) { map.fitBounds([RESTAURANT, customerPos, pos], { padding: [40, 40], maxZoom: 15 }); lastRiderKey = key; }
    } else if (markers.rider) {
      map.removeLayer(markers.rider); delete markers.rider; lastRiderKey = '';
    }
  }

  // ---------- review ----------
  const reviewLabels = { food: 'Food', service: 'Service', management: 'Management' };
  const starsText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

  function reviewFormHtml() {
    return `
      <h3>How was your order?</h3>
      <p class="muted small">Your feedback helps the restaurant improve.</p>
      ${Object.keys(reviewLabels).map((k) => `
        <div class="rate-row"><span>${reviewLabels[k]}</span>
          <div class="star-input" data-key="${k}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-v="${n}" aria-label="${n} stars">★</button>`).join('')}</div>
        </div>`).join('')}
      <textarea class="input" id="rvComment" maxlength="1000" placeholder="Tell us more (optional)" style="margin:10px 0"></textarea>
      <div class="form-alert error hidden" id="rvAlert"></div>
      <button class="btn btn-primary" id="rvSubmit" type="button">Submit feedback</button>`;
  }
  function reviewDoneHtml(f) {
    return `<h3>Your feedback</h3>
      <div class="rate-row"><span>Food</span><span class="stars-static">${starsText(f.food_rating)}</span></div>
      <div class="rate-row"><span>Service</span><span class="stars-static">${starsText(f.service_rating)}</span></div>
      <div class="rate-row"><span>Management</span><span class="stars-static">${starsText(f.management_rating)}</span></div>
      ${f.comment ? `<p style="font-style:italic;margin-top:8px">“${esc(f.comment)}”</p>` : ''}`;
  }

  $('odReview').addEventListener('click', async (e) => {
    const star = e.target.closest('.star-input button');
    if (star) {
      const group = star.parentElement;
      ratings[group.dataset.key] = Number(star.dataset.v);
      group.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= ratings[group.dataset.key]));
      return;
    }
    if (e.target.id === 'rvSubmit') {
      const box = $('rvAlert');
      hideBox(box);
      if (!ratings.food || !ratings.service || !ratings.management) return alertBox(box, 'Please give a star rating for food, service and management.');
      try {
        const r = await api(`/api/customer/orders/${currentOrderId}/feedback`, {
          method: 'POST',
          body: { food_rating: ratings.food, service_rating: ratings.service, management_rating: ratings.management, comment: $('rvComment').value }
        });
        toast(r.message, 'success');
        refreshOrder();
      } catch (err) { alertBox(box, err.message); }
    }
  });

  // ---------- order actions ----------
  $('odActions').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !lastDetail) return;
    const act = btn.dataset.act;

    if (act === 'cancel') {
      if (!confirm('Cancel this order? This cannot be undone.')) return;
      try {
        const r = await api(`/api/customer/orders/${currentOrderId}/cancel`, { method: 'POST', body: { reason: 'Cancelled by customer' } });
        toast(r.message, 'success');
        refreshOrder();
      } catch (err) { toast(err.message, 'error'); refreshOrder(); }
    }
    if (act === 'print') Dash.print(billHtml(lastDetail));
    if (act === 'reorder') {
      try {
        const r = await api(`/api/customer/orders/${currentOrderId}/reorder`, { method: 'POST' });
        if (!r.items.length) return toast('None of these dishes are available right now.', 'error');
        let cart = [];
        try { cart = JSON.parse(localStorage.getItem('rms_cart') || '[]'); } catch (x) { cart = []; }
        r.items.forEach((it) => {
          const f = cart.find((c) => c.id === it.id);
          if (f) f.qty = Math.min(20, f.qty + it.qty); else cart.push(it);
        });
        localStorage.setItem('rms_cart', JSON.stringify(cart));
        if (r.skipped.length) alert('Not available now and skipped: ' + r.skipped.join(', '));
        window.location.href = '/checkout.html';
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  function billHtml(d) {
    const o = d.order;
    return `<div class="bill">
      <h2>${esc(info.restaurant_name || 'Restaurant')}</h2>
      <p class="center">${esc(info.address || '')}<br>${esc(info.phone || '')}</p><hr>
      <p>Invoice: ${esc(d.invoice_number || '-')}<br>Order: ${esc(o.order_number)}<br>Date: ${fmtDateTime(o.placed_at)}<br>
      Customer: ${esc(o.customer_name)}<br>Type: ${TYPE_LABEL[o.order_type]}${o.table_number ? ' (Table ' + esc(o.table_number) + ')' : ''}</p><hr>
      <table class="bill-lines">
        ${d.items.map((i) => `<tr><td>${i.quantity} x ${esc(i.item_name)}</td><td>${money(i.subtotal)}</td></tr>`).join('')}
        <tr><td>Subtotal</td><td>${money(o.subtotal)}</td></tr>
        ${o.discount_amount > 0 ? `<tr><td>Discount (${o.discount_percent}%)</td><td>-${money(o.discount_amount)}</td></tr>` : ''}
        <tr><td>Tax</td><td>${money(o.tax_amount)}</td></tr>
        ${o.delivery_fee > 0 ? `<tr><td>Delivery fee</td><td>${money(o.delivery_fee)}</td></tr>` : ''}
        <tr class="total"><td>TOTAL</td><td>${money(o.total)}</td></tr>
      </table><hr>
      <p class="center">Paid by: ${d.payment ? esc(PAY_LABEL[d.payment.method]) + ' (' + esc(d.payment.status) + ')' : '-'}<br>Thank you for ordering!</p></div>`;
  }

  // ============================================================
  // RESERVATIONS
  // ============================================================
  let resReady = false;
  let selectedTable = null;

  function localDate(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  const toMin = (t, fb) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : fb; };

  function setupReservationForm() {
    if (resReady) return;
    resReady = true;
    const today = new Date();
    const max = new Date(); max.setDate(max.getDate() + 30);
    $('resDate').min = localDate(today); $('resDate').max = localDate(max); $('resDate').value = localDate(today);

    const open = toMin(info.open_time, 540);
    let close = toMin(info.close_time, 1440); if (close === 0) close = 1440;
    let opts = '';
    for (let m = open; m <= close - 60; m += 30) {
      const v = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
      opts += `<option value="${v}" ${v === '19:00' ? 'selected' : ''}>${fmtTime(v)}</option>`;
    }
    $('resTime').innerHTML = opts;

    ['resDate', 'resTime', 'resGuests'].forEach((id) => $(id).addEventListener('change', resetTablePick));

    $('findTables').addEventListener('click', async () => {
      const box = $('resAlert'); hideBox(box);
      selectedTable = null;
      try {
        const q = `date=${encodeURIComponent($('resDate').value)}&time=${encodeURIComponent($('resTime').value)}&guests=${encodeURIComponent($('resGuests').value)}`;
        const { tables } = await api('/api/customer/reservations/availability?' + q);
        $('tableGrid').innerHTML = '<div class="table-grid">' + tables.map((t) => `
          <button type="button" class="table-pick" data-table="${t.id}" ${t.available ? '' : 'disabled'}>
            <strong>${esc(t.table_number)}</strong><span>${t.capacity} seats</span><small>${t.available ? 'Available' : esc(t.reason)}</small>
          </button>`).join('') + '</div>';
        $('bookTable').classList.add('hidden'); $('resNotesBox').classList.add('hidden');
      } catch (err) { alertBox(box, err.message); }
    });

    $('tableGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-table]');
      if (!b || b.disabled) return;
      selectedTable = Number(b.dataset.table);
      $('tableGrid').querySelectorAll('.table-pick').forEach((x) => x.classList.toggle('selected', x === b));
      $('bookTable').classList.remove('hidden'); $('resNotesBox').classList.remove('hidden');
    });

    $('bookTable').addEventListener('click', async () => {
      const box = $('resAlert'); hideBox(box);
      try {
        const r = await api('/api/customer/reservations', {
          method: 'POST',
          body: { table_id: selectedTable, date: $('resDate').value, time: $('resTime').value, guests: Number($('resGuests').value), notes: $('resNotes').value }
        });
        toast(r.message, 'success');
        $('resNotes').value = '';
        resetTablePick();
        loadMyReservations();
      } catch (err) { alertBox(box, err.message); }
    });

    $('resList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-cancel-res]');
      if (!b || !confirm('Cancel this reservation?')) return;
      try {
        const r = await api(`/api/customer/reservations/${b.dataset.cancelRes}/cancel`, { method: 'POST' });
        toast(r.message, 'success');
        loadMyReservations();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function resetTablePick() {
    selectedTable = null;
    $('tableGrid').innerHTML = '';
    $('bookTable').classList.add('hidden'); $('resNotesBox').classList.add('hidden');
  }

  function loadReservations() { setupReservationForm(); loadMyReservations(); }

  async function loadMyReservations() {
    try {
      const { reservations } = await api('/api/customer/reservations');
      if (!reservations.length) { $('resList').innerHTML = empty('📅', 'No reservations yet.'); return; }
      const now = new Date();
      $('resList').innerHTML = reservations.map((r) => {
        const when = parseDate(String(r.reservation_date).slice(0, 10) + ' ' + r.reservation_time);
        const canCancel = ['pending', 'confirmed'].includes(r.status) && when > now;
        const color = r.status === 'confirmed' ? 'success' : r.status === 'cancelled' ? 'danger' : r.status === 'pending' ? 'warning' : 'info';
        return `<div class="order-card"><div>
            <strong>Table ${esc(r.table_number)}</strong> <span class="badge badge-${color}">${esc(r.status)}</span>
            <div class="small">${fmtDate(r.reservation_date)} at ${fmtTime(r.reservation_time)} · ${r.guests} guests</div>
            ${r.notes ? `<div class="small muted">${esc(r.notes)}</div>` : ''}
          </div>${canCancel ? `<button class="btn btn-outline btn-sm" data-cancel-res="${r.id}">Cancel</button>` : ''}</div>`;
      }).join('');
    } catch (e) { $('resList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`; }
  }

  // ============================================================
  // COMPLAINTS
  // ============================================================
  async function showComplaints(param) {
    try {
      const [{ orders }, { complaints }] = await Promise.all([api('/api/customer/orders'), api('/api/customer/complaints')]);
      $('cmpOrder').innerHTML = '<option value="">— Not about a specific order —</option>' +
        orders.map((o) => `<option value="${o.id}">${esc(o.order_number)} · ${fmtDateTime(o.placed_at)} · ${money(o.total)}</option>`).join('');
      if (param) $('cmpOrder').value = String(param);

      $('cmpList').innerHTML = complaints.length ? complaints.map((c) => `
        <div class="order-card" style="display:block">
          <div><strong>${esc(c.subject)}</strong> <span class="badge ${c.status === 'resolved' ? 'badge-success' : c.status === 'in_review' ? 'badge-warning' : 'badge-info'}">${esc(c.status.replace('_', ' '))}</span></div>
          <div class="small muted">${fmtDateTime(c.created_at)}${c.order_number ? ' · ' + esc(c.order_number) : ''}</div>
          <p class="small" style="margin:6px 0 0">${esc(c.message)}</p>
          ${c.admin_reply ? `<div class="form-alert info" style="margin:8px 0 0"><b>Restaurant reply:</b> ${esc(c.admin_reply)}</div>` : ''}
        </div>`).join('') : empty('💬', 'No complaints. We hope everything was great!');
    } catch (e) { $('cmpList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`; }
  }

  $('complaintForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('cmpAlert'); hideBox(box);
    try {
      const r = await api('/api/customer/complaints', {
        method: 'POST',
        body: { order_id: $('cmpOrder').value || null, subject: $('cmpSubject').value, message: $('cmpMessage').value }
      });
      toast(r.message, 'success');
      $('cmpSubject').value = ''; $('cmpMessage').value = '';
      showComplaints('');
    } catch (err) { alertBox(box, err.message); }
  });

  // ============================================================
  // PROFILE
  // ============================================================
  function fillProfile() {
    const u = Dash.user;
    $('pFirst').value = u.first_name || ''; $('pLast').value = u.last_name || '';
    $('pEmail').value = u.email || ''; $('pPhone').value = u.phone || ''; $('pAddress').value = u.address || '';
  }

  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('profAlert'); hideBox(box);
    try {
      const r = await api('/api/auth/profile', {
        method: 'PUT',
        body: { first_name: $('pFirst').value, last_name: $('pLast').value, phone: $('pPhone').value, address: $('pAddress').value }
      });
      alertBox(box, r.message, 'success');
      setTimeout(() => window.location.reload(), 900);
    } catch (err) { alertBox(box, err.message); }
  });

  $('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('pwAlert'); hideBox(box);
    try {
      const r = await api('/api/auth/change-password', { method: 'POST', body: { current_password: $('pwCurrent').value, new_password: $('pwNew').value } });
      alertBox(box, r.message, 'success');
      $('pwCurrent').value = ''; $('pwNew').value = '';
    } catch (err) { alertBox(box, err.message); }
  });
})();