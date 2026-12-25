// public/js/chef.js  (chef dashboard)
(async function () {
  'use strict';
  const { esc, api, toast, fmtDateTime, parseDate, statusBadge } = Dash;
  const $ = (id) => document.getElementById(id);

  const COLUMNS = [
    { status: 'placed', title: '🆕 New orders', action: 'accept', label: '✔ Accept order' },
    { status: 'accepted', title: '📋 Accepted', action: 'start', label: '🔥 Start cooking' },
    { status: 'preparing', title: '👨‍🍳 Preparing', action: 'ready', label: '✅ Mark order ready' },
    { status: 'ready', title: '🍽️ Ready', action: null, label: '' }
  ];
  const TYPE_LABEL = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Home delivery' };

  let seenNew = null;          // ids of "new" orders we already know (to announce new ones)

  const user = await Dash.init({
    role: 'chef',
    title: 'Chef / Kitchen',
    nav: [
      { key: 'kitchen', label: 'Kitchen Board', icon: '👨‍🍳' },
      { key: 'history', label: 'My Cooked Orders', icon: '✅' },
      { key: 'account', label: 'My Account', icon: '🔑' }
    ],
    onShow: { kitchen: loadBoard, history: loadHistory }
  });
  if (!user) return;

  setInterval(() => { if (!document.hidden && Dash.current().key === 'kitchen') loadBoard(); }, 8000);

  function typeText(o) {
    if (o.order_type === 'dine_in') return '🍽️ Dine-in · Table ' + esc(o.table_number || '?');
    if (o.order_type === 'takeaway') return '🥡 Takeaway';
    return '🛵 Home delivery';
  }

  function card(o, col) {
    const waited = Math.max(0, Math.round((Date.now() - parseDate(o.placed_at)) / 60000));
    const late = col.status !== 'ready' && waited > o.estimated_minutes;
    const footer = col.action
      ? `<button class="btn btn-primary btn-sm btn-block" data-act="${col.action}" data-id="${o.id}">${col.label}</button>`
      : `<div class="small muted">${o.order_type === 'delivery' ? 'Waiting for the rider to collect' : 'Waiter has been notified'}</div>`;
    return `
      <div class="kcard ${late ? 'late' : ''}">
        <div class="kcard-head"><strong>${esc(o.order_number)}</strong><span class="timer ${late ? 'late' : ''}">⏱ ${waited} min${late ? ' (late)' : ''}</span></div>
        <div class="small muted">${typeText(o)}</div>
        <ul class="klines">
          ${o.items.map((i) => `<li><b>${i.quantity} ×</b> ${esc(i.name)}${i.instructions ? `<em>${esc(i.instructions)}</em>` : ''}</li>`).join('')}
        </ul>
        ${o.notes ? `<div class="knote">📝 ${esc(o.notes)}</div>` : ''}
        ${footer}
      </div>`;
  }

  async function loadBoard() {
    try {
      const d = await api('/api/chef/orders');

      // announce brand-new orders
      const newIds = d.orders.filter((o) => o.status === 'placed').map((o) => o.id);
      if (seenNew !== null) {
        const fresh = newIds.filter((id) => !seenNew.includes(id));
        if (fresh.length) toast('🔔 ' + fresh.length + ' new order' + (fresh.length > 1 ? 's' : '') + ' received!', 'success');
      }
      seenNew = newIds;

      const by = (s) => d.orders.filter((o) => o.status === s);
      $('chefStats').innerHTML = `
        <div class="stat-card"><div class="num">${by('placed').length}</div><div class="lbl">New orders</div></div>
        <div class="stat-card"><div class="num">${by('accepted').length + by('preparing').length}</div><div class="lbl">In progress</div></div>
        <div class="stat-card"><div class="num">${by('ready').length}</div><div class="lbl">Ready (waiting pickup)</div></div>
        <div class="stat-card"><div class="num">${d.cooked_today}</div><div class="lbl">Cooked by me today</div></div>`;

      $('board').innerHTML = COLUMNS.map((col) => {
        const list = by(col.status);
        return `<div class="board-col"><h3>${col.title}<span class="count-pill">${list.length}</span></h3>` +
          (list.length ? list.map((o) => card(o, col)).join('') : '<div class="col-empty">Nothing here</div>') + '</div>';
      }).join('');
    } catch (e) {
      $('board').innerHTML = `<div class="form-alert error" style="grid-column:1/-1">${esc(e.message)}</div>`;
    }
  }

  // buttons on the cards
  $('board').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const r = await api(`/api/chef/orders/${btn.dataset.id}/${btn.dataset.act}`, { method: 'POST' });
      toast(r.message, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
    loadBoard();
  });

  async function loadHistory() {
    try {
      const { orders } = await api('/api/chef/history');
      $('historyBody').innerHTML = orders.length ? orders.map((o) => `
        <tr><td><b>${esc(o.order_number)}</b></td>
        <td>${TYPE_LABEL[o.order_type]}${o.table_number ? ' · ' + esc(o.table_number) : ''}</td>
        <td>${esc(o.items_text || '')}</td><td>${fmtDateTime(o.placed_at)}</td><td>${fmtDateTime(o.ready_at)}</td>
        <td>${statusBadge(o.status)}</td></tr>`).join('') : '<tr><td colspan="6">You have not cooked any orders yet.</td></tr>';
    } catch (e) {
      $('historyBody').innerHTML = `<tr><td colspan="6">${esc(e.message)}</td></tr>`;
    }
  }

  // ---------- report a problem ----------
  $('reportBtn').addEventListener('click', async () => {
    let foods = [], ingredients = [];
    try { ({ foods, ingredients } = await api('/api/chef/lookups')); }
    catch (e) { return toast(e.message, 'error'); }

    Dash.modal(`
      <h3>Report a problem</h3>
      <div class="form-alert error hidden" id="rpAlert"></div>
      <div class="form-group"><label for="rpType">What is the problem?</label>
        <select class="input" id="rpType">
          <option value="item">A dish cannot be cooked (hide it from the menu)</option>
          <option value="ingredient">An ingredient is running out (inform the inventory manager)</option>
        </select></div>
      <div class="form-group" id="rpFoodBox"><label for="rpFood">Dish</label>
        <select class="input" id="rpFood">${foods.map((f) => `<option value="${f.id}">${esc(f.name)}${f.is_available ? '' : ' (already hidden)'}</option>`).join('')}</select></div>
      <div class="form-group hidden" id="rpIngBox"><label for="rpIng">Ingredient</label>
        <select class="input" id="rpIng">${ingredients.map((i) => `<option value="${i.id}">${esc(i.name)} (${i.quantity} ${esc(i.unit)} in system)</option>`).join('')}</select></div>
      <div class="form-group"><label for="rpNote">Details (optional)</label><input class="input" id="rpNote" maxlength="200" placeholder="e.g. oven is broken, no more fresh cream"></div>
      <button class="btn btn-primary btn-block" id="rpSend" type="button">Send report</button>`);

    $('rpType').addEventListener('change', () => {
      const isItem = $('rpType').value === 'item';
      $('rpFoodBox').classList.toggle('hidden', !isItem);
      $('rpIngBox').classList.toggle('hidden', isItem);
    });

    $('rpSend').addEventListener('click', async () => {
      const box = $('rpAlert');
      box.className = 'form-alert hidden';
      const isItem = $('rpType').value === 'item';
      try {
        const r = await api(isItem ? '/api/chef/report-item' : '/api/chef/report-shortage', {
          method: 'POST',
          body: isItem
            ? { food_item_id: Number($('rpFood').value), reason: $('rpNote').value }
            : { ingredient_id: Number($('rpIng').value), note: $('rpNote').value }
        });
        Dash.closeModal();
        toast(r.message, 'success');
      } catch (err) {
        box.className = 'form-alert error';
        box.textContent = err.message;
      }
    });
  });
})();