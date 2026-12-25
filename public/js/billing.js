// public/js/billing.js  (billing staff dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, fmtDateTime } = Dash;
  const $ = (id) => document.getElementById(id);

  const METHOD = { jazzcash: 'JazzCash', easypaisa: 'Easypaisa', sadapay: 'SadaPay', bank: 'Bank account', cod: 'Cash on delivery', cash: 'Cash at restaurant' };
  const TYPE = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Home delivery' };
  const PAY_COLOR = { paid: 'success', pending: 'warning', failed: 'danger', refunded: 'info' };

  // ----- state (declared BEFORE Dash.init on purpose) -----
  let info = {};
  try { info = await api('/api/menu/info'); } catch (e) { /* ignore */ }
  let reportReady = false;
  let lastReport = null;
  let currentBill = null;
  let billsReady = false;

  const loaders = {
    overview: loadOverview, payments: loadPending, ridercash: loadRiderCash,
    refunds: loadRefunds, bills: loadBills, report: loadReport
  };

  const user = await Dash.init({
    role: 'billing',
    title: 'Billing Staff',
    nav: [
      { key: 'overview', label: 'Overview', icon: '🏠' },
      { key: 'payments', label: 'Pending Payments', icon: '💳' },
      { key: 'ridercash', label: 'Rider Cash', icon: '💵' },
      { key: 'refunds', label: 'Refunds', icon: '↩️' },
      { key: 'bills', label: 'Bills and History', icon: '🧾' },
      { key: 'report', label: 'Daily Report', icon: '📊' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: loaders
  });
  if (!user) return;

  // refresh the "live" pages (not the filter / report pages) every 10 seconds
  setInterval(() => {
    if (document.hidden) return;
    const k = Dash.current().key;
    if (['overview', 'payments', 'ridercash', 'refunds'].includes(k)) loaders[k]();
  }, 10000);

  function reloadCurrent() {
    const fn = loaders[Dash.current().key];
    if (fn) fn();
  }

  const empty = (icon, text) => `<div class="empty-state" style="padding:22px"><div class="big">${icon}</div><p>${text}</p></div>`;
  const pBadge = (s) => `<span class="badge badge-${PAY_COLOR[s] || ''}">${esc(s)}</span>`;
  const place = (p) => (TYPE[p.order_type] || '') + (p.table_number ? ' · Table ' + esc(p.table_number) : '');
  const failBox = (el, msg) => { el.className = 'form-alert error'; el.textContent = msg; };

  // ============================================================
  // OVERVIEW
  // ============================================================
  async function loadOverview() {
    try {
      const s = await api('/api/billing/summary');
      const o = s.outstanding;
      const card = (href, cls, num, label, small) =>
        `<a class="stat-card ${cls}" href="${href}"><div class="num">${num}</div><div class="lbl">${label}</div>${small ? `<small>${small}</small>` : ''}</a>`;
      $('billStats').innerHTML =
        card('#report', 'good', money(s.collected_today), 'Collected today', `${s.payments_today} payment(s) · refunds ${money(s.refunds_today)}`) +
        card('#payments', o.cash_waiting ? 'warn' : '', o.cash_waiting, 'Cash payments to collect') +
        card('#payments', o.online_to_verify ? 'warn' : '', o.online_to_verify, 'Online payments to verify', o.failed_online ? o.failed_online + ' rejected, order still active' : '') +
        card('#ridercash', o.rider_cash_count ? 'warn' : '', money(o.rider_cash_total), 'Rider cash to receive', `${o.rider_cash_count} order(s)` + (o.cod_in_transit ? ` · ${o.cod_in_transit} COD still on the road` : '')) +
        card('#refunds', o.refunds_needed ? 'bad' : '', o.refunds_needed, 'Refunds to process', o.to_close ? o.to_close + ' unpaid to close' : '');

      $('methodTable').innerHTML = s.by_method.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Method</th><th>Payments</th><th class="num-right">Amount</th></tr></thead><tbody>` +
          s.by_method.map((m) => `<tr><td>${esc(METHOD[m.method])}</td><td>${m.n}</td><td class="num-right">${money(m.total)}</td></tr>`).join('') +
          '</tbody></table></div>'
        : empty('💳', 'No payments collected yet today.');
    } catch (e) {
      $('billStats').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // PENDING PAYMENTS
  // ============================================================
  function payCard(p, extra, buttons) {
    return `
      <div class="order-card">
        <div>
          <strong>${esc(p.order_number)}</strong> <span class="badge badge-info">${place(p)}</span>
          <div class="small muted">${esc(p.customer_name)} · ${fmtDateTime(p.placed_at)}</div>
          <div class="small">${esc(p.items_text || '')}</div>${extra}
        </div>
        <div class="order-right"><strong>${money(p.amount)}</strong><div class="row-gap">${buttons}</div></div>
      </div>`;
  }
  const billBtn = (p) => `<button class="btn btn-outline btn-sm" data-act="bill" data-id="${p.order_id}">Bill</button>`;
  const cashBtn = (p, label) =>
    `<button class="btn btn-success btn-sm" data-act="cash" data-id="${p.order_id}" data-number="${esc(p.order_number)}" data-amount="${p.amount}">${label}</button>`;

  async function loadPending() {
    try {
      const d = await api('/api/billing/pending');
      $('cashList').innerHTML = d.cash.length
        ? d.cash.map((p) => payCard(p, '', cashBtn(p, 'Record cash payment') + billBtn(p))).join('')
        : empty('✅', 'No cash payments are waiting.');

      $('onlineList').innerHTML = d.online.length
        ? d.online.map((p) => payCard(p,
            `<div class="small">${esc(METHOD[p.method])} · account ${esc(p.payer_account || '-')} · ref ${esc(p.transaction_ref || '-')} ${p.is_demo ? '<span class="badge badge-warning">demo</span>' : ''}</div>`,
            `<button class="btn btn-success btn-sm" data-act="verify" data-id="${p.order_id}" data-number="${esc(p.order_number)}" data-amount="${p.amount}" data-method="${esc(METHOD[p.method])}">✔ Verify</button>
             <button class="btn btn-danger btn-sm" data-act="reject" data-id="${p.order_id}" data-number="${esc(p.order_number)}">✖ Reject</button>` + billBtn(p))).join('')
        : empty('✅', 'All online payments are verified.');

      $('failedPanel').classList.toggle('hidden', !d.failed_online.length);
      $('failedList').innerHTML = d.failed_online.map((p) => payCard(p,
        `<div class="small">${esc(METHOD[p.method])} payment was rejected</div>`, cashBtn(p, 'Customer paid cash instead') + billBtn(p))).join('');
    } catch (e) {
      $('cashList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function openCashModal(orderId, number, total) {
    Dash.modal(`
      <h3>Record cash payment: ${esc(number)}</h3>
      <div class="form-alert error hidden" id="csAlert"></div>
      <div class="sum-row total"><span>Bill total</span><span>${money(total)}</span></div>
      <div class="form-group"><label for="csRecv">Cash received (Rs.)</label>
        <input class="input" type="number" id="csRecv" min="0" step="0.01" value="${total}"></div>
      <div class="sum-row"><span>Change to return</span><strong id="csChange">${money(0)}</strong></div>
      <button class="btn btn-success btn-block" id="csSend" type="button" style="margin-top:14px">Record payment</button>`);
    $('csRecv').addEventListener('input', () => {
      const change = Number($('csRecv').value) - total;
      $('csChange').textContent = change > 0 ? money(change) : money(0);
    });
    $('csSend').addEventListener('click', async () => {
      const box = $('csAlert');
      box.className = 'form-alert hidden';
      $('csSend').disabled = true;
      try {
        const r = await api(`/api/billing/payments/${orderId}/cash`, { method: 'POST', body: { received: Number($('csRecv').value) } });
        toast(r.message, 'success');
        reloadCurrent();
        openBill(orderId);                       // show the receipt so it can be printed
      } catch (err) { failBox(box, err.message); $('csSend').disabled = false; }
    });
  }

  function openRejectModal(orderId, number) {
    Dash.modal(`
      <h3>Reject online payment: ${esc(number)}</h3>
      <p class="muted small">Use this only if the money did <b>not</b> arrive. The admin and the customer will be informed.</p>
      <div class="form-alert error hidden" id="rjAlert"></div>
      <div class="form-group"><label for="rjReason">Reason</label>
        <select class="input" id="rjReason"><option>Money not received in the account</option><option>Amount is less than the bill</option><option>Payment reference is invalid</option><option>Other problem</option></select></div>
      <button class="btn btn-danger btn-block" id="rjSend" type="button">Reject payment</button>`);
    $('rjSend').addEventListener('click', async () => {
      const box = $('rjAlert');
      box.className = 'form-alert hidden';
      try {
        const r = await api(`/api/billing/payments/${orderId}/reject`, { method: 'POST', body: { reason: $('rjReason').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        reloadCurrent();
      } catch (err) { failBox(box, err.message); }
    });
  }

  // ============================================================
  // RIDER CASH
  // ============================================================
  async function loadRiderCash() {
    try {
      const d = await api('/api/billing/rider-cash');
      const groups = {};
      d.pending.forEach((r) => {
        const k = r.rider_id || 0;
        if (!groups[k]) groups[k] = { id: k, name: r.rider_name || 'Unknown rider', list: [] };
        groups[k].list.push(r);
      });
      const list = Object.values(groups);
      $('riderCashList').innerHTML = list.length ? list.map((g) => {
        const total = g.list.reduce((s, r) => s + r.cash_collected, 0);
        return `
          <div class="group-head">
            <strong>🛵 ${esc(g.name)} · ${g.list.length} order(s) · ${money(total)}</strong>
            ${g.id ? `<button class="btn btn-success btn-sm" data-act="receiveall" data-id="${g.id}" data-name="${esc(g.name)}" data-total="${total}">Receive all (${money(total)})</button>` : ''}
          </div>` +
          g.list.map((r) => `
            <div class="order-card">
              <div><strong>${esc(r.order_number)}</strong> <span class="muted small">${esc(r.customer_name)} · delivered ${fmtDateTime(r.delivered_at)}</span>
                <div class="small">Bill ${money(r.total)} · rider reports ${money(r.cash_collected)}</div></div>
              <button class="btn btn-outline btn-sm" data-act="receive" data-id="${r.order_id}" data-number="${esc(r.order_number)}" data-amount="${r.cash_collected}" data-total="${r.total}">Receive…</button>
            </div>`).join('');
      }).join('') : empty('✅', 'No rider cash is waiting. All cash on delivery money has been received.');

      $('riderCashDone').innerHTML = d.received_today.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Order</th><th>Rider</th><th class="num-right">Cash</th></tr></thead><tbody>` +
          d.received_today.map((r) => `<tr><td>${fmtDateTime(r.handed_over_at)}</td><td>${esc(r.order_number)}</td><td>${esc(r.rider_name || '-')}</td><td class="num-right">${money(r.cash_collected)}</td></tr>`).join('') +
          '</tbody></table></div>'
        : '<p class="muted">Nothing received yet today.</p>';
    } catch (e) {
      $('riderCashList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function openReceiveModal(orderId, number, declared, total) {
    Dash.modal(`
      <h3>Receive cash: ${esc(number)}</h3>
      <p>Bill: <b>${money(total)}</b> · Rider says: <b>${money(declared)}</b></p>
      <div class="form-alert error hidden" id="rcAlert"></div>
      <div class="form-group"><label for="rcAmount">Cash you actually received (Rs.)</label>
        <input class="input" type="number" id="rcAmount" min="0" step="0.01" value="${declared}"></div>
      <p class="field-hint">If the amount is different, the admin will be told about the mismatch.</p>
      <button class="btn btn-success btn-block" id="rcSend" type="button">Confirm cash received</button>`);
    $('rcSend').addEventListener('click', async () => {
      const box = $('rcAlert');
      box.className = 'form-alert hidden';
      try {
        const r = await api(`/api/billing/rider-cash/${orderId}/receive`, { method: 'POST', body: { amount: Number($('rcAmount').value) } });
        Dash.closeModal();
        toast(r.message, 'success');
        reloadCurrent();
      } catch (err) { failBox(box, err.message); }
    });
  }

  // ============================================================
  // REFUNDS
  // ============================================================
  async function loadRefunds() {
    try {
      const d = await api('/api/billing/refunds');
      $('refundList').innerHTML = d.refund.length ? d.refund.map((p) => payCard(p,
        `<div class="small">Paid by ${esc(METHOD[p.method])} · order ${esc(p.order_status)}</div>`,
        `<button class="btn btn-danger btn-sm" data-act="refund" data-id="${p.order_id}" data-number="${esc(p.order_number)}" data-amount="${p.amount}" data-inactive="1">Refund ${money(p.amount)}</button>` + billBtn(p))).join('')
        : empty('✅', 'No refunds are waiting.');

      $('closeList').innerHTML = d.close.length ? d.close.map((p) => payCard(p,
        `<div class="small">Order ${esc(p.order_status)} · nothing was paid</div>`,
        `<button class="btn btn-outline btn-sm" data-act="close" data-id="${p.order_id}" data-number="${esc(p.order_number)}">Close payment</button>`)).join('')
        : '<p class="muted">Nothing to close.</p>';

      $('refundHistory').innerHTML = d.history.length ? d.history.map((r) => `
        <tr><td>${fmtDateTime(r.created_at)}</td><td><b>${esc(r.order_number)}</b></td><td>${esc(r.customer_name)}</td>
        <td>${esc(METHOD[r.method])}</td><td>${money(r.amount)}</td><td>${esc(r.reason)}</td><td>${esc(r.processed_by_name || '-')}</td></tr>`).join('')
        : '<tr><td colspan="7">No refunds yet.</td></tr>';
    } catch (e) {
      $('refundList').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function openRefundModal(orderId, number, amount, inactive) {
    Dash.modal(`
      <h3>Refund ${esc(number)}</h3>
      <p>Amount to refund: <b>${money(amount)}</b> (the full payment)</p>
      <div class="form-alert error hidden" id="rfAlert"></div>
      <div class="form-group"><label for="rfReason">Reason</label>
        <select class="input" id="rfReason"><option>Order cancelled by customer</option><option>Delivery failed</option>
          <option>Wrong order delivered</option><option>Food quality complaint</option><option>Other reason</option></select></div>
      <div class="form-group"><label for="rfNote">More details (optional)</label><input class="input" id="rfNote" maxlength="80"></div>
      ${inactive ? '' : `<div class="form-group"><label for="rfAuth">Authorised by (admin name or complaint number)</label><input class="input" id="rfAuth" maxlength="80">
        <div class="field-hint">Required because this order was already delivered or served.</div></div>`}
      <button class="btn btn-danger btn-block" id="rfSend" type="button">Process refund</button>`);
    $('rfSend').addEventListener('click', async () => {
      const box = $('rfAlert');
      box.className = 'form-alert hidden';
      const note = $('rfNote').value.trim();
      try {
        const r = await api('/api/billing/refunds', {
          method: 'POST',
          body: { order_id: orderId, reason: $('rfReason').value + (note ? ' - ' + note : ''), authorized_by: inactive ? '' : $('rfAuth').value }
        });
        Dash.closeModal();
        toast(r.message, 'success');
        reloadCurrent();
      } catch (err) { failBox(box, err.message); }
    });
  }

  // ============================================================
  // BILLS AND HISTORY
  // ============================================================
  function setupBillFilters() {
    if (billsReady) return;
    billsReady = true;
    $('bSearch').addEventListener('click', loadBills);
    $('bQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadBills(); });
    ['bMethod', 'bStatus', 'bFrom', 'bTo'].forEach((id) => $(id).addEventListener('change', loadBills));
  }

  async function loadBills() {
    setupBillFilters();
    const q = new URLSearchParams();
    [['q', 'bQ'], ['from', 'bFrom'], ['to', 'bTo'], ['method', 'bMethod'], ['status', 'bStatus']].forEach(([k, id]) => {
      const v = $(id).value.trim();
      if (v) q.set(k, v);
    });
    try {
      const { payments } = await api('/api/billing/payments?' + q.toString());
      $('billsCount').textContent = payments.length + ' record(s)' + (payments.length === 200 ? ' (showing the latest 200)' : '');
      $('billsBody').innerHTML = payments.length ? payments.map((p) => `
        <tr>
          <td>${fmtDateTime(p.placed_at)}</td>
          <td><b>${esc(p.order_number)}</b><div class="small muted">${TYPE[p.order_type]}</div></td>
          <td>${esc(p.invoice_number || '-')}</td>
          <td>${esc(p.customer_name)}</td>
          <td>${esc(METHOD[p.method])}${p.is_demo && p.method !== 'cash' && p.method !== 'cod' ? ' <span class="badge badge-warning">demo</span>' : ''}</td>
          <td>${money(p.amount)}</td>
          <td>${pBadge(p.payment_status)}${['jazzcash', 'easypaisa', 'sadapay', 'bank'].includes(p.method) && p.payment_status === 'paid' && !p.verified_at ? '<div class="small muted">not verified</div>' : ''}</td>
          <td><button class="btn btn-outline btn-sm" data-act="bill" data-id="${p.order_id}">Bill</button></td>
        </tr>`).join('') : '<tr><td colspan="8">No records match your search.</td></tr>';
    } catch (e) {
      $('billsBody').innerHTML = `<tr><td colspan="8">${esc(e.message)}</td></tr>`;
    }
  }

  // ---------- bill window + printing ----------
  async function openBill(orderId) {
    Dash.modal('<div class="loading">Loading…</div>');
    try {
      const d = await api('/api/billing/bills/' + orderId);
      currentBill = d;
      const o = d.order;
      const p = d.payment;
      Dash.modal(`
        <h3>Bill ${esc(d.invoice ? d.invoice.invoice_number : '')} · ${esc(o.order_number)}</h3>
        <div class="kv">
          <b>Customer</b><span>${esc(o.customer_name)} ${o.customer_phone && o.customer_phone !== '-' ? '· ' + esc(o.customer_phone) : ''}</span>
          <b>Type</b><span>${TYPE[o.order_type]}${o.table_number ? ' · Table ' + esc(o.table_number) : ''}</span>
          <b>Order status</b><span>${Dash.statusBadge(o.status)}</span>
          <b>Placed</b><span>${fmtDateTime(o.placed_at)}</span>
          ${p ? `<b>Payment</b><span>${esc(METHOD[p.method])} ${pBadge(p.status)}${p.is_demo && p.method !== 'cash' && p.method !== 'cod' ? ' <span class="badge badge-warning">demo</span>' : ''}</span>
                 ${p.transaction_ref ? `<b>Reference</b><span>${esc(p.transaction_ref)}</span>` : ''}
                 ${p.verified_by_name ? `<b>Checked by</b><span>${esc(p.verified_by_name)} · ${fmtDateTime(p.verified_at)}</span>` : ''}` : ''}
          ${d.invoice ? `<b>Printed</b><span>${d.invoice.print_count} time(s)</span>` : ''}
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
        ${d.refund ? `<div class="form-alert info" style="margin-top:12px"><b>Refunded ${money(d.refund.amount)}</b> on ${fmtDateTime(d.refund.created_at)}: ${esc(d.refund.reason)}</div>` : ''}
        <div class="row-gap" style="margin-top:16px">
          <button class="btn btn-primary" data-act="print">🖨️ Print receipt</button>
          ${d.can_refund ? '<button class="btn btn-danger" data-act="refundbill">Refund…</button>' : ''}
        </div>`);
    } catch (e) {
      Dash.modal(`<div class="form-alert error">${esc(e.message)}</div>`);
    }
  }

  async function printBill() {
    if (!currentBill) return;
    const { order: o, items, payment: p, invoice } = currentBill;
    try { await api(`/api/billing/bills/${o.id}/printed`, { method: 'POST' }); } catch (e) { /* printing still works */ }
    Dash.print(`
      <div class="bill">
        <h2>${esc(info.restaurant_name || 'Restaurant')}</h2>
        <p class="center">${esc(info.address || '')}<br>${esc(info.phone || '')}</p><hr>
        <p>Invoice: ${esc(invoice ? invoice.invoice_number : '-')}<br>Order: ${esc(o.order_number)}<br>Date: ${fmtDateTime(o.placed_at)}<br>
        Customer: ${esc(o.customer_name)}<br>Type: ${TYPE[o.order_type]}${o.table_number ? ' (Table ' + esc(o.table_number) + ')' : ''}</p><hr>
        <table class="bill-lines">
          ${items.map((i) => `<tr><td>${i.quantity} x ${esc(i.item_name)}</td><td>${money(i.subtotal)}</td></tr>`).join('')}
          <tr><td>Subtotal</td><td>${money(o.subtotal)}</td></tr>
          ${o.discount_amount > 0 ? `<tr><td>Discount (${o.discount_percent}%)</td><td>-${money(o.discount_amount)}</td></tr>` : ''}
          <tr><td>Tax</td><td>${money(o.tax_amount)}</td></tr>
          ${o.delivery_fee > 0 ? `<tr><td>Delivery fee</td><td>${money(o.delivery_fee)}</td></tr>` : ''}
          <tr class="total"><td>TOTAL</td><td>${money(o.total)}</td></tr>
        </table><hr>
        <p class="center">Payment: ${p ? esc(METHOD[p.method]) + ' (' + esc(p.status) + ')' : '-'}<br>Thank you for dining with us!</p>
      </div>`);
  }

  // ============================================================
  // DAILY REPORT
  // ============================================================
  const todayLocal = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  async function loadReport() {
    if (!reportReady) {
      reportReady = true;
      $('rpDate').value = todayLocal();
      $('rpDate').max = todayLocal();
      $('rpDate').addEventListener('change', loadReport);
      $('rpPrint').addEventListener('click', printReport);
    }
    try {
      const r = await api('/api/billing/report?date=' + encodeURIComponent($('rpDate').value || todayLocal()));
      lastReport = r;
      const o = r.outstanding;
      const todos = [
        [o.cash_waiting, o.cash_waiting + ' cash payment(s) not recorded yet'],
        [o.online_to_verify, o.online_to_verify + ' online payment(s) not verified'],
        [o.rider_cash_count, o.rider_cash_count + ' rider cash payment(s) (' + money(o.rider_cash_total) + ') not received'],
        [o.refunds_needed, o.refunds_needed + ' refund(s) not processed'],
        [o.to_close, o.to_close + ' unpaid payment(s) of cancelled orders not closed']
      ].filter((t) => t[0] > 0);

      $('rpBody').innerHTML = `
        <div class="stat-grid">
          <div class="stat-card good"><div class="num">${money(r.collected)}</div><div class="lbl">Collected (${r.payments} payments)</div></div>
          <div class="stat-card bad"><div class="num">${money(r.refunded)}</div><div class="lbl">Refunded (${r.refunds_count})</div></div>
          <div class="stat-card"><div class="num">${money(r.net)}</div><div class="lbl">Net sales</div></div>
          <div class="stat-card"><div class="num">${r.orders_placed}</div><div class="lbl">Orders placed (${r.orders_cancelled} cancelled, ${r.orders_failed} failed)</div></div>
        </div>
        <div class="two-col">
          <div>
            <h3>By payment method</h3>
            ${r.by_method.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Method</th><th>Payments</th><th class="num-right">Amount</th></tr></thead><tbody>` +
              r.by_method.map((m) => `<tr><td>${esc(METHOD[m.method])}</td><td>${m.n}</td><td class="num-right">${money(m.total)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No payments on this day.</p>'}
          </div>
          <div>
            <h3>Where the money comes from</h3>
            <div class="table-wrap"><table class="table"><tbody>
              <tr><td>Food sales (before discount)</td><td class="num-right">${money(r.subtotal)}</td></tr>
              <tr><td>Discounts given</td><td class="num-right">− ${money(r.discount)}</td></tr>
              <tr><td>Tax collected</td><td class="num-right">${money(r.tax)}</td></tr>
              <tr><td>Delivery fees</td><td class="num-right">${money(r.delivery_fee)}</td></tr>
              <tr><td><b>Total collected</b></td><td class="num-right"><b>${money(r.collected)}</b></td></tr>
              <tr><td>Rider cash received (${r.rider_cash_orders} orders)</td><td class="num-right">${money(r.rider_cash_received)}</td></tr>
            </tbody></table></div>
          </div>
        </div>
        <h3 style="margin-top:20px">Closing checklist (right now)</h3>
        ${todos.length ? todos.map((t) => `<div class="check-todo">⚠️ ${esc(t[1])}</div>`).join('') : '<div class="check-ok">✅ Everything is settled. The books can be closed.</div>'}
        <h3 style="margin-top:20px">Transactions</h3>
        <div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Order</th><th>Customer</th><th>Method</th><th>Status</th><th class="num-right">Amount</th></tr></thead><tbody>` +
        (r.transactions.length ? r.transactions.map((t) => `
          <tr><td>${fmtDateTime(t.paid_at)}</td><td><b>${esc(t.order_number)}</b></td><td>${esc(t.customer_name)}</td>
          <td>${esc(METHOD[t.method])}</td><td>${pBadge(t.status)}</td><td class="num-right">${money(t.amount)}</td></tr>`).join('')
          : '<tr><td colspan="6">No transactions on this day. (Try a date in the last 7 days to see the demo history.)</td></tr>') +
        '</tbody></table></div>';
    } catch (e) {
      $('rpBody').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  function printReport() {
    if (!lastReport) return;
    const r = lastReport;
    Dash.print(`
      <div class="report-sheet">
        <h2>${esc(info.restaurant_name || 'Restaurant')}: Daily Sales Report</h2>
        <p>Date: <b>${esc(r.date)}</b></p>
        <table>
          <tr><th>Total collected</th><td>${money(r.collected)}</td><th>Refunded</th><td>${money(r.refunded)}</td></tr>
          <tr><th>Net sales</th><td>${money(r.net)}</td><th>Orders placed</th><td>${r.orders_placed}</td></tr>
          <tr><th>Food sales</th><td>${money(r.subtotal)}</td><th>Discounts</th><td>${money(r.discount)}</td></tr>
          <tr><th>Tax</th><td>${money(r.tax)}</td><th>Delivery fees</th><td>${money(r.delivery_fee)}</td></tr>
        </table>
        <h3>By payment method</h3>
        <table><tr><th>Method</th><th>Payments</th><th>Amount</th></tr>
          ${r.by_method.map((m) => `<tr><td>${esc(METHOD[m.method])}</td><td>${m.n}</td><td>${money(m.total)}</td></tr>`).join('') || '<tr><td colspan="3">None</td></tr>'}</table>
        <h3>Transactions</h3>
        <table><tr><th>Time</th><th>Order</th><th>Customer</th><th>Method</th><th>Amount</th></tr>
          ${r.transactions.map((t) => `<tr><td>${fmtDateTime(t.paid_at)}</td><td>${esc(t.order_number)}</td><td>${esc(t.customer_name)}</td><td>${esc(METHOD[t.method])}</td><td>${money(t.amount)}</td></tr>`).join('') || '<tr><td colspan="5">None</td></tr>'}</table>
        <p>Prepared by: ${esc(Dash.user.name)}</p>
      </div>`);
  }

  // ============================================================
  // ONE CLICK HANDLER FOR ALL BUTTONS
  // ============================================================
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = Number(b.dataset.id);

    try {
      if (act === 'cash') openCashModal(id, b.dataset.number, Number(b.dataset.amount));
      else if (act === 'verify') {
        if (!confirm(`Have you checked that ${money(Number(b.dataset.amount))} arrived by ${b.dataset.method} for ${b.dataset.number}?`)) return;
        b.disabled = true;
        const r = await api(`/api/billing/payments/${id}/verify`, { method: 'POST' });
        toast(r.message, 'success');
        reloadCurrent();
      }
      else if (act === 'reject') openRejectModal(id, b.dataset.number);
      else if (act === 'bill') openBill(id);
      else if (act === 'print') printBill();
      else if (act === 'refund') openRefundModal(id, b.dataset.number, Number(b.dataset.amount), b.dataset.inactive === '1');
      else if (act === 'refundbill' && currentBill) {
        openRefundModal(currentBill.order.id, currentBill.order.order_number, currentBill.payment.amount, ['cancelled', 'failed'].includes(currentBill.order.status));
      }
      else if (act === 'close') {
        if (!confirm('Close this unpaid payment? Nothing was collected for ' + b.dataset.number + '.')) return;
        const r = await api(`/api/billing/payments/${id}/close`, { method: 'POST' });
        toast(r.message, 'success');
        reloadCurrent();
      }
      else if (act === 'receive') openReceiveModal(id, b.dataset.number, Number(b.dataset.amount), Number(b.dataset.total));
      else if (act === 'receiveall') {
        if (!confirm(`Confirm that you received ${money(Number(b.dataset.total))} in cash from ${b.dataset.name}?`)) return;
        b.disabled = true;
        const r = await api(`/api/billing/rider-cash/rider/${id}/receive-all`, { method: 'POST' });
        toast(r.message, 'success');
        reloadCurrent();
      }
    } catch (err) {
      toast(err.message, 'error');
      reloadCurrent();
    }
  });
})();