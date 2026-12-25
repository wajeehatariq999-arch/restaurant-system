// public/js/checkout.js
(async function () {
  'use strict';
  await Rms.ready;
  const { esc, money } = Rms;
  const $ = (id) => document.getElementById(id);
  const RESTAURANT = [31.5204, 74.3587];

  const info = Rms.state.info;
  const user = Rms.state.user;
  const stateBox = $('stateBox');

  const notice = (icon, text, buttons) => {
    stateBox.innerHTML = `<div class="empty-state"><div class="big">${icon}</div><p>${text}</p>${buttons || ''}</div>`;
  };

  // ---- who is allowed here ----
  if (!user) { window.location.href = '/login.html?next=' + encodeURIComponent('/checkout.html'); return; }
  if (user.role !== 'customer') {
    notice('🔒', 'Only customers can place orders. You are logged in as <b>' + esc(user.role) + '</b>. Please log out and use a customer account.',
      `<a class="btn btn-primary" href="${esc(user.dashboard)}">Go to my dashboard</a>`);
    return;
  }
  if (!Rms.getCart().length) {
    notice('🛒', 'Your cart is empty.', '<a class="btn btn-primary" href="/menu.html">Browse the menu</a>');
    return;
  }

  // ---- refresh prices and availability from the server ----
  let cart = Rms.getCart();
  try {
    const { items } = await Rms.api('/api/menu/items');
    const byId = {};
    items.forEach((i) => { byId[i.id] = i; });
    const removed = [];
    cart = cart.filter((c) => {
      const f = byId[c.id];
      if (!f || !f.available) { removed.push(c.name); return false; }
      c.price = f.price; c.name = f.name; c.prep_minutes = f.prep_minutes; c.image_url = f.image_url;
      return true;
    });
    localStorage.setItem('rms_cart', JSON.stringify(cart));
    document.dispatchEvent(new Event('cart:changed'));
    if (removed.length) Rms.toast('Removed (not available): ' + removed.join(', '), 'error');
  } catch (e) { /* keep the cart as it is; the server checks again anyway */ }

  if (!cart.length) { notice('🛒', 'Items in your cart are no longer available.', '<a class="btn btn-primary" href="/menu.html">Browse the menu</a>'); return; }

  if (info.is_weekend && info.discount_percent_today > 0) {
    const b = $('weekendBanner');
    b.textContent = '🎉 Weekend special! ' + info.discount_percent_today + '% OFF is applied to your order';
    b.classList.remove('hidden');
  }

  // ---- state ----
  let orderType = 'delivery';
  let method = '';
  let payAccount = '';
  let pin = null;
  let pickMap = null, pinMarker = null;

  $('checkoutWrap').classList.remove('hidden');
  $('cName').value = user.name || '';
  $('cPhone').value = user.phone || '';
  $('cAddress').value = user.address || '';

  const showAlert = (msg) => { const a = $('formAlert'); a.textContent = msg; a.classList.remove('hidden'); a.scrollIntoView({ behavior: 'smooth', block: 'center' }); };

  // ---- summary ----
  function totals() {
    const subtotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
    const discount = Math.round(subtotal * (info.discount_percent_today || 0)) / 100;
    const tax = Math.round((subtotal - discount) * (info.tax_percent || 0)) / 100;
    const fee = orderType === 'delivery' ? info.delivery_fee || 0 : 0;
    return { subtotal, discount, tax, fee, total: subtotal - discount + tax + fee };
  }
  function renderSummary() {
    const t = totals();
    const prep = Math.max(...cart.map((c) => c.prep_minutes || 20)) + (orderType === 'delivery' ? 20 : 0);
    $('summaryBox').innerHTML = `
      <h3>Order summary</h3>
      ${cart.map((i) => `<div class="summary-line"><span>${i.qty} × ${esc(i.name)}</span><span>${money(i.price * i.qty)}</span></div>`).join('')}
      <hr style="border:none;border-top:1px dashed var(--border);margin:10px 0">
      <div class="summary-line"><span>Subtotal</span><span>${money(t.subtotal)}</span></div>
      ${t.discount > 0 ? `<div class="summary-line discount"><span>Weekend discount (${info.discount_percent_today}%)</span><span>− ${money(t.discount)}</span></div>` : ''}
      <div class="summary-line"><span>Tax (${info.tax_percent}%)</span><span>${money(t.tax)}</span></div>
      ${t.fee > 0 ? `<div class="summary-line"><span>Delivery fee</span><span>${money(t.fee)}</span></div>` : ''}
      <div class="summary-line total"><span>Total</span><span>${money(t.total)}</span></div>
      <p class="field-hint" style="margin-top:10px">⏱ Estimated time: about ${prep} minutes</p>
      <a href="/cart.html" class="btn btn-outline btn-sm btn-block" style="margin-top:6px">Edit cart</a>`;
  }

  // ---- payment options ----
  function renderPayment() {
    const defs = [
      ['jazzcash', 'JazzCash', '📱'], ['easypaisa', 'Easypaisa', '📱'], ['sadapay', 'SadaPay', '📱'], ['bank', 'Bank account', '🏦'],
      ['cod', orderType === 'delivery' ? 'Cash on Delivery' : 'Pay cash at the restaurant', '💵']
    ];
    const online = ['jazzcash', 'easypaisa', 'sadapay', 'bank'];
    const gw = info.gateways || {};
    const list = defs.filter((d) => gw[d[0]] !== false);
    const usable = (k) => !online.includes(k) || info.demo_payment_mode;
    if (!list.some((d) => d[0] === method && usable(d[0]))) {
      const first = list.find((d) => usable(d[0]));
      method = first ? first[0] : '';
    }

    $('payOptions').innerHTML = list.map(([key, label, icon]) => `
      <label class="pay-option ${method === key ? 'selected' : ''} ${usable(key) ? '' : 'disabled'}">
        <input type="radio" name="payMethod" value="${key}" ${method === key ? 'checked' : ''} ${usable(key) ? '' : 'disabled'}>
        <span>${icon} ${label}${usable(key) ? '' : ' (unavailable)'}</span>
      </label>`).join('') || '<div class="form-alert error">No payment methods are available right now.</div>';

    if (online.includes(method)) {
      const isBank = method === 'bank';
      $('payDemo').innerHTML = `
        <div class="demo-pay">
          <span class="demo-tag">🧪 DEMO PAYMENT MODE</span>
          <p class="small" style="margin:0 0 10px">No real money is charged and no real account is contacted. Enter any valid-looking number to simulate a successful payment.</p>
          <label for="payAccount" style="font-weight:600;font-size:14px">${isBank ? 'Bank account number or IBAN' : 'Your mobile wallet number'}</label>
          <input class="input" id="payAccount" maxlength="30" value="${esc(payAccount)}" placeholder="${isBank ? 'PK36SCBL0000001123456702' : '03001234567'}">
          <div class="field-hint">Only the last 4 digits are saved.</div>
        </div>`;
      $('payAccount').addEventListener('input', (e) => { payAccount = e.target.value; });
    } else {
      $('payDemo').innerHTML = method
        ? `<div class="form-alert info" style="margin-top:6px">${orderType === 'delivery' ? 'Please keep the exact cash ready. You pay the rider when the food arrives.' : 'You will pay cash at the counter.'}</div>` : '';
    }
  }

  $('payOptions').addEventListener('change', (e) => {
    if (e.target.name === 'payMethod') { method = e.target.value; renderPayment(); }
  });

  // ---- order type ----
  function setType(type) {
    orderType = type;
    document.querySelectorAll('.type-card').forEach((c) => {
      const on = c.querySelector('input').value === type;
      c.classList.toggle('selected', on);
      c.querySelector('input').checked = on;
    });
    $('addressBox').classList.toggle('hidden', type !== 'delivery');
    $('tableBox').classList.toggle('hidden', type !== 'dine_in');
    if (type === 'delivery') setupMap();
    renderSummary();
    renderPayment();
  }
  $('typeCards').addEventListener('change', (e) => { if (e.target.name === 'orderType') setType(e.target.value); });

  // ---- tables (dine-in) ----
  try {
    const { tables } = await Rms.api('/api/customer/tables');
    $('cTable').innerHTML = '<option value="">— Select your table —</option>' +
      tables.map((t) => `<option value="${t.id}">Table ${esc(t.table_number)} (${t.capacity} seats)</option>`).join('');
  } catch (e) { $('cTable').innerHTML = '<option value="">Tables unavailable</option>'; }

  // ---- delivery map ----
  function setPin(lat, lng, move) {
    pin = { lat, lng };
    if (pinMarker) pinMarker.setLatLng([lat, lng]);
    else pinMarker = L.marker([lat, lng], { icon: L.divIcon({ className: 'emoji-marker', html: '📍', iconSize: [30, 30], iconAnchor: [15, 28] }) }).addTo(pickMap);
    if (move) pickMap.setView([lat, lng], 16);
    $('pinText').textContent = '📍 Pin set (' + lat.toFixed(4) + ', ' + lng.toFixed(4) + '). Click the map again to move it.';
  }
  function setupMap() {
    if (typeof L === 'undefined') { $('pickMap').innerHTML = '<div class="empty-state">Map could not load (internet needed). You can still type your address.</div>'; return; }
    if (!pickMap) {
      pickMap = L.map('pickMap').setView(RESTAURANT, 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(pickMap);
      pickMap.on('click', (e) => setPin(e.latlng.lat, e.latlng.lng, false));
    }
    setTimeout(() => pickMap.invalidateSize(), 150);
  }
  $('locateBtn').addEventListener('click', () => {
    if (!navigator.geolocation) return Rms.toast('Your browser does not support location.', 'error');
    navigator.geolocation.getCurrentPosition(
      (p) => { setupMap(); if (pickMap) setPin(p.coords.latitude, p.coords.longitude, true); },
      () => Rms.toast('Could not get your location. Click the map instead.', 'error'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  // ---- closed notice ----
  if (!info.is_open) {
    $('formAlert').textContent = 'The restaurant is closed right now (open ' + Rms.formatTime(info.open_time) + ' – ' + Rms.formatTime(info.close_time) + '). You can prepare your order, but it cannot be placed until we open.';
    $('formAlert').classList.remove('hidden');
    $('placeBtn').disabled = true;
  }

  // ---- place the order ----
  $('checkoutForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('formAlert').classList.add('hidden');

    const name = $('cName').value.trim();
    const phone = $('cPhone').value.trim();
    const address = $('cAddress').value.trim();
    if (name.length < 2) return showAlert('Please enter your name.');
    if (!/^(\+92|0)3\d{9}$/.test(phone.replace(/[\s-]/g, ''))) return showAlert('Please enter a valid mobile number like 03001234567.');
    if (orderType === 'delivery' && address.length < 8) return showAlert('Please enter your full delivery address.');
    if (orderType === 'dine_in' && !$('cTable').value) return showAlert('Please select your table number.');
    if (!method) return showAlert('Please choose a payment method.');

    const btn = $('placeBtn');
    btn.disabled = true; btn.textContent = 'Placing your order…';
    try {
      const data = await Rms.api('/api/customer/orders', {
        method: 'POST',
        body: {
          items: cart.map((c) => ({ id: c.id, qty: c.qty })),
          order_type: orderType,
          table_id: orderType === 'dine_in' ? Number($('cTable').value) : null,
          name, phone,
          address: orderType === 'delivery' ? address : null,
          latitude: orderType === 'delivery' && pin ? pin.lat : null,
          longitude: orderType === 'delivery' && pin ? pin.lng : null,
          notes: $('cNotes').value.trim(),
          payment: { method, account: payAccount }
        }
      });
      Rms.clearCart();
      const o = data.order;
      $('checkoutWrap').classList.add('hidden');
      $('weekendBanner').classList.add('hidden');
      $('successBox').classList.remove('hidden');
      $('successBox').innerHTML = `
        <div class="success-box">
          <div class="check">✅</div>
          <h2>Thank you! Your order is placed.</h2>
          <div class="order-no">${esc(o.order_number)}</div>
          <p>Total: <b>${money(o.total)}</b> · Payment: <b>${o.payment_status === 'paid' ? 'Paid (demo)' : orderType === 'delivery' ? 'Cash on delivery' : 'Cash at restaurant'}</b></p>
          <p class="muted">Estimated time: about ${o.estimated_minutes} minutes. You can follow every step live from your dashboard.</p>
          <div class="hero-actions" style="justify-content:center">
            <a class="btn btn-primary" href="/dashboard/customer#orders-${o.id}">Track my order</a>
            <a class="btn btn-outline" href="/menu.html">Back to menu</a>
          </div>
        </div>`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showAlert(err.message);
      btn.disabled = false; btn.textContent = 'Place order';
    }
  });

  // start
  document.addEventListener('cart:changed', () => {
    const fresh = Rms.getCart();
    if (!$('successBox').classList.contains('hidden')) return;
    cart = cart.map((c) => { const f = fresh.find((x) => x.id === c.id); return f ? { ...c, qty: f.qty } : null; }).filter(Boolean);
    renderSummary();
  });
  setType('delivery');
})();