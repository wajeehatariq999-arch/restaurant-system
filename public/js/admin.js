// public/js/admin.js  (admin dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, fmtDateTime, fmtDate, fmtTime, parseDate, statusBadge } = Dash;
  const $ = (id) => document.getElementById(id);

  const TYPE = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Home delivery' };
  const METHOD = { jazzcash: 'JazzCash', easypaisa: 'Easypaisa', sadapay: 'SadaPay', bank: 'Bank account', cod: 'Cash on delivery', cash: 'Cash at restaurant' };
  const PAY_COLOR = { paid: 'success', pending: 'warning', failed: 'danger', refunded: 'info' };
  const DEL_LABEL = { unassigned: 'No rider', assigned: 'Rider assigned', picked_up: 'Picked up', on_the_way: 'On the way', delivered: 'Delivered', failed: 'Failed' };
  const CMP_COLOR = { open: 'info', in_review: 'warning', resolved: 'success' };
  const FOOD_IMG = '/assets/images/foods/';
  const CAT_IMG = '/assets/images/categories/';
  const PLACEHOLDER = '/assets/images/placeholder.svg';

  // ----- state (declared BEFORE Dash.init on purpose) -----
  let categories = [];
  let items = [];
  let staff = [];
  let roles = [];
  let tables = [];
  let lastReport = null;
  let recipe = { foodId: 0, name: '', lines: [], ingredients: [] };

  const loaders = {
    overview: loadOverview, orders: loadOrders, deliveries: loadDeliveries, menu: loadMenu, tables: loadTables,
    reservations: loadReservations, feedback: loadFeedback, customers: loadCustomers, staff: loadStaff,
    performance: loadPerformance, reports: loadReport, settings: loadSettings
  };

  const user = await Dash.init({
    role: 'admin',
    title: 'Administrator',
    nav: [
      { key: 'overview', label: 'Overview', icon: '🏠' },
      { key: 'orders', label: 'Orders', icon: '🧾' },
      { key: 'deliveries', label: 'Deliveries', icon: '🛵' },
      { key: 'menu', label: 'Menu', icon: '🍽️' },
      { key: 'tables', label: 'Tables', icon: '🪑' },
      { key: 'reservations', label: 'Reservations', icon: '📅' },
      { key: 'feedback', label: 'Feedback and Complaints', icon: '⭐' },
      { key: 'customers', label: 'Customers', icon: '👥' },
      { key: 'staff', label: 'Staff Accounts', icon: '🧑‍🍳' },
      { key: 'performance', label: 'Staff Performance', icon: '📈' },
      { key: 'reports', label: 'Sales Reports', icon: '📊' },
      { key: 'settings', label: 'Settings', icon: '⚙️' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: { ...loaders, orders: (p) => { loadOrders(); if (p) openOrder(Number(p)); } }
  });
  if (!user) return;

  // live pages refresh by themselves (but not while a popup window is open)
  setInterval(() => {
    if (document.hidden || document.querySelector('.modal.open')) return;
    const k = Dash.current().key;
    if (['overview', 'orders', 'deliveries'].includes(k)) loaders[k]();
  }, 15000);

  // ============================================================
  // helpers
  // ============================================================
  const empty = (icon, text) => `<div class="empty-state" style="padding:22px"><div class="big">${icon}</div><p>${text}</p></div>`;
  const showErr = (el, msg) => { el.className = 'form-alert error'; el.textContent = msg; };
  const hideErr = (el) => { el.className = 'form-alert error hidden'; el.textContent = ''; };
  const pBadge = (s) => `<span class="badge badge-${PAY_COLOR[s] || ''}">${esc(s)}</span>`;
  const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
  const pad2 = (n) => String(n).padStart(2, '0');
  const localDate = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const shortDate = (s) => { const d = parseDate(s + 'T00:00:00'); return d.getDate() + ' ' + d.toLocaleString('en-GB', { month: 'short' }); };
  const foodImg = (f) => (f ? FOOD_IMG + encodeURIComponent(f) : PLACEHOLDER);
  const catImg = (f) => (f ? CAT_IMG + encodeURIComponent(f) : PLACEHOLDER);
  const isLate = (placed, minutes) => Date.now() > parseDate(placed).getTime() + minutes * 60000;

  function barChart(days, key, format) {
    const max = Math.max(...days.map((d) => d[key]), 1);
    const many = days.length > 14;
    const step = Math.ceil(days.length / 10);
    return '<div class="bars">' + days.map((d, i) => {
      const px = Math.max(2, Math.round((d[key] / max) * 130));
      const showLbl = !many || i % step === 0;
      return `<div class="bar-col" title="${esc(shortDate(d.date))}: ${esc(format(d[key]))}">
        ${many ? '' : `<div class="bar-val">${esc(format(d[key]))}</div>`}
        <div class="bar" style="height:${px}px"></div>
        <div class="bar-lbl">${showLbl ? esc(shortDate(d.date)) : ''}</div></div>`;
    }).join('') + '</div>';
  }

  // ============================================================
  // OVERVIEW
  // ============================================================
  async function loadOverview() {
    try {
      const s = await api('/api/admin/summary');
      const card = (href, cls, n, label, small) =>
        `<a class="stat-card ${cls}" href="${href}"><div class="num">${n}</div><div class="lbl">${label}</div>${small ? `<small>${small}</small>` : ''}</a>`;
      $('adStats').innerHTML =
        card('#reports', 'good', money(s.sales_today), 'Sales today', s.completed_today + ' completed order(s)') +
        card('#orders', '', s.orders_today, 'Orders placed today', s.cancelled_today + ' cancelled') +
        card('#orders', s.active_orders ? 'warn' : '', s.active_orders, 'Active orders right now') +
        card('#reservations', '', s.reservations_today, 'Reservations today') +
        card('#customers', '', s.customers, 'Customers') +
        card('#staff', '', s.staff, 'Active staff accounts') +
        card('#feedback', '', s.rating_count ? s.avg_rating + ' / 5' : '-', 'Average rating', s.rating_count + ' review(s)');

      const todo = [];
      if (s.unassigned_deliveries) todo.push(['#deliveries', s.unassigned_deliveries + ' delivery order(s) have no rider. Assign one.']);
      if (s.waiting_orders) todo.push(['#orders', s.waiting_orders + ' order(s) have waited more than 10 minutes for the chef to accept.']);
      if (s.failed_deliveries) todo.push(['#deliveries', s.failed_deliveries + ' failed delivery report(s) in the last 7 days to review.']);
      if (s.open_complaints) todo.push(['#feedback', s.open_complaints + ' complaint(s) are waiting for a reply.']);
      if (s.low_stock) todo.push(['#menu', s.low_stock + ' ingredient(s) are at or below the reorder level (the inventory manager has been alerted).']);
      $('adAlerts').innerHTML = todo.length
        ? todo.map((t) => `<a class="check-todo" href="${t[0]}">⚠️ ${esc(t[1])}</a>`).join('')
        : '<div class="check-ok">✅ Nothing needs your attention right now.</div>';

      $('adChart').innerHTML = barChart(s.series, 'revenue', (v) => (v >= 1000 ? Math.round(v / 100) / 10 + 'k' : String(Math.round(v))));
      $('adTop').innerHTML = s.top_items.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Dish</th><th>Sold</th><th class="num-right">Revenue</th></tr></thead><tbody>` +
          s.top_items.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td class="num-right">${money(i.revenue)}</td></tr>`).join('') + '</tbody></table></div>'
        : empty('🍽️', 'No completed orders in the last 7 days.');
    } catch (e) {
      $('adStats').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // ORDERS
  // ============================================================
  async function loadOrders() {
    const q = new URLSearchParams();
    [['q', 'oQ'], ['status', 'oStatus'], ['type', 'oType'], ['from', 'oFrom'], ['to', 'oTo']].forEach(([k, id]) => {
      const v = $(id).value.trim();
      if (v) q.set(k, v);
    });
    try {
      const { orders } = await api('/api/admin/orders?' + q.toString());
      $('ordersCount').textContent = orders.length + ' order(s)' + (orders.length === 200 ? ' (showing the latest 200)' : '');
      $('ordersBody').innerHTML = orders.length ? orders.map((o) => `
        <tr>
          <td>${fmtDateTime(o.placed_at)}</td>
          <td><b>${esc(o.order_number)}</b></td>
          <td>${esc(o.customer_name)}</td>
          <td>${TYPE[o.order_type]}${o.table_number ? ' · ' + esc(o.table_number) : ''}</td>
          <td>${statusBadge(o.status)}</td>
          <td>${esc(METHOD[o.method] || '-')} ${o.payment_status ? pBadge(o.payment_status) : ''}</td>
          <td>${esc(o.rider_name || '-')}</td>
          <td>${money(o.total)}</td>
          <td><button class="btn btn-outline btn-sm" data-act="order" data-id="${o.id}">View</button></td>
        </tr>`).join('') : '<tr><td colspan="9">No orders match.</td></tr>';
    } catch (e) {
      $('ordersBody').innerHTML = `<tr><td colspan="9">${esc(e.message)}</td></tr>`;
    }
  }
  $('oSearch').addEventListener('click', loadOrders);
  $('oQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadOrders(); });
  ['oStatus', 'oType', 'oFrom', 'oTo'].forEach((id) => $(id).addEventListener('change', loadOrders));

  async function openOrder(id) {
    Dash.modal('<div class="loading">Loading…</div>');
    try {
      const d = await api('/api/admin/orders/' + id);
      const o = d.order, p = d.payment, dl = d.delivery, fb = d.feedback;
      Dash.modal(`
        <h3>${esc(o.order_number)} ${statusBadge(o.status)}</h3>
        <div class="kv">
          <b>Customer</b><span>${esc(o.customer_name)}${o.customer_phone && o.customer_phone !== '-' ? ' · ' + esc(o.customer_phone) : ''}</span>
          ${o.account_email ? `<b>Account</b><span>${esc(o.account_name)} (${esc(o.account_email)})</span>` : '<b>Account</b><span>Walk-in customer (typed by a waiter)</span>'}
          <b>Type</b><span>${TYPE[o.order_type]}${o.table_number ? ' · Table ' + esc(o.table_number) : ''}</span>
          ${o.delivery_address ? `<b>Address</b><span>${esc(o.delivery_address)}</span>` : ''}
          <b>Placed</b><span>${fmtDateTime(o.placed_at)}</span>
          <b>Accepted</b><span>${fmtDateTime(o.accepted_at)}</span>
          <b>Ready</b><span>${fmtDateTime(o.ready_at)}</span>
          <b>Completed</b><span>${fmtDateTime(o.completed_at)}</span>
          <b>Chef</b><span>${esc(o.chef_name || '-')}</span>
          <b>${o.order_type === 'delivery' ? 'Handed over by' : 'Waiter'}</b><span>${esc(o.waiter_name || '-')}</span>
          ${o.notes ? `<b>Note</b><span>${esc(o.notes)}</span>` : ''}
          ${o.cancel_reason ? `<b>Cancel reason</b><span>${esc(o.cancel_reason)}</span>` : ''}
        </div>
        <table class="bill-lines" style="margin-top:14px">
          <tr><th>Item</th><th>Qty</th><th>Price</th></tr>
          ${d.items.map((i) => `<tr><td>${esc(i.item_name)}</td><td>${i.quantity}</td><td>${money(i.subtotal)}</td></tr>`).join('')}
          <tr><td colspan="2">Subtotal</td><td>${money(o.subtotal)}</td></tr>
          ${o.discount_amount > 0 ? `<tr class="disc"><td colspan="2">Discount (${o.discount_percent}%)</td><td>− ${money(o.discount_amount)}</td></tr>` : ''}
          <tr><td colspan="2">Tax</td><td>${money(o.tax_amount)}</td></tr>
          ${o.delivery_fee > 0 ? `<tr><td colspan="2">Delivery fee</td><td>${money(o.delivery_fee)}</td></tr>` : ''}
          <tr class="total"><td colspan="2">Total</td><td>${money(o.total)}</td></tr>
        </table>
        ${p ? `<p class="small" style="margin:12px 0 0"><b>Payment:</b> ${esc(METHOD[p.method])} ${pBadge(p.status)}${p.is_demo && !['cash', 'cod'].includes(p.method) ? ' <span class="badge badge-warning">demo</span>' : ''}
          ${p.transaction_ref ? ' · ref ' + esc(p.transaction_ref) : ''}${d.invoice_number ? ' · invoice ' + esc(d.invoice_number) : ''}</p>` : ''}
        ${dl ? `<p class="small" style="margin:8px 0 0"><b>Delivery:</b> ${esc(DEL_LABEL[dl.status])} · rider ${esc(dl.rider_name || 'not assigned')}${dl.rider_phone ? ' (' + esc(dl.rider_phone) + ')' : ''}
          · allowed ${dl.allowed_minutes} min${dl.delivered_at ? ' · delivered ' + fmtDateTime(dl.delivered_at) : ''}${dl.failure_reason ? ' · ' + esc(dl.failure_reason) : ''}
          ${dl.cash_collected > 0 ? ' · cash ' + money(dl.cash_collected) + (dl.cash_handed_over ? ' (received by billing)' : ' (not yet handed to billing)') : ''}</p>` : ''}
        ${fb ? `<p class="small" style="margin:8px 0 0"><b>Feedback:</b> food ${fb.food_rating}/5 · service ${fb.service_rating}/5 · management ${fb.management_rating}/5${fb.comment ? ' · “' + esc(fb.comment) + '”' : ''}</p>` : ''}
        <div class="row-gap" style="margin-top:16px">
          ${d.can_assign ? `<button class="btn btn-primary btn-sm" data-act="assign" data-id="${o.id}">${dl.rider_id ? 'Change rider' : 'Assign rider'}</button>` : ''}
          ${d.can_cancel ? `<button class="btn btn-danger btn-sm" data-act="cancel-order" data-id="${o.id}" data-number="${esc(o.order_number)}">Cancel order</button>` : ''}
        </div>`);
    } catch (e) {
      Dash.modal(`<div class="form-alert error">${esc(e.message)}</div>`);
    }
  }

  function openCancelModal(id, number) {
    Dash.modal(`
      <h3>Cancel ${esc(number)}</h3>
      <p class="muted small">Ingredients are returned to stock. If the customer already paid, the billing staff are told to refund. The customer is informed.</p>
      <div class="form-alert error hidden" id="coAlert"></div>
      <div class="form-group"><label for="coReason">Reason</label>
        <select class="input" id="coReason"><option>Item not available</option><option>Kitchen problem</option><option>Customer request</option><option>Suspected fake order</option><option>Other reason</option></select></div>
      <button class="btn btn-danger btn-block" id="coSend" type="button">Cancel this order</button>`);
    $('coSend').addEventListener('click', async () => {
      const box = $('coAlert');
      hideErr(box);
      $('coSend').disabled = true;
      try {
        const r = await api(`/api/admin/orders/${id}/cancel`, { method: 'POST', body: { reason: $('coReason').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        reloadCurrent();
      } catch (err) { showErr(box, err.message); $('coSend').disabled = false; }
    });
  }

  async function openAssignModal(orderId) {
    Dash.modal('<div class="loading">Loading…</div>');
    try {
      const { riders } = await api('/api/admin/riders');
      const usable = riders.filter((r) => r.is_active);
      Dash.modal(`
        <h3>Assign a rider</h3>
        <div class="form-alert error hidden" id="asAlert"></div>
        ${usable.length ? `<div class="form-group"><label for="asRider">Rider</label>
          <select class="input" id="asRider">${usable.map((r) => `<option value="${r.id}">${esc(r.name)} · ${r.active_count} active delivery(ies)</option>`).join('')}</select></div>
          <p class="field-hint">If the food was already handed to another rider, the waiter will be asked to hand it over again.</p>
          <button class="btn btn-primary btn-block" id="asSend" type="button">Assign rider</button>`
          : '<p>There is no active rider. Create a rider account in <b>Staff Accounts</b> first.</p>'}`);
      if (usable.length) {
        $('asSend').addEventListener('click', async () => {
          const box = $('asAlert');
          hideErr(box);
          try {
            const r = await api(`/api/admin/deliveries/${orderId}/assign`, { method: 'POST', body: { rider_id: Number($('asRider').value) } });
            Dash.closeModal();
            toast(r.message, 'success');
            reloadCurrent();
          } catch (err) { showErr(box, err.message); }
        });
      }
    } catch (e) {
      Dash.modal(`<div class="form-alert error">${esc(e.message)}</div>`);
    }
  }

  // ============================================================
  // DELIVERIES
  // ============================================================
  async function loadDeliveries() {
    try {
      const d = await api('/api/admin/deliveries');
      $('dlActive').innerHTML = d.active.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Order</th><th>Customer</th><th>Address</th><th>Order status</th><th>Delivery</th><th>Rider</th><th>Time</th><th></th></tr></thead><tbody>` +
        d.active.map((o) => {
          const late = isLate(o.placed_at, o.allowed_minutes);
          const canAssign = ['unassigned', 'assigned'].includes(o.delivery_status);
          const loc = o.location_updated_at ? ` · GPS ${fmtDateTime(o.location_updated_at)}` : '';
          return `<tr>
            <td><b>${esc(o.order_number)}</b><div class="small muted">${money(o.total)} · ${esc(METHOD[o.method] || '')}</div></td>
            <td>${esc(o.customer_name)}<div class="small muted">${esc(o.customer_phone)}</div></td>
            <td>${esc(o.delivery_address || '')}</td>
            <td>${statusBadge(o.order_status)}</td>
            <td><span class="badge ${o.delivery_status === 'unassigned' ? 'badge-danger' : 'badge-info'}">${esc(DEL_LABEL[o.delivery_status])}</span></td>
            <td>${esc(o.rider_name || '-')}<div class="small muted">${loc}</div></td>
            <td>${late ? '<span class="badge badge-danger">LATE</span>' : '<span class="badge badge-success">On time</span>'}<div class="small muted">${o.allowed_minutes} min allowed</div></td>
            <td>${canAssign ? `<button class="btn btn-primary btn-sm" data-act="assign" data-id="${o.id}">${o.rider_id ? 'Change' : 'Assign rider'}</button>` : ''}
                <button class="btn btn-outline btn-sm" data-act="order" data-id="${o.id}">View</button></td></tr>`;
        }).join('') + '</tbody></table></div>' : empty('🛵', 'No deliveries in progress.');

      $('dlRiders').innerHTML = d.riders.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Rider</th><th>Phone</th><th>Active</th><th>Delivered today</th><th>Account</th></tr></thead><tbody>` +
        d.riders.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.phone)}</td><td>${r.active_count}</td><td>${r.delivered_today}</td>
          <td><span class="badge ${r.is_active ? 'badge-success' : 'badge-danger'}">${r.is_active ? 'Active' : 'Deactivated'}</span></td></tr>`).join('') + '</tbody></table></div>'
        : empty('🛵', 'No riders yet. Create one in Staff Accounts.');

      $('dlFailed').innerHTML = d.failed.length ? d.failed.map((f) => `
        <div class="order-card">
          <div><strong>${esc(f.order_number)}</strong> <span class="muted small">${fmtDateTime(f.completed_at)}</span>
            <div class="small">Customer: ${esc(f.customer_name)} · rider: ${esc(f.rider_name || '-')}</div>
            <div class="small"><b>Reason:</b> ${esc(f.failure_reason || '-')}</div></div>
          ${f.customer_id ? (f.is_blocked ? '<span class="badge badge-danger">Customer blocked</span>'
            : `<button class="btn btn-danger btn-sm" data-act="block" data-id="${f.customer_id}" data-name="${esc(f.customer_name)}" data-reason="Did not receive order ${esc(f.order_number)} (failed delivery)">Block customer</button>`) : ''}
        </div>`).join('') : '<p class="muted">No failed deliveries.</p>';
    } catch (e) {
      $('dlActive').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // MENU
  // ============================================================
  async function loadMenu() {
    try {
      const d = await api('/api/admin/menu');
      categories = d.categories;
      items = d.items;
      const keep = $('miCat').value;
      $('miCat').innerHTML = '<option value="">All categories</option>' +
        categories.map((c) => `<option value="${c.id}" ${String(c.id) === keep ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
      renderCategories();
      renderItems();
    } catch (e) {
      $('catBody').innerHTML = `<tr><td colspan="6">${esc(e.message)}</td></tr>`;
    }
  }

  function renderCategories() {
    $('catBody').innerHTML = categories.length ? categories.map((c) => `
      <tr>
        <td><div class="cell-flex"><img class="thumb" src="${esc(catImg(c.image))}" alt=""><div><b>${esc(c.name)}</b><div class="small muted">${esc(c.description || '')}</div></div></div></td>
        <td class="small">${esc(c.image || '-')}</td><td>${c.sort_order}</td><td>${c.item_count}</td>
        <td><span class="badge ${c.is_active ? 'badge-success' : 'badge-danger'}">${c.is_active ? 'Shown' : 'Hidden'}</span></td>
        <td><div class="tbl-actions">
          <button class="btn btn-outline btn-sm" data-act="cat-edit" data-id="${c.id}">Edit</button>
          <button class="btn btn-outline btn-sm" data-act="cat-delete" data-id="${c.id}" data-name="${esc(c.name)}">Delete</button>
        </div></td>
      </tr>`).join('') : '<tr><td colspan="6">No categories yet.</td></tr>';
  }

  function renderItems() {
    const q = $('miSearch').value.trim().toLowerCase();
    const cat = $('miCat').value;
    const f = $('miFilter').value;
    const list = items.filter((i) => {
      if (q && !i.name.toLowerCase().includes(q)) return false;
      if (cat && String(i.category_id) !== cat) return false;
      if (f === 'available') return i.is_available && !i.stock_blocked;
      if (f === 'off') return !i.is_available;
      if (f === 'blocked') return !!i.stock_blocked;
      if (f === 'featured') return !!i.is_featured;
      return true;
    });
    $('itemBody').innerHTML = list.length ? list.map((i) => {
      const status = !i.is_available ? '<span class="badge badge-danger">Switched off</span>'
        : i.stock_blocked ? '<span class="badge badge-warning">Hidden: no stock</span>' : '<span class="badge badge-success">Available</span>';
      return `<tr>
        <td><div class="cell-flex"><img class="thumb" src="${esc(foodImg(i.image))}" alt="">
          <div><b>${esc(i.name)}</b> ${i.is_featured ? '<span class="star-on" title="Featured">★</span>' : ''}<div class="small muted">${esc(i.category_name)}</div></div></div></td>
        <td>${money(i.price)}</td><td>${i.prep_minutes} min</td><td>${status}</td>
        <td>${i.recipe_count ? i.recipe_count + ' ingredient(s)' : '<span class="badge badge-warning">No recipe</span>'}</td>
        <td><div class="tbl-actions">
          <button class="btn btn-outline btn-sm" data-act="item-edit" data-id="${i.id}">Edit</button>
          <button class="btn btn-outline btn-sm" data-act="recipe" data-id="${i.id}">Recipe</button>
          <button class="btn btn-outline btn-sm" data-act="item-avail" data-id="${i.id}" data-on="${i.is_available ? 0 : 1}">${i.is_available ? 'Switch off' : 'Switch on'}</button>
          <button class="btn btn-outline btn-sm" data-act="item-feat" data-id="${i.id}" data-on="${i.is_featured ? 0 : 1}">${i.is_featured ? '☆ Unfeature' : '★ Feature'}</button>
          <button class="btn btn-outline btn-sm" data-act="item-delete" data-id="${i.id}" data-name="${esc(i.name)}">Delete</button>
        </div></td></tr>`;
    }).join('') : '<tr><td colspan="6">No dishes match.</td></tr>';
  }
  $('miSearch').addEventListener('input', renderItems);
  $('miCat').addEventListener('change', renderItems);
  $('miFilter').addEventListener('change', renderItems);
  $('addCatBtn').addEventListener('click', () => openCategoryModal(null));
  $('addItemBtn').addEventListener('click', () => openItemModal(null));

  function openCategoryModal(c) {
    const edit = !!c;
    Dash.modal(`
      <h3>${edit ? 'Edit category' : 'Add category'}</h3>
      <div class="form-alert error hidden" id="cgAlert"></div>
      <div class="form-group"><label for="cgName">Name</label><input class="input" id="cgName" maxlength="60" value="${esc(edit ? c.name : '')}"></div>
      <div class="form-group"><label for="cgDesc">Short description</label><input class="input" id="cgDesc" maxlength="200" value="${esc(edit ? c.description || '' : '')}"></div>
      <div class="form-row">
        <div class="form-group"><label for="cgImage">Image file name</label><input class="input" id="cgImage" maxlength="100" placeholder="fast-food.jpg" value="${esc(edit ? c.image || '' : '')}">
          <div class="field-hint">Put the photo in <b>public/assets/images/categories/</b> with exactly this name.</div></div>
        <div class="form-group"><label for="cgSort">Order on the page</label><input class="input" type="number" id="cgSort" min="0" max="999" value="${edit ? c.sort_order : categories.length + 1}"></div>
      </div>
      <label class="check-row"><input type="checkbox" id="cgActive" ${!edit || c.is_active ? 'checked' : ''}><span>Show this category on the website</span></label>
      <button class="btn btn-primary btn-block" id="cgSave" type="button">${edit ? 'Save changes' : 'Add category'}</button>`);
    $('cgSave').addEventListener('click', async () => {
      const box = $('cgAlert');
      hideErr(box);
      try {
        const r = await api(edit ? '/api/admin/categories/' + c.id : '/api/admin/categories', {
          method: edit ? 'PUT' : 'POST',
          body: { name: $('cgName').value, description: $('cgDesc').value, image: $('cgImage').value, sort_order: $('cgSort').value, is_active: $('cgActive').checked }
        });
        Dash.closeModal();
        toast(r.message, 'success');
        loadMenu();
      } catch (err) { showErr(box, err.message); }
    });
  }

  function openItemModal(i) {
    const edit = !!i;
    if (!categories.length) return toast('Please add a category first.', 'error');
    Dash.modal(`
      <h3>${edit ? 'Edit dish' : 'Add dish'}</h3>
      <div class="form-alert error hidden" id="imAlert"></div>
      <div class="form-row">
        <div class="form-group"><label for="imName">Dish name</label><input class="input" id="imName" maxlength="100" value="${esc(edit ? i.name : '')}"></div>
        <div class="form-group"><label for="imCat">Category</label>
          <select class="input" id="imCat">${categories.map((c) => `<option value="${c.id}" ${edit && i.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      </div>
      <div class="form-group"><label for="imDesc">Description</label><textarea class="input" id="imDesc" maxlength="1000">${esc(edit ? i.description || '' : '')}</textarea></div>
      <div class="form-group"><label for="imIng">Ingredients shown to customers (separate with commas)</label><input class="input" id="imIng" maxlength="255" value="${esc(edit ? i.ingredients_text || '' : '')}" placeholder="Chicken, rice, spices"></div>
      <div class="form-row">
        <div class="form-group"><label for="imPrice">Price (Rs.)</label><input class="input" type="number" id="imPrice" min="1" step="any" value="${edit ? i.price : ''}"></div>
        <div class="form-group"><label for="imPrep">Preparation time (minutes)</label><input class="input" type="number" id="imPrep" min="1" max="240" value="${edit ? i.prep_minutes : 20}"></div>
      </div>
      <div class="form-group"><label for="imImage">Image file name</label><input class="input" id="imImage" maxlength="100" placeholder="my-dish.jpg" value="${esc(edit ? i.image || '' : '')}">
        <div class="field-hint">Put the photo in <b>public/assets/images/foods/</b> with exactly this name. Until then the placeholder picture is shown.</div></div>
      <label class="check-row"><input type="checkbox" id="imAvail" ${!edit || i.is_available ? 'checked' : ''}><span>Available for ordering</span></label>
      <label class="check-row"><input type="checkbox" id="imFeat" ${edit && i.is_featured ? 'checked' : ''}><span>Featured on the homepage</span></label>
      <button class="btn btn-primary btn-block" id="imSave" type="button">${edit ? 'Save changes' : 'Add dish'}</button>`);
    $('imSave').addEventListener('click', async () => {
      const box = $('imAlert');
      hideErr(box);
      try {
        const r = await api(edit ? '/api/admin/items/' + i.id : '/api/admin/items', {
          method: edit ? 'PUT' : 'POST',
          body: {
            category_id: Number($('imCat').value), name: $('imName').value, description: $('imDesc').value, ingredients_text: $('imIng').value,
            price: $('imPrice').value, prep_minutes: $('imPrep').value, image: $('imImage').value,
            is_available: $('imAvail').checked, is_featured: $('imFeat').checked
          }
        });
        Dash.closeModal();
        toast(r.message, 'success');
        loadMenu();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ---------- recipe editor ----------
  async function openRecipe(id) {
    Dash.modal('<div class="loading">Loading…</div>');
    try {
      const d = await api(`/api/admin/items/${id}/recipe`);
      recipe = { foodId: id, name: d.item.name, ingredients: d.ingredients, lines: d.lines.map((l) => ({ ingredient_id: l.ingredient_id, quantity: l.quantity })) };
      Dash.modal(`
        <h3>Recipe: ${esc(d.item.name)}</h3>
        <p class="muted small">How much of each ingredient <b>one portion</b> needs. This is what is subtracted from stock every time the dish is ordered.</p>
        <div class="form-alert error hidden" id="rcAlert"></div>
        <div id="rcLines"></div>
        <div class="row-gap" style="margin-top:8px">
          <button class="btn btn-outline btn-sm" data-act="rl-add" type="button">+ Add ingredient</button>
        </div>
        <button class="btn btn-primary btn-block" id="rcSave" type="button" style="margin-top:16px">Save recipe</button>`);
      renderRecipeLines();
      $('rcSave').addEventListener('click', saveRecipe);
    } catch (e) {
      Dash.modal(`<div class="form-alert error">${esc(e.message)}</div>`);
    }
  }

  function renderRecipeLines() {
    const box = $('rcLines');
    if (!box) return;
    if (!recipe.ingredients.length) { box.innerHTML = '<p class="muted">No ingredients exist yet. The inventory manager can add some.</p>'; return; }
    box.innerHTML = recipe.lines.length ? recipe.lines.map((l, idx) => {
      const ing = recipe.ingredients.find((x) => x.id === Number(l.ingredient_id));
      return `<div class="recipe-row">
        <select class="input" data-rl-ing="${idx}">${recipe.ingredients.map((x) => `<option value="${x.id}" ${x.id === Number(l.ingredient_id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <input class="input" type="number" min="0" step="any" data-rl-qty="${idx}" value="${esc(l.quantity)}" placeholder="Qty">
        <span class="small muted">${esc(ing ? ing.unit : '')}</span>
        <button class="icon-btn" type="button" data-act="rl-remove" data-idx="${idx}" aria-label="Remove">✕</button></div>`;
    }).join('') : '<p class="muted">No ingredients yet. Click "+ Add ingredient".</p>';
  }

  async function saveRecipe() {
    const box = $('rcAlert');
    hideErr(box);
    try {
      const r = await api(`/api/admin/items/${recipe.foodId}/recipe`, {
        method: 'PUT',
        body: { lines: recipe.lines.map((l) => ({ ingredient_id: Number(l.ingredient_id), quantity: l.quantity })) }
      });
      Dash.closeModal();
      toast(r.message, 'success');
      loadMenu();
    } catch (err) { showErr(box, err.message); }
  }

  document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-rl-ing]');
    if (sel) { recipe.lines[Number(sel.dataset.rlIng)].ingredient_id = Number(sel.value); renderRecipeLines(); }
  });
  document.addEventListener('input', (e) => {
    const q = e.target.closest('[data-rl-qty]');
    if (q) recipe.lines[Number(q.dataset.rlQty)].quantity = q.value;
  });

  // ============================================================
  // TABLES
  // ============================================================
  async function loadTables() {
    try {
      tables = (await api('/api/admin/tables')).tables;
      $('tableGrid').innerHTML = tables.length ? tables.map((t) => `
        <div class="tile ${t.status}">
          <h4>${esc(t.table_number)}</h4>
          <div class="small muted">${t.capacity} seats</div>
          <div style="margin:6px 0"><span class="badge ${t.status === 'free' ? 'badge-success' : t.status === 'booked' ? 'badge-danger' : 'badge-warning'}">${t.status}</span></div>
          ${t.active_orders ? `<div class="small">🧾 ${esc(t.active_orders)}</div>` : ''}
          ${t.upcoming ? `<div class="small">📅 ${t.upcoming} upcoming reservation(s)</div>` : ''}
          <div class="row-gap">
            <select class="input" data-table-status="${t.id}" style="width:auto;padding:5px 8px;font-size:13px">
              ${['free', 'occupied', 'booked'].map((s) => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
            <button class="btn btn-outline btn-sm" data-act="table-edit" data-id="${t.id}">Edit</button>
            <button class="btn btn-outline btn-sm" data-act="table-delete" data-id="${t.id}" data-name="${esc(t.table_number)}">Delete</button>
          </div>
        </div>`).join('') : empty('🪑', 'No tables yet.');
    } catch (e) {
      $('tableGrid').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }
  $('addTableBtn').addEventListener('click', () => openTableModal(null));

  document.addEventListener('change', async (e) => {
    const s = e.target.closest('[data-table-status]');
    if (!s) return;
    try {
      toast((await api(`/api/admin/tables/${s.dataset.tableStatus}/status`, { method: 'POST', body: { status: s.value } })).message, 'success');
    } catch (err) { toast(err.message, 'error'); }
    loadTables();
  });

  function openTableModal(t) {
    const edit = !!t;
    Dash.modal(`
      <h3>${edit ? 'Edit table' : 'Add table'}</h3>
      <div class="form-alert error hidden" id="tbAlert"></div>
      <div class="form-row">
        <div class="form-group"><label for="tbNumber">Table number</label><input class="input" id="tbNumber" maxlength="10" placeholder="T9" value="${esc(edit ? t.table_number : '')}"></div>
        <div class="form-group"><label for="tbSeats">Seats</label><input class="input" type="number" id="tbSeats" min="1" max="20" value="${edit ? t.capacity : 4}"></div>
      </div>
      <button class="btn btn-primary btn-block" id="tbSave" type="button">${edit ? 'Save changes' : 'Add table'}</button>`);
    $('tbSave').addEventListener('click', async () => {
      const box = $('tbAlert');
      hideErr(box);
      try {
        const r = await api(edit ? '/api/admin/tables/' + t.id : '/api/admin/tables', { method: edit ? 'PUT' : 'POST', body: { table_number: $('tbNumber').value, capacity: $('tbSeats').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        loadTables();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // RESERVATIONS
  // ============================================================
  async function loadReservations() {
    const q = new URLSearchParams();
    q.set('scope', $('rsScope').value);
    [['status', 'rsStatus'], ['date', 'rsDate'], ['q', 'rsQ']].forEach(([k, id]) => { const v = $(id).value.trim(); if (v) q.set(k, v); });
    try {
      const { reservations } = await api('/api/admin/reservations?' + q.toString());
      $('resBody').innerHTML = reservations.length ? reservations.map((r) => {
        const active = ['pending', 'confirmed'].includes(r.status);
        const color = r.status === 'confirmed' ? 'success' : r.status === 'cancelled' ? 'danger' : r.status === 'pending' ? 'warning' : 'info';
        return `<tr><td>${fmtDate(r.reservation_date)}</td><td>${fmtTime(r.reservation_time)}</td><td><b>${esc(r.table_number)}</b></td>
          <td>${esc(r.customer_name)}<div class="small muted">${esc(r.phone)}</div></td><td>${r.guests}</td>
          <td><span class="badge badge-${color}">${esc(r.status)}</span></td><td class="small">${esc(r.notes || '')}</td>
          <td>${active ? `<div class="tbl-actions">
            ${r.status === 'pending' ? `<button class="btn btn-success btn-sm" data-act="res" data-id="${r.id}" data-status="confirmed">Confirm</button>` : ''}
            <button class="btn btn-outline btn-sm" data-act="res" data-id="${r.id}" data-status="completed">Completed</button>
            <button class="btn btn-danger btn-sm" data-act="res" data-id="${r.id}" data-status="cancelled">Cancel</button></div>` : ''}</td></tr>`;
      }).join('') : '<tr><td colspan="8">No reservations match.</td></tr>';
    } catch (e) {
      $('resBody').innerHTML = `<tr><td colspan="8">${esc(e.message)}</td></tr>`;
    }
  }
  $('rsSearch').addEventListener('click', loadReservations);
  $('rsQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadReservations(); });
  ['rsScope', 'rsStatus', 'rsDate'].forEach((id) => $(id).addEventListener('change', loadReservations));

  // ============================================================
  // FEEDBACK AND COMPLAINTS
  // ============================================================
  const stars = (n) => '<span class="stars-static">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>';

  async function loadFeedback() {
    loadComplaints();
    try {
      const d = await api('/api/admin/feedback' + ($('fbLow').checked ? '?low=1' : ''));
      $('fbStats').innerHTML = `
        <div class="stat-card good"><div class="num">${d.stats.count ? d.stats.overall + ' / 5' : '-'}</div><div class="lbl">Overall (${d.stats.count} reviews)</div></div>
        <div class="stat-card"><div class="num">${d.stats.food}</div><div class="lbl">Food</div></div>
        <div class="stat-card"><div class="num">${d.stats.service}</div><div class="lbl">Service</div></div>
        <div class="stat-card"><div class="num">${d.stats.management}</div><div class="lbl">Management</div></div>`;
      $('fbList').innerHTML = d.feedback.length ? d.feedback.map((f) => `
        <div class="order-card" style="display:block">
          <div class="panel-head" style="margin-bottom:4px"><div><strong>${esc(f.customer_name)}</strong> <span class="muted small">· ${esc(f.order_number)} · ${TYPE[f.order_type]} · ${fmtDateTime(f.created_at)}</span></div></div>
          <div class="small">Food ${stars(f.food_rating)} · Service ${stars(f.service_rating)} · Management ${stars(f.management_rating)}</div>
          ${f.comment ? `<p style="margin:6px 0 0;font-style:italic">“${esc(f.comment)}”</p>` : ''}
        </div>`).join('') : empty('⭐', $('fbLow').checked ? 'No low ratings. 🎉' : 'No feedback yet.');
    } catch (e) {
      $('fbList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }
  $('fbLow').addEventListener('change', loadFeedback);
  $('cpStatus').addEventListener('change', loadComplaints);

  let complaints = [];
  async function loadComplaints() {
    try {
      complaints = (await api('/api/admin/complaints?status=' + encodeURIComponent($('cpStatus').value))).complaints;
      $('cpList').innerHTML = complaints.length ? complaints.map((c) => `
        <div class="order-card" style="display:block">
          <div class="panel-head" style="margin-bottom:4px">
            <div><strong>${esc(c.subject)}</strong> <span class="badge badge-${CMP_COLOR[c.status]}">${esc(c.status.replace('_', ' '))}</span></div>
            <button class="btn btn-outline btn-sm" data-act="complaint" data-id="${c.id}">${c.admin_reply ? 'Update' : 'Reply'}</button>
          </div>
          <div class="small muted">${esc(c.customer_name)} · ${esc(c.phone)} · ${fmtDateTime(c.created_at)}${c.order_number ? ' · ' + esc(c.order_number) : ''}</div>
          <p class="small" style="margin:6px 0 0">${esc(c.message)}</p>
          ${c.admin_reply ? `<div class="form-alert info" style="margin:8px 0 0"><b>Your reply:</b> ${esc(c.admin_reply)}</div>` : ''}
        </div>`).join('') : empty('💬', 'No complaints.');
    } catch (e) {
      $('cpList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function openComplaintModal(c) {
    Dash.modal(`
      <h3>${esc(c.subject)}</h3>
      <p class="small muted">${esc(c.customer_name)} · ${fmtDateTime(c.created_at)}</p>
      <p>${esc(c.message)}</p>
      <div class="form-alert error hidden" id="cpAlert"></div>
      <div class="form-group"><label for="cpSt">Status</label>
        <select class="input" id="cpSt">${[['open', 'Open'], ['in_review', 'In review'], ['resolved', 'Resolved']].map((s) => `<option value="${s[0]}" ${c.status === s[0] ? 'selected' : ''}>${s[1]}</option>`).join('')}</select></div>
      <div class="form-group"><label for="cpReply">Reply to the customer (they get a notification)</label><textarea class="input" id="cpReply" maxlength="1000">${esc(c.admin_reply || '')}</textarea></div>
      <button class="btn btn-primary btn-block" id="cpSave" type="button">Save</button>`);
    $('cpSave').addEventListener('click', async () => {
      const box = $('cpAlert');
      hideErr(box);
      try {
        const r = await api('/api/admin/complaints/' + c.id, { method: 'POST', body: { status: $('cpSt').value, reply: $('cpReply').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        loadComplaints();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // CUSTOMERS
  // ============================================================
  async function loadCustomers() {
    try {
      const { customers } = await api('/api/admin/customers?q=' + encodeURIComponent($('cuQ').value.trim()));
      $('cuBody').innerHTML = customers.length ? customers.map((c) => `
        <tr><td><b>${esc(c.first_name + ' ' + c.last_name)}</b><div class="small muted">${esc(c.email)}</div></td>
        <td>${esc(c.phone)}</td><td>${c.orders_count}</td><td>${money(c.spent)}</td>
        <td>${fmtDateTime(c.created_at)}</td><td>${c.last_login ? fmtDateTime(c.last_login) : '-'}</td>
        <td>${c.is_blocked ? `<span class="badge badge-danger">Blocked</span><div class="small muted">${esc(c.blocked_reason || '')}</div>` : '<span class="badge badge-success">Active</span>'}</td>
        <td>${c.is_blocked ? `<button class="btn btn-outline btn-sm" data-act="unblock" data-id="${c.id}" data-name="${esc(c.first_name + ' ' + c.last_name)}">Unblock</button>`
          : `<button class="btn btn-danger btn-sm" data-act="block" data-id="${c.id}" data-name="${esc(c.first_name + ' ' + c.last_name)}" data-reason="">Block</button>`}</td></tr>`).join('')
        : '<tr><td colspan="8">No customers found.</td></tr>';
    } catch (e) {
      $('cuBody').innerHTML = `<tr><td colspan="8">${esc(e.message)}</td></tr>`;
    }
  }
  $('cuSearch').addEventListener('click', loadCustomers);
  $('cuQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadCustomers(); });

  function openBlockModal(id, name, reason) {
    Dash.modal(`
      <h3>Block ${esc(name)}</h3>
      <p class="muted small">A blocked customer is logged out immediately and cannot log in or order. You can unblock them later.</p>
      <div class="form-alert error hidden" id="blAlert"></div>
      <div class="form-group"><label for="blReason">Reason</label><input class="input" id="blReason" maxlength="200" value="${esc(reason)}" placeholder="Why is this customer being blocked?"></div>
      <button class="btn btn-danger btn-block" id="blSend" type="button">Block customer</button>`);
    $('blSend').addEventListener('click', async () => {
      const box = $('blAlert');
      hideErr(box);
      try {
        const r = await api(`/api/admin/customers/${id}/block`, { method: 'POST', body: { reason: $('blReason').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        reloadCurrent();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // STAFF ACCOUNTS
  // ============================================================
  async function loadStaff() {
    try {
      const d = await api('/api/admin/staff');
      staff = d.staff; roles = d.roles;
      $('staffBody').innerHTML = staff.map((s) => `
        <tr><td><b>${esc(s.first_name + ' ' + s.last_name)}</b>${s.id === user.id ? ' <span class="badge badge-info">you</span>' : ''}</td>
        <td>${esc(s.role_label)}</td><td>${esc(s.email)}</td><td>${esc(s.phone)}</td>
        <td>${s.last_login ? fmtDateTime(s.last_login) : 'never'}</td>
        <td><span class="badge ${s.is_active ? 'badge-success' : 'badge-danger'}">${s.is_active ? 'Active' : 'Deactivated'}</span></td>
        <td><div class="tbl-actions">
          <button class="btn btn-outline btn-sm" data-act="staff-edit" data-id="${s.id}">Edit</button>
          <button class="btn btn-outline btn-sm" data-act="staff-pass" data-id="${s.id}" data-name="${esc(s.first_name + ' ' + s.last_name)}">Reset password</button>
          ${s.id === user.id ? '' : `<button class="btn btn-outline btn-sm" data-act="staff-active" data-id="${s.id}" data-on="${s.is_active ? 0 : 1}" data-name="${esc(s.first_name + ' ' + s.last_name)}">${s.is_active ? 'Deactivate' : 'Activate'}</button>`}
        </div></td></tr>`).join('') || '<tr><td colspan="7">No staff.</td></tr>';
    } catch (e) {
      $('staffBody').innerHTML = `<tr><td colspan="7">${esc(e.message)}</td></tr>`;
    }
  }
  $('addStaffBtn').addEventListener('click', async () => {
    if (!roles.length) { try { await loadStaff(); } catch (e) { /* ignore */ } }
    openStaffModal(null);
  });

  function openStaffModal(s) {
    const edit = !!s;
    const self = edit && s.id === user.id;
    Dash.modal(`
      <h3>${edit ? 'Edit staff account' : 'Create staff account'}</h3>
      <div class="form-alert error hidden" id="sfAlert"></div>
      <div class="form-row">
        <div class="form-group"><label for="sfFirst">First name</label><input class="input" id="sfFirst" maxlength="50" value="${esc(edit ? s.first_name : '')}"></div>
        <div class="form-group"><label for="sfLast">Last name</label><input class="input" id="sfLast" maxlength="50" value="${esc(edit ? s.last_name : '')}"></div>
      </div>
      <div class="form-group"><label for="sfEmail">Email (used to log in)</label><input class="input" type="email" id="sfEmail" maxlength="120" value="${esc(edit ? s.email : '')}"></div>
      <div class="form-row">
        <div class="form-group"><label for="sfPhone">Mobile number</label><input class="input" id="sfPhone" maxlength="20" placeholder="03001234567" value="${esc(edit ? s.phone : '')}"></div>
        <div class="form-group"><label for="sfRole">Role</label>
          <select class="input" id="sfRole" ${self ? 'disabled' : ''}>${roles.map((r) => `<option value="${r.name}" ${edit && s.role === r.name ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
      </div>
      ${edit ? '' : `<div class="form-group"><label for="sfPass">Starting password</label><input class="input" type="text" id="sfPass" maxlength="72" autocomplete="off">
        <div class="field-hint">At least 8 characters with a letter and a number. The person can change it after logging in.</div></div>`}
      <button class="btn btn-primary btn-block" id="sfSave" type="button">${edit ? 'Save changes' : 'Create account'}</button>`);
    $('sfSave').addEventListener('click', async () => {
      const box = $('sfAlert');
      hideErr(box);
      const body = { first_name: $('sfFirst').value, last_name: $('sfLast').value, email: $('sfEmail').value, phone: $('sfPhone').value, role: self ? s.role : $('sfRole').value };
      if (!edit) body.password = $('sfPass').value;
      try {
        const r = await api(edit ? '/api/admin/staff/' + s.id : '/api/admin/staff', { method: edit ? 'PUT' : 'POST', body });
        Dash.closeModal();
        toast(r.message, 'success');
        loadStaff();
      } catch (err) { showErr(box, err.message); }
    });
  }

  function openPassModal(id, name) {
    Dash.modal(`
      <h3>Reset password: ${esc(name)}</h3>
      <div class="form-alert error hidden" id="rpAlert"></div>
      <div class="form-group"><label for="rpPass">New password</label><input class="input" type="text" id="rpPass" maxlength="72" autocomplete="off">
        <div class="field-hint">At least 8 characters with a letter and a number. Tell the person this password.</div></div>
      <button class="btn btn-primary btn-block" id="rpSave" type="button">Reset password</button>`);
    $('rpSave').addEventListener('click', async () => {
      const box = $('rpAlert');
      hideErr(box);
      try {
        const r = await api(`/api/admin/staff/${id}/reset-password`, { method: 'POST', body: { password: $('rpPass').value } });
        Dash.closeModal();
        toast(r.message, 'success');
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // STAFF PERFORMANCE
  // ============================================================
  async function loadPerformance() {
    try {
      const d = await api('/api/admin/performance?days=' + encodeURIComponent($('pfDays').value));
      const status = (a) => (a ? '' : ' <span class="badge badge-danger">inactive</span>');
      const group = (title, head, rows) => `<h3 style="margin-top:20px">${title}</h3>` + (rows.length
        ? `<div class="table-wrap"><table class="table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
        : '<p class="muted">No staff with this role.</p>');

      $('pfBody').innerHTML =
        group('👨‍🍳 Chefs', ['Chef', 'Orders cooked', 'Avg. cooking time'],
          d.chefs.map((c) => `<tr><td><b>${esc(c.name)}</b>${status(c.is_active)}</td><td>${c.cooked}</td><td>${c.avg_prep === null ? '-' : c.avg_prep + ' min'}</td></tr>`)) +
        group('🧑‍💼 Waiters', ['Waiter', 'Orders handled', 'Completed'],
          d.waiters.map((w) => `<tr><td><b>${esc(w.name)}</b>${status(w.is_active)}</td><td>${w.handled}</td><td>${w.completed}</td></tr>`)) +
        group('🛵 Delivery riders', ['Rider', 'Delivered', 'On time', 'Avg. delivery time', 'Failed'],
          d.riders.map((r) => {
            const pct = r.delivered ? Math.round((r.on_time / r.delivered) * 100) : null;
            return `<tr><td><b>${esc(r.name)}</b>${status(r.is_active)}</td><td>${r.delivered}</td>
              <td>${pct === null ? '-' : `<div class="cell-flex"><div class="meter"><span style="width:${pct}%"></span></div>${pct}%</div>`}</td>
              <td>${r.avg_minutes === null ? '-' : r.avg_minutes + ' min'}</td><td>${r.failed}</td></tr>`;
          })) +
        group('💳 Billing staff', ['Staff member', 'Payments verified', 'Refunds', 'Refund amount'],
          d.billing.map((b) => `<tr><td><b>${esc(b.name)}</b>${status(b.is_active)}</td><td>${b.verified}</td><td>${b.refunds}</td><td>${money(b.refund_total)}</td></tr>`)) +
        group('📦 Inventory managers', ['Staff member', 'Purchases recorded', 'Wastage records'],
          d.inventory.map((i) => `<tr><td><b>${esc(i.name)}</b>${status(i.is_active)}</td><td>${i.purchases}</td><td>${i.wastage}</td></tr>`));
    } catch (e) {
      $('pfBody').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }
  $('pfDays').addEventListener('change', loadPerformance);

  // ============================================================
  // SALES REPORTS
  // ============================================================
  let reportReady = false;
  function setRange(days) {
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - (days - 1));
    $('rpFrom').value = localDate(from);
    $('rpTo').value = localDate(to);
  }

  async function loadReport() {
    if (!reportReady) {
      reportReady = true;
      setRange(7);
      $('rpTo').max = localDate(new Date());
      $('rpGo').addEventListener('click', loadReport);
      document.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => { setRange(Number(b.dataset.range)); loadReport(); }));
      $('rpPrint').addEventListener('click', printReport);
      $('rpCsv').addEventListener('click', downloadReport);
    }
    try {
      const r = await api(`/api/admin/reports?from=${encodeURIComponent($('rpFrom').value)}&to=${encodeURIComponent($('rpTo').value)}`);
      lastReport = r;
      $('rpBody').innerHTML = reportHtml(r, false);
    } catch (e) {
      $('rpBody').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function reportHtml(r, forPrint) {
    const wrap = (t) => (forPrint ? t : `<div class="table-wrap">${t}</div>`);
    const tbl = (head, rows) => rows.length ? wrap(`<table class="table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`) : '<p class="muted">No data in this period.</p>';
    const hours = Array.from({ length: 24 }, (_, h) => ({ date: '', label: h, n: (r.by_hour.find((x) => x.hour === h) || { n: 0 }).n }));
    const busy = r.by_hour.slice().sort((a, b) => b.n - a.n).slice(0, 3);
    return `
      <div class="stat-grid">
        <div class="stat-card good"><div class="num">${money(r.revenue)}</div><div class="lbl">Sales (${r.completed} completed orders)</div></div>
        <div class="stat-card"><div class="num">${money(r.average_order)}</div><div class="lbl">Average order</div></div>
        <div class="stat-card"><div class="num">${r.placed}</div><div class="lbl">Orders placed<small>${r.cancelled} cancelled · ${r.failed} failed</small></div></div>
        <div class="stat-card bad"><div class="num">${money(r.refunded)}</div><div class="lbl">Refunded (${r.refunds_count})</div></div>
        <div class="stat-card"><div class="num">${r.feedback_count ? r.feedback_avg + ' / 5' : '-'}</div><div class="lbl">Average rating (${r.feedback_count})</div></div>
      </div>
      <p class="muted small">Period: <b>${esc(fmtDate(r.from))}</b> to <b>${esc(fmtDate(r.to))}</b>. "Sales" means served or delivered orders (by completion date).</p>
      <h3>Daily sales</h3>
      ${barChart(r.daily, 'revenue', (v) => (v >= 1000 ? Math.round(v / 100) / 10 + 'k' : String(Math.round(v))))}
      <div class="two-col" style="margin-top:18px">
        <div><h3>Money breakdown</h3>${tbl(['Item', 'Amount'], [
          `<tr><td>Food sales (before discount)</td><td>${money(r.subtotal)}</td></tr>`,
          `<tr><td>Discounts given</td><td>− ${money(r.discount)}</td></tr>`,
          `<tr><td>Tax</td><td>${money(r.tax)}</td></tr>`,
          `<tr><td>Delivery fees</td><td>${money(r.delivery_fees)}</td></tr>`,
          `<tr><td><b>Total sales</b></td><td><b>${money(r.revenue)}</b></td></tr>`])}</div>
        <div><h3>By order type</h3>${tbl(['Type', 'Orders', 'Sales'], r.by_type.map((t) => `<tr><td>${TYPE[t.type]}</td><td>${t.n}</td><td>${money(t.revenue)}</td></tr>`))}
          <h3 style="margin-top:16px">By payment method</h3>${tbl(['Method', 'Orders', 'Sales'], r.by_method.map((m) => `<tr><td>${esc(METHOD[m.method])}</td><td>${m.n}</td><td>${money(m.revenue)}</td></tr>`))}</div>
      </div>
      <div class="two-col" style="margin-top:18px">
        <div><h3>🏆 Best-selling dishes</h3>${tbl(['Dish', 'Sold', 'Sales'], r.top_items.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${money(i.revenue)}</td></tr>`))}</div>
        <div><h3>By category</h3>${tbl(['Category', 'Sold', 'Sales'], r.by_category.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.qty}</td><td>${money(c.revenue)}</td></tr>`))}</div>
      </div>
      <h3 style="margin-top:18px">Busy hours ${busy.length ? '<span class="muted small">(busiest: ' + busy.map((b) => Dash.fmtTime(pad2(b.hour) + ':00') + ' (' + b.n + ')').join(', ') + ')</span>' : ''}</h3>
      ${forPrint ? '' : barChart(hours.map((h) => ({ date: '2000-01-01', label: h.label, n: h.n })).map((h) => ({ ...h, date: '2000-01-01' })), 'n', (v) => String(v)).replace(/<div class="bar-lbl">[^<]*<\/div>/g, '<div class="bar-lbl"></div>')}`;
  }

  function printReport() {
    if (!lastReport) return;
    Dash.print(`<div class="report-sheet"><h2>Sales report</h2><p>${esc(lastReport.from)} to ${esc(lastReport.to)}</p>${reportHtml(lastReport, true).replace(/<div class="bars">[\s\S]*?<\/div><\/div><\/div>/g, '')}</div>`);
  }

  function csvCell(v) {
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;       // stops spreadsheet formula tricks
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function downloadReport() {
    if (!lastReport) return;
    const r = lastReport;
    const rows = [['Sales report', r.from, r.to], [], ['Date', 'Completed orders', 'Sales (Rs.)']]
      .concat(r.daily.map((d) => [d.date, d.orders, d.revenue]))
      .concat([[], ['Dish', 'Sold', 'Sales (Rs.)']], r.top_items.map((i) => [i.name, i.qty, i.revenue]));
    const csv = '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `sales-report-${r.from}-to-${r.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ============================================================
  // SETTINGS
  // ============================================================
  const GATEWAYS = [['gwJazzcash', 'gateway_jazzcash'], ['gwEasypaisa', 'gateway_easypaisa'], ['gwSadapay', 'gateway_sadapay'], ['gwBank', 'gateway_bank'], ['gwCod', 'gateway_cod']];

  function paintGatewayTexts() {
    GATEWAYS.forEach(([id]) => {
      const el = $(id);
      $(el.dataset.gw).innerHTML = el.checked ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-danger">Switched off</span>';
    });
  }
  document.addEventListener('change', (e) => { if (e.target.dataset && e.target.dataset.gw) paintGatewayTexts(); });

  async function loadSettings() {
    try {
      const { settings: s } = await api('/api/admin/settings');
      $('stName').value = s.restaurant_name || ''; $('stPhone').value = s.restaurant_phone || ''; $('stAddress').value = s.restaurant_address || '';
      $('stPolicy').value = s.policy_text || ''; $('stOpen').value = s.open_time || ''; $('stClose').value = s.close_time || '';
      $('stEnforce').checked = s.enforce_opening_hours === '1'; $('stDemo').checked = s.demo_payment_mode === '1';
      $('stWeekend').value = s.weekend_discount_percent || 0; $('stTax').value = s.tax_percent || 0; $('stFee').value = s.delivery_fee || 0;
      GATEWAYS.forEach(([id, key]) => { $(id).checked = s[key] === '1'; });
      paintGatewayTexts();
    } catch (e) {
      const box = $('stAlert');
      box.className = 'form-alert error';
      box.textContent = e.message;
    }
  }

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('stAlert');
    box.className = 'form-alert hidden';
    const body = {
      restaurant_name: $('stName').value, restaurant_phone: $('stPhone').value, restaurant_address: $('stAddress').value,
      policy_text: $('stPolicy').value, open_time: $('stOpen').value, close_time: $('stClose').value,
      enforce_opening_hours: $('stEnforce').checked, demo_payment_mode: $('stDemo').checked,
      weekend_discount_percent: $('stWeekend').value, tax_percent: $('stTax').value, delivery_fee: $('stFee').value
    };
    GATEWAYS.forEach(([id, key]) => { body[key] = $(id).checked; });
    try {
      const r = await api('/api/admin/settings', { method: 'PUT', body });
      box.className = 'form-alert success';
      box.textContent = r.message;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      box.className = 'form-alert error';
      box.textContent = err.message;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  // ============================================================
  // ONE CLICK HANDLER FOR ALL BUTTONS
  // ============================================================
  function reloadCurrent() {
    const fn = loaders[Dash.current().key];
    if (fn) fn();
  }

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = Number(b.dataset.id);

    try {
      if (act === 'order') openOrder(id);
      else if (act === 'assign') openAssignModal(id);
      else if (act === 'cancel-order') openCancelModal(id, b.dataset.number);

      else if (act === 'cat-edit') openCategoryModal(categories.find((c) => c.id === id));
      else if (act === 'cat-delete') {
        if (!confirm(`Delete the category "${b.dataset.name}"?`)) return;
        toast((await api('/api/admin/categories/' + id, { method: 'DELETE' })).message, 'success');
        loadMenu();
      }
      else if (act === 'item-edit') openItemModal(items.find((i) => i.id === id));
      else if (act === 'recipe') openRecipe(id);
      else if (act === 'item-avail') {
        toast((await api(`/api/admin/items/${id}/availability`, { method: 'POST', body: { available: b.dataset.on === '1' } })).message, 'success');
        loadMenu();
      }
      else if (act === 'item-feat') {
        toast((await api(`/api/admin/items/${id}/featured`, { method: 'POST', body: { featured: b.dataset.on === '1' } })).message, 'success');
        loadMenu();
      }
      else if (act === 'item-delete') {
        if (!confirm(`Delete the dish "${b.dataset.name}"? Tip: "Switch off" hides it without deleting.`)) return;
        toast((await api('/api/admin/items/' + id, { method: 'DELETE' })).message, 'success');
        loadMenu();
      }
      else if (act === 'rl-add') {
        if (!recipe.ingredients.length) return;
        recipe.lines.push({ ingredient_id: recipe.ingredients[0].id, quantity: '' });
        renderRecipeLines();
      }
      else if (act === 'rl-remove') { recipe.lines.splice(Number(b.dataset.idx), 1); renderRecipeLines(); }

      else if (act === 'table-edit') openTableModal(tables.find((t) => t.id === id));
      else if (act === 'table-delete') {
        if (!confirm(`Delete table ${b.dataset.name}?`)) return;
        toast((await api('/api/admin/tables/' + id, { method: 'DELETE' })).message, 'success');
        loadTables();
      }

      else if (act === 'res') {
        const st = b.dataset.status;
        if (st === 'cancelled' && !confirm('Cancel this reservation? The customer will be notified.')) return;
        toast((await api(`/api/admin/reservations/${id}/status`, { method: 'POST', body: { status: st } })).message, 'success');
        loadReservations();
      }

      else if (act === 'complaint') openComplaintModal(complaints.find((c) => c.id === id));

      else if (act === 'block') openBlockModal(id, b.dataset.name, b.dataset.reason || '');
      else if (act === 'unblock') {
        if (!confirm(`Unblock ${b.dataset.name}?`)) return;
        toast((await api(`/api/admin/customers/${id}/unblock`, { method: 'POST' })).message, 'success');
        loadCustomers();
      }

      else if (act === 'staff-edit') openStaffModal(staff.find((s) => s.id === id));
      else if (act === 'staff-pass') openPassModal(id, b.dataset.name);
      else if (act === 'staff-active') {
        const on = b.dataset.on === '1';
        if (!confirm(`${on ? 'Activate' : 'Deactivate'} the account of ${b.dataset.name}?`)) return;
        toast((await api(`/api/admin/staff/${id}/active`, { method: 'POST', body: { active: on } })).message, 'success');
        loadStaff();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });
})();