// public/js/rider.js  (delivery rider dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, fmtDateTime, parseDate } = Dash;
  const $ = (id) => document.getElementById(id);

  const RESTAURANT = [31.5204, 74.3587];
  const FALLBACK_CUSTOMER = [31.5497, 74.3436];

  // ----- state (declared BEFORE Dash.init on purpose) -----
  let data = { mine: [], available: [], summary: {} };
  let sharing = null;            // { mode: 'gps' | 'sim', orderId, watchId, timer }
  let lastPos = null;            // my last known position [lat, lng]
  let selectedId = null;         // order shown on the map
  let map = null, riderMarker = null, mapKey = '';
  const layers = {};

  const user = await Dash.init({
    role: 'rider',
    title: 'Delivery Rider',
    nav: [
      { key: 'deliveries', label: 'My Deliveries', icon: '🛵' },
      { key: 'history', label: 'History', icon: '📜' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: { deliveries: loadOrders, history: loadHistory }
  });
  if (!user) return;

  setInterval(() => { if (!document.hidden && Dash.current().key === 'deliveries') loadOrders(); }, 8000);

  // countdown timers tick every second
  setInterval(() => {
    document.querySelectorAll('.js-countdown').forEach((el) => {
      const left = Number(el.dataset.deadline) - Date.now();
      const abs = Math.abs(left);
      const text = String(Math.floor(abs / 60000)).padStart(2, '0') + ':' + String(Math.floor((abs % 60000) / 1000)).padStart(2, '0');
      el.textContent = left >= 0 ? '⏱ ' + text + ' left' : '⚠️ LATE by ' + text;
      el.classList.toggle('late', left < 0);
    });
  }, 1000);

  const customerPos = (o) => (o.latitude !== null && o.longitude !== null ? [o.latitude, o.longitude] : FALLBACK_CUSTOMER);
  const isActive = (o) => ['picked_up', 'on_the_way'].includes(o.delivery_status);
  const emptyBox = (icon, text) => `<div class="empty-state"><div class="big">${icon}</div><p>${text}</p></div>`;

  // ============================================================
  // LOAD + DRAW
  // ============================================================
  async function loadOrders() {
    try {
      data = await api('/api/rider/orders');
      render();
    } catch (e) {
      $('myDeliveries').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function render() {
    const s = data.summary;
    $('riderStats').innerHTML = `
      <div class="stat-card"><div class="num">${s.active}</div><div class="lbl">Active deliveries</div></div>
      <div class="stat-card"><div class="num">${s.delivered_today}</div><div class="lbl">Delivered today</div></div>
      <div class="stat-card"><div class="num">${money(s.cash_to_hand_over)}</div><div class="lbl">Cash to hand to billing</div></div>`;

    $('myDeliveries').innerHTML = data.mine.length
      ? data.mine.map(cardHtml).join('')
      : '<div class="panel">' + emptyBox('🛵', 'You have no active deliveries right now. New orders appear here automatically.') + '</div>';

    $('availablePanel').classList.toggle('hidden', !data.available.length);
    $('availableList').innerHTML = data.available.map((a) => `
      <div class="order-card">
        <div><strong>${esc(a.order_number)}</strong> <span class="badge badge-info">${esc(a.order_status)}</span>
          <div class="small">📍 ${esc(a.delivery_address || '')}</div>
          <div class="small muted">${esc(a.items_text || '')} · ${money(a.total)}</div></div>
        <button class="btn btn-primary btn-sm" data-act="claim" data-id="${a.id}">Accept delivery</button>
      </div>`).join('');

    // stop sharing if that delivery is no longer active
    if (sharing && !data.mine.some((o) => o.id === sharing.orderId && isActive(o))) stopSharing(true);
    updateMap();
  }

  function mapsLink(o) {
    const dest = o.latitude !== null && o.longitude !== null ? o.latitude + ',' + o.longitude : encodeURIComponent(o.delivery_address || '');
    return 'https://www.google.com/maps/dir/?api=1&destination=' + dest;
  }

  function cardHtml(o) {
    const cod = o.payment_method === 'cod' && o.payment_status === 'pending';
    const deadline = parseDate(o.placed_at).getTime() + o.allowed_minutes * 60000;
    const active = isActive(o);
    let actions = '';

    if (!active) {
      if (o.order_status === 'ready') {
        if (o.handed_over) {
          actions = `<button class="btn btn-success btn-sm" data-act="pickup" data-id="${o.id}">✅ Confirm food pickup</button>`;
        } else {
          actions = `<button class="btn btn-outline btn-sm" data-act="arrived" data-id="${o.id}">📍 I am at the restaurant</button>
                     <button class="btn btn-outline btn-sm" disabled>Waiting for the waiter to hand over</button>`;
        }
      } else {
        actions = '<button class="btn btn-outline btn-sm" disabled>The kitchen is still preparing this order</button>';
      }
    } else {
      const mine = sharing && sharing.orderId === o.id;
      if (o.delivery_status === 'picked_up') actions += `<button class="btn btn-primary btn-sm" data-act="ontheway" data-id="${o.id}">🛵 Start delivery (on the way)</button>`;
      actions += mine
        ? `<button class="btn btn-outline btn-sm" data-act="stopshare" data-id="${o.id}">⏹ Stop sharing (${sharing.mode === 'sim' ? 'demo' : 'GPS'})</button>`
        : `<button class="btn btn-outline btn-sm" data-act="gps" data-id="${o.id}">📡 Share live GPS</button>
           <button class="btn btn-outline btn-sm" data-act="sim" data-id="${o.id}">🧪 Simulate movement (demo)</button>`;
      actions += `<button class="btn btn-outline btn-sm" data-act="showmap" data-id="${o.id}">🗺️ Show on map</button>
                  <a class="btn btn-outline btn-sm" href="${esc(mapsLink(o))}" target="_blank" rel="noopener">➡️ Directions (Google Maps)</a>
                  <button class="btn btn-success btn-sm" data-act="deliver" data-id="${o.id}">✔ Mark delivered</button>
                  <button class="btn btn-danger btn-sm" data-act="fail" data-id="${o.id}">✖ Failed delivery</button>`;
    }

    const stateBadge = active
      ? `<span class="badge badge-info">${o.delivery_status === 'picked_up' ? 'Picked up' : 'On the way'}</span>`
      : o.order_status === 'ready' ? '<span class="badge badge-success">Ready at counter</span>' : '<span class="badge badge-warning">Being prepared</span>';

    return `
      <div class="delivery-card ${active ? 'active' : ''}">
        <div class="panel-head" style="margin-bottom:6px">
          <h3 style="margin:0">${esc(o.order_number)} ${stateBadge}</h3>
          <span class="big-countdown js-countdown" data-deadline="${deadline}"></span>
        </div>
        <div class="kv">
          <b>Customer</b><span>${esc(o.customer_name)}</span>
          <b>Phone</b><span><a href="tel:${esc(o.customer_phone)}">📞 ${esc(o.customer_phone)}</a></span>
          <b>Address</b><span>${esc(o.delivery_address || '')}</span>
          <b>Items</b><span>${esc(o.items_text || '')}</span>
          ${o.notes ? `<b>Note</b><span>${esc(o.notes)}</span>` : ''}
          <b>Allowed time</b><span>${o.allowed_minutes} min from ${fmtDateTime(o.placed_at)}</span>
        </div>
        ${cod ? `<div class="cod-box">💵 CASH ON DELIVERY: collect ${money(o.total)} from the customer</div>`
              : '<div class="paid-box">✅ Already paid. Do not collect any cash.</div>'}
        <div class="row-gap">${actions}</div>
      </div>`;
  }

  // ============================================================
  // BUTTONS
  // ============================================================
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = Number(b.dataset.id);
    const order = data.mine.find((o) => o.id === id);

    try {
      if (['claim', 'arrived', 'pickup', 'ontheway'].includes(act)) {
        b.disabled = true;
        const r = await api(`/api/rider/orders/${id}/${act}`, { method: 'POST' });
        toast(r.message, 'success');
        if (act === 'pickup') {
          selectedId = id;
          await sendLocation(RESTAURANT[0], RESTAURANT[1]);    // you are standing at the restaurant right now
          toast('Now share your live location so the customer can follow you.');
        }
        loadOrders();
      } else if (act === 'gps') startGps(id);
      else if (act === 'sim' && order) startSim(order);
      else if (act === 'stopshare') stopSharing(false);
      else if (act === 'showmap') { selectedId = id; mapKey = ''; updateMap(); $('mapPanel').scrollIntoView({ behavior: 'smooth' }); }
      else if (act === 'deliver' && order) openDeliverModal(order);
      else if (act === 'fail' && order) openFailModal(order);
    } catch (err) {
      toast(err.message, 'error');
      loadOrders();
    }
  });

  function openDeliverModal(o) {
    const cod = o.payment_method === 'cod' && o.payment_status === 'pending';
    Dash.modal(`
      <h3>Mark ${esc(o.order_number)} as delivered</h3>
      <div class="form-alert error hidden" id="dvAlert"></div>
      ${cod ? `<p>This is a <b>cash on delivery</b> order. The bill is <b>${money(o.total)}</b>.</p>
               <div class="form-group"><label for="dvCash">Cash you collected (Rs.)</label><input class="input" type="number" id="dvCash" min="0" step="0.01" value="${o.total}"></div>
               <p class="field-hint">You must hand this cash to the billing staff today.</p>`
           : '<p>This order is already paid. Just confirm that the customer received it.</p>'}
      <button class="btn btn-success btn-block" id="dvSend" type="button">Confirm delivery</button>`);
    $('dvSend').addEventListener('click', async () => {
      const box = $('dvAlert');
      box.className = 'form-alert hidden';
      try {
        const r = await api(`/api/rider/orders/${o.id}/deliver`, { method: 'POST', body: cod ? { cash_collected: Number($('dvCash').value) } : {} });
        if (sharing && sharing.orderId === o.id) stopSharing(true);
        Dash.closeModal();
        toast(r.message, 'success');
        loadOrders();
      } catch (err) { box.className = 'form-alert error'; box.textContent = err.message; }
    });
  }

  function openFailModal(o) {
    Dash.modal(`
      <h3>Report failed delivery: ${esc(o.order_number)}</h3>
      <div class="form-alert error hidden" id="flAlert"></div>
      <div class="form-group"><label for="flReason">What happened?</label>
        <select class="input" id="flReason">
          <option>Customer not responding</option><option>Customer refused the order</option>
          <option>Wrong or incomplete address</option><option>Other problem</option>
        </select></div>
      <div class="form-group"><label for="flNote">More details (optional)</label><input class="input" id="flNote" maxlength="150"></div>
      <p class="field-hint">The admin will review your report.</p>
      <button class="btn btn-danger btn-block" id="flSend" type="button">Send report</button>`);
    $('flSend').addEventListener('click', async () => {
      const box = $('flAlert');
      box.className = 'form-alert hidden';
      const note = $('flNote').value.trim();
      try {
        const r = await api(`/api/rider/orders/${o.id}/fail`, { method: 'POST', body: { reason: $('flReason').value + (note ? ' - ' + note : '') } });
        if (sharing && sharing.orderId === o.id) stopSharing(true);
        Dash.closeModal();
        toast(r.message, 'success');
        loadOrders();
      } catch (err) { box.className = 'form-alert error'; box.textContent = err.message; }
    });
  }

  // ============================================================
  // LIVE LOCATION (real GPS or demo simulation)
  // ============================================================
  async function sendLocation(lat, lng) {
    lastPos = [lat, lng];
    try { await api('/api/rider/location', { method: 'POST', body: { latitude: lat, longitude: lng } }); } catch (e) { /* ignore a single failure */ }
    updateMap();
  }

  function stopSharing(silent) {
    if (!sharing) return;
    if (sharing.watchId !== undefined && navigator.geolocation) navigator.geolocation.clearWatch(sharing.watchId);
    if (sharing.timer) clearInterval(sharing.timer);
    sharing = null;
    if (!silent) toast('Location sharing stopped.');
    render();
  }

  function startGps(orderId) {
    if (!navigator.geolocation) return toast('This browser does not support GPS.', 'error');
    stopSharing(true);
    let last = 0;
    const watchId = navigator.geolocation.watchPosition(
      (p) => {
        const now = Date.now();
        if (now - last < 4000) return;           // send at most every 4 seconds
        last = now;
        sendLocation(p.coords.latitude, p.coords.longitude);
      },
      (err) => { toast('Could not read your GPS: ' + err.message, 'error'); stopSharing(true); },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
    sharing = { mode: 'gps', orderId, watchId };
    selectedId = orderId;
    render();
    toast('Sharing your live GPS location.', 'success');
  }

  // DEMO: walks from where you are to the customer in 24 steps (about one minute)
  function startSim(order) {
    stopSharing(true);
    const from = lastPos || RESTAURANT;
    const to = customerPos(order);
    const steps = 24;
    let step = 0;
    const timer = setInterval(() => {
      step += 1;
      const f = step / steps;
      sendLocation(from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f);
      if (step >= steps) { stopSharing(true); toast('Demo finished: you reached the customer. Now click "Mark delivered".', 'success'); }
    }, 2500);
    sharing = { mode: 'sim', orderId: order.id, timer };
    selectedId = order.id;
    sendLocation(from[0], from[1]);
    render();
    toast('Demo started: your position moves toward the customer.', 'success');
  }

  // ============================================================
  // MAP
  // ============================================================
  const emoji = (symbol) => L.divIcon({ className: 'emoji-marker', html: symbol, iconSize: [30, 30], iconAnchor: [15, 15] });

  function updateMap() {
    const activeOrders = data.mine.filter(isActive);
    const panel = $('mapPanel');
    if (!activeOrders.length) { panel.classList.add('hidden'); return; }
    if (typeof L === 'undefined') { panel.classList.add('hidden'); return; }

    const order = activeOrders.find((o) => o.id === selectedId) || activeOrders[0];
    selectedId = order.id;
    panel.classList.remove('hidden');
    $('mapNote').textContent = order.order_number + ' · ' + (esc(order.delivery_address || ''));

    const dest = customerPos(order);
    if (!map) {
      map = L.map('riderMap').setView(RESTAURANT, 13);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    }
    const key = order.id + '|' + dest.join(',');
    if (key !== mapKey) {
      mapKey = key;
      ['restaurant', 'customer', 'line'].forEach((k) => { if (layers[k]) map.removeLayer(layers[k]); });
      layers.restaurant = L.marker(RESTAURANT, { icon: emoji('🍽️') }).addTo(map).bindPopup('Restaurant');
      layers.customer = L.marker(dest, { icon: emoji('🏠') }).addTo(map).bindPopup('Customer');
      layers.line = L.polyline([RESTAURANT, dest], { color: '#e67e22', weight: 4, dashArray: '8 8' }).addTo(map);
      map.fitBounds([RESTAURANT, dest], { padding: [40, 40], maxZoom: 15 });
      setTimeout(() => map && map.invalidateSize(), 150);
    }
    if (lastPos) {
      if (!riderMarker) riderMarker = L.marker(lastPos, { icon: emoji('🛵') }).addTo(map).bindPopup('You');
      else riderMarker.setLatLng(lastPos);
    }
  }

  // ============================================================
  // HISTORY
  // ============================================================
  async function loadHistory() {
    try {
      const { deliveries } = await api('/api/rider/history');
      $('historyBody').innerHTML = deliveries.length ? deliveries.map((d) => `
        <tr><td><b>${esc(d.order_number)}</b></td>
        <td><span class="badge ${d.status === 'delivered' ? 'badge-success' : 'badge-danger'}">${esc(d.status)}</span>${d.failure_reason ? `<div class="small muted">${esc(d.failure_reason)}</div>` : ''}</td>
        <td>${esc(d.delivery_address || '')}</td><td>${money(d.total)}</td>
        <td>${d.cash_collected > 0 ? money(d.cash_collected) : '-'}</td>
        <td>${d.cash_collected > 0 ? (d.cash_handed_over ? '<span class="badge badge-success">Yes</span>' : '<span class="badge badge-warning">Not yet</span>') : '-'}</td>
        <td>${fmtDateTime(d.delivered_at)}</td></tr>`).join('') : '<tr><td colspan="7">No deliveries yet.</td></tr>';
    } catch (e) {
      $('historyBody').innerHTML = `<tr><td colspan="7">${esc(e.message)}</td></tr>`;
    }
  }
})();