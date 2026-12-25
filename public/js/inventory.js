// public/js/inventory.js  (inventory manager dashboard)
(async function () {
  'use strict';
  const { esc, money, api, toast, fmtDateTime, fmtDate } = Dash;
  const $ = (id) => document.getElementById(id);

  const MOVE = { purchase: 'Purchase', usage: 'Usage', wastage: 'Wastage', order: 'Used in order', adjustment: 'Adjustment' };
  const STATUS = { ok: ['OK', 'success'], low: ['Low', 'warning'], out: ['Out', 'danger'] };

  // ----- state (declared BEFORE Dash.init on purpose) -----
  let ingredients = [];
  let suppliers = [];
  let units = ['kg', 'g', 'L', 'ml', 'pcs', 'dozen', 'pack'];
  let pendingRestock = null;      // ingredient to preselect on the purchases page
  let pendingUse = null;          // ingredient to preselect on the usage page
  let lastReport = null;

  const loaders = {
    overview: loadOverview, stock: loadStock, purchases: loadPurchases,
    usage: loadUsage, suppliers: loadSuppliers, reports: loadReports
  };

  const user = await Dash.init({
    role: 'inventory',
    title: 'Inventory Manager',
    nav: [
      { key: 'overview', label: 'Overview', icon: '🏠' },
      { key: 'stock', label: 'Stock', icon: '📦' },
      { key: 'purchases', label: 'Purchases', icon: '🛒' },
      { key: 'usage', label: 'Usage and Wastage', icon: '🗑️' },
      { key: 'suppliers', label: 'Suppliers', icon: '🚚' },
      { key: 'reports', label: 'Reports', icon: '📊' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: loaders
  });
  if (!user) return;

  setInterval(() => {
    if (document.hidden) return;
    const k = Dash.current().key;
    if (k === 'overview') loadOverview();
  }, 15000);

  // ---------- helpers ----------
  const qty = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
  const empty = (icon, text) => `<div class="empty-state" style="padding:20px"><div class="big">${icon}</div><p>${text}</p></div>`;
  const showErr = (el, msg) => { el.className = 'form-alert error'; el.textContent = msg; };
  const hideErr = (el) => { el.className = 'form-alert error hidden'; el.textContent = ''; };
  const statusBadge = (s) => `<span class="badge badge-${STATUS[s][1]}">${STATUS[s][0]}</span>`;

  function levelBar(i) {
    const base = i.reorder_level > 0 ? i.reorder_level * 3 : Math.max(i.quantity, 1);
    const pct = Math.max(0, Math.min(100, (i.quantity / base) * 100));
    return `<div class="level"><span class="${i.stock_status}" style="width:${pct}%"></span></div>`;
  }

  function expiryHtml(i) {
    if (!i.expiry_date) return '<span class="muted">-</span>';
    const d = Number(i.days_to_expiry);
    if (d < 0) return `<span class="badge badge-danger">Expired</span><div class="small muted">${fmtDate(i.expiry_date)}</div>`;
    if (d <= 7) return `<span class="badge badge-warning">${d === 0 ? 'Today' : 'in ' + d + ' day(s)'}</span><div class="small muted">${fmtDate(i.expiry_date)}</div>`;
    return `<span class="small">${fmtDate(i.expiry_date)}</span>`;
  }

  async function refreshIngredients() {
    const d = await api('/api/inventory/ingredients');
    ingredients = d.ingredients;
    units = d.units;
  }
  async function refreshSuppliers() {
    suppliers = (await api('/api/inventory/suppliers')).suppliers;
  }
  const supplierOptions = (selected) =>
    '<option value="">- None -</option>' + suppliers.map((s) => `<option value="${s.id}" ${Number(selected) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  const ingredientOptions = (selected) =>
    ingredients.map((i) => `<option value="${i.id}" ${Number(selected) === i.id ? 'selected' : ''}>${esc(i.name)} (${qty(i.quantity)} ${esc(i.unit)})</option>`).join('');

  // ============================================================
  // OVERVIEW
  // ============================================================
  async function loadOverview() {
    try {
      const s = await api('/api/inventory/summary');
      $('invStats').innerHTML = `
        <div class="stat-card"><div class="num">${s.total}</div><div class="lbl">Ingredients</div></div>
        <div class="stat-card ${s.low ? 'warn' : ''}"><div class="num">${s.low}</div><div class="lbl">Low stock</div></div>
        <div class="stat-card ${s.out ? 'bad' : ''}"><div class="num">${s.out}</div><div class="lbl">Out of stock</div></div>
        <div class="stat-card ${s.expired || s.expiring ? 'warn' : ''}"><div class="num">${s.expiring + s.expired}</div><div class="lbl">Expiring or expired</div></div>
        <div class="stat-card"><div class="num">${money(s.month_spend)}</div><div class="lbl">Purchases this month<small>${s.month_waste_count} wastage record(s)</small></div></div>`;

      $('alertList').innerHTML = s.alerts.length ? s.alerts.map((a) => `
        <div class="order-card">
          <div><strong>${esc(a.name)}</strong> ${statusBadge(a.stock_status)}
            <div class="small muted">${qty(a.quantity)} ${esc(a.unit)} left · reorder level ${qty(a.reorder_level)} ${esc(a.unit)}${a.supplier_name ? ' · supplier: ' + esc(a.supplier_name) : ''}</div></div>
          <button class="btn btn-primary btn-sm" data-act="restock" data-id="${a.id}">Restock</button>
        </div>`).join('') : empty('✅', 'All ingredients are above their reorder level.');

      $('blockedList').innerHTML = s.blocked_dishes.length
        ? s.blocked_dishes.map((d) => `<div class="order-card"><div><strong>${esc(d.name)}</strong><div class="small muted">Missing: ${esc(d.missing || 'ingredients')}</div></div></div>`).join('')
        : '<p class="muted">No dishes are blocked.</p>';

      $('expiringList').innerHTML = s.expiring_list.length
        ? s.expiring_list.map((x) => `<div class="order-card"><div><strong>${esc(x.name)}</strong> <span class="muted small">${qty(x.quantity)} ${esc(x.unit)}</span></div>
            <span class="badge ${x.days < 0 ? 'badge-danger' : 'badge-warning'}">${x.days < 0 ? 'Expired' : x.days === 0 ? 'Today' : 'in ' + x.days + ' day(s)'}</span></div>`).join('')
        : '<p class="muted">Nothing is about to expire.</p>';
    } catch (e) {
      $('invStats').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }

  // ============================================================
  // STOCK LIST
  // ============================================================
  async function loadStock() {
    try {
      await Promise.all([refreshIngredients(), refreshSuppliers()]);
      renderStock();
    } catch (e) {
      $('stockBody').innerHTML = `<tr><td colspan="8">${esc(e.message)}</td></tr>`;
    }
  }

  function renderStock() {
    const q = $('stSearch').value.trim().toLowerCase();
    const f = $('stFilter').value;
    const list = ingredients.filter((i) => {
      if (q && !i.name.toLowerCase().includes(q)) return false;
      if (f === 'expiring') return i.days_to_expiry !== null && Number(i.days_to_expiry) <= 7;
      if (f) return i.stock_status === f;
      return true;
    });
    $('stockBody').innerHTML = list.length ? list.map((i) => `
      <tr>
        <td><b>${esc(i.name)}</b><div class="small muted">${i.dishes_count} dish(es)</div></td>
        <td>${qty(i.quantity)} ${esc(i.unit)}</td>
        <td>${levelBar(i)}</td>
        <td>${qty(i.reorder_level)} ${esc(i.unit)}</td>
        <td>${statusBadge(i.stock_status)}</td>
        <td>${esc(i.supplier_name || '-')}</td>
        <td>${expiryHtml(i)}</td>
        <td><div class="tbl-actions">
          <button class="btn btn-primary btn-sm" data-act="restock" data-id="${i.id}">Restock</button>
          <button class="btn btn-outline btn-sm" data-act="use" data-id="${i.id}">Use / Waste</button>
          <button class="btn btn-outline btn-sm" data-act="edit" data-id="${i.id}">Edit</button>
          <button class="btn btn-outline btn-sm" data-act="details" data-id="${i.id}">Details</button>
        </div></td>
      </tr>`).join('') : '<tr><td colspan="8">No ingredients match.</td></tr>';
  }
  $('stSearch').addEventListener('input', renderStock);
  $('stFilter').addEventListener('change', renderStock);

  $('printStockBtn').addEventListener('click', () => {
    Dash.print(`<div class="report-sheet"><h2>Stock list</h2><p>${new Date().toLocaleString('en-GB')}</p>
      <table><tr><th>Ingredient</th><th>In stock</th><th>Reorder at</th><th>Status</th><th>Supplier</th><th>Expiry</th></tr>
      ${ingredients.map((i) => `<tr><td>${esc(i.name)}</td><td>${qty(i.quantity)} ${esc(i.unit)}</td><td>${qty(i.reorder_level)} ${esc(i.unit)}</td>
        <td>${STATUS[i.stock_status][0]}</td><td>${esc(i.supplier_name || '-')}</td><td>${i.expiry_date ? fmtDate(i.expiry_date) : '-'}</td></tr>`).join('')}
      </table></div>`);
  });

  // ---------- add / edit ingredient ----------
  async function openIngredientModal(ing) {
    if (!suppliers.length) { try { await refreshSuppliers(); } catch (e) { /* ignore */ } }
    const edit = !!ing;
    Dash.modal(`
      <h3>${edit ? 'Edit ingredient' : 'Add ingredient'}</h3>
      <div class="form-alert error hidden" id="igAlert"></div>
      <div class="form-row">
        <div class="form-group"><label for="igName">Name</label><input class="input" id="igName" maxlength="100" value="${esc(edit ? ing.name : '')}"></div>
        <div class="form-group"><label for="igUnit">Unit</label>
          <select class="input" id="igUnit">${units.map((u) => `<option ${edit && ing.unit === u ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></div>
      </div>
      ${edit ? '' : '<div class="form-group"><label for="igQty">Opening quantity</label><input class="input" type="number" id="igQty" min="0" step="any" value="0"></div>'}
      <div class="form-group"><label for="igReorder">Reorder level (alert when stock falls to this)</label>
        <input class="input" type="number" id="igReorder" min="0" step="any" value="${edit ? ing.reorder_level : 0}"></div>
      <div class="form-group"><label for="igSup">Supplier</label><select class="input" id="igSup">${supplierOptions(edit ? ing.supplier_id : '')}</select></div>
      <div class="form-group"><label for="igExpiry">Expiry date (optional)</label><input class="input" type="date" id="igExpiry" value="${edit && ing.expiry_date ? esc(ing.expiry_date) : ''}"></div>
      <button class="btn btn-primary btn-block" id="igSave" type="button">${edit ? 'Save changes' : 'Add ingredient'}</button>`);

    $('igSave').addEventListener('click', async () => {
      const box = $('igAlert');
      hideErr(box);
      const body = {
        name: $('igName').value, unit: $('igUnit').value, reorder_level: $('igReorder').value,
        supplier_id: $('igSup').value || null, expiry_date: $('igExpiry').value
      };
      if (!edit) body.quantity = $('igQty').value;
      try {
        const r = await api(edit ? '/api/inventory/ingredients/' + ing.id : '/api/inventory/ingredients', { method: edit ? 'PUT' : 'POST', body });
        Dash.closeModal();
        toast(r.message, 'success');
        loadStock();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ---------- details window ----------
  async function openDetails(id) {
    Dash.modal('<div class="loading">Loading…</div>');
    try {
      const d = await api('/api/inventory/ingredients/' + id);
      const i = d.ingredient;
      Dash.modal(`
        <h3>${esc(i.name)} ${statusBadge(i.stock_status)}</h3>
        <div class="kv">
          <b>In stock</b><span>${qty(i.quantity)} ${esc(i.unit)}</span>
          <b>Reorder level</b><span>${qty(i.reorder_level)} ${esc(i.unit)}</span>
          <b>Supplier</b><span>${esc(i.supplier_name || '-')}</span>
          <b>Expiry</b><span>${i.expiry_date ? fmtDate(i.expiry_date) : '-'}</span>
        </div>
        <h4 style="margin:16px 0 6px">Used in these dishes</h4>
        ${d.dishes.length ? `<div class="small">${d.dishes.map((x) =>
          `<div>• ${esc(x.name)} <span class="muted">(${qty(x.quantity_needed)} ${esc(i.unit)} per portion)</span>
           ${x.stock_blocked ? '<span class="badge badge-danger">hidden: no stock</span>' : x.is_available ? '' : '<span class="badge badge-warning">switched off</span>'}</div>`).join('')}</div>`
          : '<p class="muted small">No dish uses this ingredient.</p>'}
        <h4 style="margin:16px 0 6px">Recent movements</h4>
        <div class="table-wrap" style="max-height:220px;overflow-y:auto"><table class="table">
          <thead><tr><th>Time</th><th>Type</th><th>Change</th><th>Note</th></tr></thead><tbody>
          ${d.movements.length ? d.movements.map((m) => `<tr><td>${fmtDateTime(m.created_at)}</td><td>${MOVE[m.movement_type]}</td>
            <td class="${m.quantity_change < 0 ? 'neg' : 'pos'}">${m.quantity_change > 0 ? '+' : ''}${qty(m.quantity_change)}</td><td>${esc(m.note || '')}</td></tr>`).join('')
            : '<tr><td colspan="4">No movements yet.</td></tr>'}
        </tbody></table></div>
        <div class="row-gap" style="margin-top:16px">
          <button class="btn btn-outline btn-sm" data-act="count" data-id="${i.id}" data-qty="${i.quantity}" data-name="${esc(i.name)}" data-unit="${esc(i.unit)}">Correct stock count</button>
          <button class="btn btn-danger btn-sm" data-act="outofstock" data-id="${i.id}" data-name="${esc(i.name)}" data-dishes="${esc(d.dishes.map((x) => x.name).join(', '))}">Report out of stock</button>
          <button class="btn btn-outline btn-sm" data-act="delete" data-id="${i.id}" data-name="${esc(i.name)}">Delete</button>
        </div>`);
    } catch (e) {
      Dash.modal(`<div class="form-alert error">${esc(e.message)}</div>`);
    }
  }

  function openCountModal(id, name, current, unit) {
    Dash.modal(`
      <h3>Correct stock count: ${esc(name)}</h3>
      <p class="muted small">After counting the shelf, type the real quantity. The system keeps a record of the correction.</p>
      <div class="form-alert error hidden" id="ctAlert"></div>
      <div class="form-group"><label for="ctQty">Real quantity (${esc(unit)}) · system shows ${qty(current)}</label><input class="input" type="number" id="ctQty" min="0" step="any" value="${current}"></div>
      <div class="form-group"><label for="ctNote">Reason</label><input class="input" id="ctNote" maxlength="150" value="Stock count correction"></div>
      <button class="btn btn-primary btn-block" id="ctSave" type="button">Save</button>`);
    $('ctSave').addEventListener('click', async () => {
      const box = $('ctAlert');
      hideErr(box);
      try {
        const r = await api(`/api/inventory/ingredients/${id}/adjust`, { method: 'POST', body: { new_quantity: $('ctQty').value, note: $('ctNote').value } });
        Dash.closeModal();
        toast(r.message, 'success');
        loaders[Dash.current().key]();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // PURCHASES
  // ============================================================
  async function loadPurchases() {
    try {
      await Promise.all([refreshIngredients(), refreshSuppliers()]);
      const keep = pendingRestock || $('pIng').value;
      pendingRestock = null;
      $('pIng').innerHTML = ingredientOptions(keep);
      syncPurchaseForm(true);

      const { purchases } = await api('/api/inventory/purchases');
      $('purchaseBody').innerHTML = purchases.length ? purchases.map((p) => `
        <tr><td>${fmtDateTime(p.purchased_at)}</td><td><b>${esc(p.ingredient_name)}</b></td><td>${qty(p.quantity)} ${esc(p.unit)}</td>
        <td>${p.unit_cost > 0 ? money(p.total_cost) : '-'}</td><td>${esc(p.supplier_name || '-')}</td></tr>`).join('')
        : '<tr><td colspan="5">No purchases recorded yet.</td></tr>';
    } catch (e) {
      $('purchaseBody').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`;
    }
  }

  // shows the unit and picks the ingredient's usual supplier
  function syncPurchaseForm(setSupplier) {
    const ing = ingredients.find((i) => i.id === Number($('pIng').value));
    $('pUnit').textContent = ing ? '(' + ing.unit + ')' : '';
    if (setSupplier) $('pSup').innerHTML = supplierOptions(ing ? ing.supplier_id : '');
  }
  $('pIng').addEventListener('change', () => syncPurchaseForm(true));

  $('purchaseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('pAlert');
    hideErr(box);
    try {
      const r = await api('/api/inventory/purchases', {
        method: 'POST',
        body: {
          ingredient_id: Number($('pIng').value), quantity: $('pQty').value, unit_cost: $('pCost').value,
          supplier_id: $('pSup').value || null, expiry_date: $('pExpiry').value
        }
      });
      toast(r.message, 'success');
      $('pQty').value = ''; $('pExpiry').value = '';
      loadPurchases();
    } catch (err) { showErr(box, err.message); }
  });

  // ============================================================
  // USAGE AND WASTAGE
  // ============================================================
  async function loadUsage() {
    try {
      await refreshIngredients();
      const keep = pendingUse || $('uIng').value;
      pendingUse = null;
      $('uIng').innerHTML = ingredientOptions(keep);
      syncUsageForm();
      loadMovements();
    } catch (e) {
      $('moveBody').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`;
    }
  }

  function syncUsageForm() {
    const ing = ingredients.find((i) => i.id === Number($('uIng').value));
    $('uUnit').textContent = ing ? '(' + ing.unit + ')' : '';
    $('uHint').textContent = ing ? 'In stock: ' + qty(ing.quantity) + ' ' + ing.unit : '';
  }
  $('uIng').addEventListener('change', syncUsageForm);

  $('usageForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('uAlert');
    hideErr(box);
    try {
      const r = await api('/api/inventory/usage', {
        method: 'POST',
        body: {
          ingredient_id: Number($('uIng').value), type: document.querySelector('input[name="uType"]:checked').value,
          quantity: $('uQty').value, note: $('uNote').value
        }
      });
      toast(r.message, 'success');
      $('uQty').value = ''; $('uNote').value = '';
      loadUsage();
    } catch (err) { showErr(box, err.message); }
  });

  async function loadMovements() {
    try {
      const { movements } = await api('/api/inventory/movements?type=' + encodeURIComponent($('mvType').value));
      $('moveBody').innerHTML = movements.length ? movements.map((m) => `
        <tr><td>${fmtDateTime(m.created_at)}</td><td><b>${esc(m.ingredient_name)}</b></td>
        <td class="${m.quantity_change < 0 ? 'neg' : 'pos'}">${m.quantity_change > 0 ? '+' : ''}${qty(m.quantity_change)} ${esc(m.unit)}</td>
        <td>${MOVE[m.movement_type]}</td><td>${esc(m.note || '')}${m.order_number ? ' <span class="muted small">(' + esc(m.order_number) + ')</span>' : ''}</td></tr>`).join('')
        : '<tr><td colspan="5">No movements yet.</td></tr>';
    } catch (e) {
      $('moveBody').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`;
    }
  }
  $('mvType').addEventListener('change', loadMovements);

  // ============================================================
  // SUPPLIERS
  // ============================================================
  async function loadSuppliers() {
    try {
      await refreshSuppliers();
      $('supBody').innerHTML = suppliers.length ? suppliers.map((s) => `
        <tr><td><b>${esc(s.name)}</b></td><td>${esc(s.contact_person || '-')}</td><td>${esc(s.phone || '-')}</td><td>${esc(s.email || '-')}</td>
        <td>${esc(s.address || '-')}</td><td>${s.ingredient_count}</td>
        <td><div class="tbl-actions">
          <button class="btn btn-outline btn-sm" data-act="supedit" data-id="${s.id}">Edit</button>
          <button class="btn btn-outline btn-sm" data-act="supdelete" data-id="${s.id}" data-name="${esc(s.name)}">Delete</button>
        </div></td></tr>`).join('') : '<tr><td colspan="7">No suppliers yet.</td></tr>';
    } catch (e) {
      $('supBody').innerHTML = `<tr><td colspan="7">${esc(e.message)}</td></tr>`;
    }
  }

  function openSupplierModal(s) {
    const edit = !!s;
    Dash.modal(`
      <h3>${edit ? 'Edit supplier' : 'Add supplier'}</h3>
      <div class="form-alert error hidden" id="spAlert"></div>
      <div class="form-group"><label for="spName">Supplier name</label><input class="input" id="spName" maxlength="100" value="${esc(edit ? s.name : '')}"></div>
      <div class="form-row">
        <div class="form-group"><label for="spContact">Contact person</label><input class="input" id="spContact" maxlength="100" value="${esc(edit ? s.contact_person || '' : '')}"></div>
        <div class="form-group"><label for="spPhone">Phone</label><input class="input" id="spPhone" maxlength="20" value="${esc(edit ? s.phone || '' : '')}"></div>
      </div>
      <div class="form-group"><label for="spEmail">Email</label><input class="input" id="spEmail" maxlength="120" value="${esc(edit ? s.email || '' : '')}"></div>
      <div class="form-group"><label for="spAddress">Address</label><input class="input" id="spAddress" maxlength="255" value="${esc(edit ? s.address || '' : '')}"></div>
      <button class="btn btn-primary btn-block" id="spSave" type="button">${edit ? 'Save changes' : 'Add supplier'}</button>`);
    $('spSave').addEventListener('click', async () => {
      const box = $('spAlert');
      hideErr(box);
      try {
        const r = await api(edit ? '/api/inventory/suppliers/' + s.id : '/api/inventory/suppliers', {
          method: edit ? 'PUT' : 'POST',
          body: { name: $('spName').value, contact_person: $('spContact').value, phone: $('spPhone').value, email: $('spEmail').value, address: $('spAddress').value }
        });
        Dash.closeModal();
        toast(r.message, 'success');
        loadSuppliers();
      } catch (err) { showErr(box, err.message); }
    });
  }

  // ============================================================
  // REPORTS
  // ============================================================
  async function loadReports() {
    try {
      const r = await api('/api/inventory/reports?days=' + encodeURIComponent($('rpDays').value));
      lastReport = r;
      $('reportBody').innerHTML = reportHtml(r, false);
    } catch (e) {
      $('reportBody').innerHTML = `<div class="form-alert error">${esc(e.message)}</div>`;
    }
  }
  $('rpDays').addEventListener('change', loadReports);

  function reportHtml(r, forPrint) {
    const table = (head, rows) => rows.length
      ? `<div class="${forPrint ? '' : 'table-wrap'}"><table class="table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
      : '<p class="muted">Nothing recorded in this period.</p>';
    return `
      <h3>Wastage (last ${r.days} days)</h3>
      ${table(['Ingredient', 'Wasted', 'Times'], r.wastage.map((w) => `<tr><td>${esc(w.name)}</td><td>${qty(w.total)} ${esc(w.unit)}</td><td>${w.times}</td></tr>`))}
      <h3 style="margin-top:18px">Consumption (orders and kitchen use)</h3>
      ${table(['Ingredient', 'Used'], r.consumption.map((c) => `<tr><td>${esc(c.name)}</td><td>${qty(c.total)} ${esc(c.unit)}</td></tr>`))}
      <h3 style="margin-top:18px">Purchases by supplier</h3>
      ${table(['Supplier', 'Entries', 'Spent'], r.purchases.map((p) => `<tr><td>${esc(p.supplier)}</td><td>${p.entries}</td><td>${money(p.total_cost)}</td></tr>`))}`;
  }
  $('rpPrintBtn').addEventListener('click', () => {
    if (!lastReport) return;
    Dash.print(`<div class="report-sheet"><h2>Inventory report</h2><p>${new Date().toLocaleString('en-GB')}</p>${reportHtml(lastReport, true)}</div>`);
  });

  // ============================================================
  // BUTTONS
  // ============================================================
  $('addIngBtn').addEventListener('click', () => openIngredientModal(null));
  $('addSupBtn').addEventListener('click', () => openSupplierModal(null));

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = Number(b.dataset.id);

    try {
      if (act === 'restock') { pendingRestock = id; window.location.hash = '#purchases'; if (Dash.current().key === 'purchases') loadPurchases(); }
      else if (act === 'use') { pendingUse = id; window.location.hash = '#usage'; }
      else if (act === 'edit') openIngredientModal(ingredients.find((i) => i.id === id));
      else if (act === 'details') openDetails(id);
      else if (act === 'count') openCountModal(id, b.dataset.name, Number(b.dataset.qty), b.dataset.unit);
      else if (act === 'outofstock') {
        const dishes = b.dataset.dishes;
        if (!confirm(`Mark ${b.dataset.name} as OUT OF STOCK?\n\n` + (dishes ? `These dishes will be hidden from the menu until you restock:\n${dishes}` : 'No dish uses it.'))) return;
        const r = await api(`/api/inventory/ingredients/${id}/out-of-stock`, { method: 'POST' });
        Dash.closeModal();
        toast(r.message, 'success');
        loaders[Dash.current().key]();
      }
      else if (act === 'delete') {
        if (!confirm(`Delete ${b.dataset.name} and its stock history? This cannot be undone.`)) return;
        const r = await api('/api/inventory/ingredients/' + id, { method: 'DELETE' });
        Dash.closeModal();
        toast(r.message, 'success');
        loadStock();
      }
      else if (act === 'supedit') openSupplierModal(suppliers.find((s) => s.id === id));
      else if (act === 'supdelete') {
        if (!confirm(`Delete supplier ${b.dataset.name}?`)) return;
        const r = await api('/api/inventory/suppliers/' + id, { method: 'DELETE' });
        toast(r.message, 'success');
        loadSuppliers();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });
})();