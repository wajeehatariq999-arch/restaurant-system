// utils/walkinService.js
// A waiter types an order for a customer who is sitting in the restaurant (no website account).
const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const { HttpError, round2 } = require('./helpers');
const { getSettings, getStatus } = require('./settings');
const { clean, isPhone, normalizePhone } = require('./validate');
const { notify, deductStock } = require('./orderService');

async function createWalkInOrder(waiter, body) {
  const settings = await getSettings();
  const status = getStatus(settings);   // used only for the weekend discount (staff can order any time)

  // ----- items -----
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) throw new HttpError(400, 'Please add at least one item.');
  if (rawItems.length > 30) throw new HttpError(400, 'Too many different items in one order.');
  const merged = new Map();
  for (const it of rawItems) {
    const id = Number(it && it.id);
    const qty = Number(it && it.qty);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new HttpError(400, 'One of the items is not valid.');
    }
    merged.set(id, Math.min(20, (merged.get(id) || 0) + qty));
  }

  const [foods] = await pool.query(
    `SELECT f.id, f.name, f.price, f.prep_minutes, f.is_available, f.stock_blocked
     FROM food_items f JOIN categories c ON c.id = f.category_id
     WHERE c.is_active = 1 AND f.id IN (?)`,
    [[...merged.keys()]]
  );
  const byId = {};
  foods.forEach((f) => { byId[f.id] = f; });

  const lines = [];
  for (const [id, qty] of merged) {
    const f = byId[id];
    if (!f) throw new HttpError(400, 'An item is no longer on the menu.');
    if (!f.is_available || f.stock_blocked) throw new HttpError(409, `"${f.name}" is not available right now.`);
    lines.push({ id, qty, name: f.name, price: f.price, prep: f.prep_minutes });
  }

  // ----- order details -----
  const orderType = clean(body.order_type, 20);
  if (!['dine_in', 'takeaway'].includes(orderType)) throw new HttpError(400, 'Choose dine-in or takeaway.');
  let tableId = null;
  if (orderType === 'dine_in') {
    tableId = Number(body.table_id);
    if (!Number.isInteger(tableId) || tableId < 1) throw new HttpError(400, 'Please select a table.');
  }
  const name = clean(body.name, 100) || 'Walk-in customer';
  const phoneRaw = normalizePhone(clean(body.phone, 20));
  if (phoneRaw && !isPhone(phoneRaw)) throw new HttpError(400, 'Phone number must look like 03001234567 (or leave it empty).');
  const phone = phoneRaw || '-';
  const notes = clean(body.notes, 255) || null;

  // ----- money -----
  const subtotal = round2(lines.reduce((s, l) => s + l.price * l.qty, 0));
  const discountPercent = status.discountPercent;
  const discountAmount = round2((subtotal * discountPercent) / 100);
  const taxAmount = round2(((subtotal - discountAmount) * (Number(settings.tax_percent) || 0)) / 100);
  const total = round2(subtotal - discountAmount + taxAmount);
  const estimated = Math.max(...lines.map((l) => l.prep));

  return withTransaction(async (conn) => {
    if (tableId) {
      const [t] = await conn.query('SELECT id FROM dining_tables WHERE id = ? FOR UPDATE', [tableId]);
      if (!t.length) throw new HttpError(400, 'That table does not exist.');
    }
    const [ins] = await conn.query(
      `INSERT INTO orders (order_number, customer_id, created_by, order_type, table_id, status, subtotal,
         discount_percent, discount_amount, tax_amount, delivery_fee, total, customer_name, customer_phone,
         notes, estimated_minutes, waiter_id)
       VALUES (?, NULL, ?, ?, ?, 'placed', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      ['TMP-' + crypto.randomBytes(6).toString('hex'), waiter.id, orderType, tableId, subtotal,
       discountPercent, discountAmount, taxAmount, total, name, phone, notes, estimated, waiter.id]
    );
    const orderId = ins.insertId;
    const orderNumber = 'ORD-' + String(orderId).padStart(5, '0');
    await conn.query('UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber, orderId]);

    await conn.query(
      'INSERT INTO order_items (order_id, food_item_id, item_name, quantity, unit_price, subtotal) VALUES ?',
      [lines.map((l) => [orderId, l.id, l.name, l.qty, l.price, round2(l.price * l.qty)])]
    );
    await deductStock(conn, lines, orderId, orderNumber);

    await conn.query("INSERT INTO payments (order_id, method, amount, status, is_demo) VALUES (?, 'cash', ?, 'pending', 0)", [orderId, total]);
    await conn.query('INSERT INTO invoices (order_id, invoice_number) VALUES (?, ?)', [orderId, 'INV-' + String(orderId).padStart(5, '0')]);
    if (tableId) await conn.query("UPDATE dining_tables SET status = 'occupied' WHERE id = ? AND status = 'free'", [tableId]);

    const count = lines.reduce((s, l) => s + l.qty, 0);
    await notify(conn, { role: 'chef', orderId, message: `New ${orderType === 'dine_in' ? 'dine-in' : 'takeaway'} order ${orderNumber} (${count} items) from the waiter.` });
    await notify(conn, { role: 'billing', orderId, message: `${orderNumber}: Rs. ${total} will be paid in cash at the restaurant.` });

    return { id: orderId, order_number: orderNumber, total };
  });
}

module.exports = { createWalkInOrder };