// utils/orderService.js
// The "order engine". It places and cancels orders safely.
// Everything inside one order happens in ONE database transaction:
// if any step fails, nothing is saved (no half-made orders).
const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const { HttpError, round2 } = require('./helpers');
const { getSettings, getStatus } = require('./settings');
const { clean, isPhone, normalizePhone } = require('./validate');

const ONLINE_METHODS = ['jazzcash', 'easypaisa', 'sadapay', 'bank'];
const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'];
const TYPE_LABEL = { dine_in: 'dine-in', takeaway: 'takeaway', delivery: 'delivery' };

// round to 3 decimals (ingredient quantities like 0.15 kg)
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

// Saves a notification. Use role:'chef' for everyone with that role, or userId for one person.
async function notify(db, { role = null, userId = null, orderId = null, message }) {
  await db.query(
    'INSERT INTO notifications (target_role, user_id, order_id, message) VALUES (?, ?, ?, ?)',
    [role, userId, orderId, message]
  );
}

// Marks a menu item "stock_blocked" when any of its ingredients is not enough for ONE portion.
// Pass a list of ingredient ids to check only the affected dishes (or nothing to check all).
async function refreshStockBlocks(db, ingredientIds = null) {
  let where = '';
  const params = [];
  if (Array.isArray(ingredientIds)) {
    if (!ingredientIds.length) return;
    where = 'WHERE f.id IN (SELECT food_item_id FROM recipe_items WHERE ingredient_id IN (?))';
    params.push(ingredientIds);
  }
  await db.query(
    `UPDATE food_items f
     SET f.stock_blocked = EXISTS (
       SELECT 1 FROM recipe_items r JOIN ingredients i ON i.id = r.ingredient_id
       WHERE r.food_item_id = f.id AND i.quantity < r.quantity_needed)
     ${where}`,
    params
  );
}

// Subtracts the ingredients needed for the ordered dishes.
// Throws an error (and the whole order is cancelled) if something is not in stock.
async function deductStock(conn, lines, orderId, orderNumber) {
  const qtyOf = {};
  lines.forEach((l) => { qtyOf[l.id] = l.qty; });

  const [recipes] = await conn.query(
    `SELECT r.food_item_id, r.ingredient_id, r.quantity_needed,
            i.name, i.unit, i.quantity, i.reorder_level
     FROM recipe_items r JOIN ingredients i ON i.id = r.ingredient_id
     WHERE r.food_item_id IN (?)
     ORDER BY r.ingredient_id
     FOR UPDATE`,
    [lines.map((l) => l.id)]
  );

  const need = {};
  recipes.forEach((r) => {
    if (!need[r.ingredient_id]) {
      need[r.ingredient_id] = { id: r.ingredient_id, name: r.name, unit: r.unit, have: r.quantity, reorder: r.reorder_level, need: 0 };
    }
    need[r.ingredient_id].need = r3(need[r.ingredient_id].need + r.quantity_needed * qtyOf[r.food_item_id]);
  });
  const list = Object.values(need);

  for (const n of list) {
    if (n.need > n.have + 0.0005) {
      throw new HttpError(409, `Sorry, we do not have enough ${n.name} to prepare your order right now. Please reduce the quantity or choose another dish.`);
    }
  }

  for (const n of list) {
    await conn.query('UPDATE ingredients SET quantity = quantity - ? WHERE id = ?', [n.need, n.id]);
    await conn.query(
      "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, order_id) VALUES (?, 'order', ?, ?, ?)",
      [n.id, -n.need, 'Used for ' + orderNumber, orderId]
    );
    const after = r3(n.have - n.need);
    if (n.have > n.reorder && after <= n.reorder) {
      await notify(conn, { role: 'inventory', orderId, message: `Low stock: ${n.name} is down to ${after} ${n.unit} (reorder level ${n.reorder}).` });
    }
  }
  await refreshStockBlocks(conn, list.map((n) => n.id));
}

// Reads "31.52" style numbers safely. Returns null when empty or invalid.
function readCoordinate(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

// ---------------------------------------------------------------
// PLACE AN ORDER
// ---------------------------------------------------------------
async function createOrder(customer, body) {
  const settings = await getSettings();
  const status = getStatus(settings);
  if (!status.isOpen) {
    throw new HttpError(400, `The restaurant is closed right now. Orders are accepted between ${settings.open_time} and ${settings.close_time}.`);
  }

  // ----- 1. cart items -----
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) throw new HttpError(400, 'Your cart is empty.');
  if (rawItems.length > 30) throw new HttpError(400, 'Too many different items in one order.');

  const merged = new Map();
  for (const it of rawItems) {
    const id = Number(it && it.id);
    const qty = Number(it && it.qty);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new HttpError(400, 'One of the items in your cart is not valid.');
    }
    merged.set(id, Math.min(20, (merged.get(id) || 0) + qty));
  }

  const [foods] = await pool.query(
    `SELECT f.id, f.name, f.price, f.prep_minutes, f.is_available, f.stock_blocked
     FROM food_items f JOIN categories c ON c.id = f.category_id
     WHERE c.is_active = 1 AND f.id IN (?)`,
    [[...merged.keys()]]
  );
  const foodById = {};
  foods.forEach((f) => { foodById[f.id] = f; });

  const lines = [];
  for (const [id, qty] of merged) {
    const f = foodById[id];
    if (!f) throw new HttpError(400, 'An item in your cart is no longer on the menu. Please refresh your cart.');
    if (!f.is_available || f.stock_blocked) throw new HttpError(409, `Sorry, "${f.name}" is not available right now. Please remove it from your cart.`);
    lines.push({ id, qty, name: f.name, price: f.price, prep: f.prep_minutes });
  }

  // ----- 2. order details -----
  const orderType = clean(body.order_type, 20);
  if (!ORDER_TYPES.includes(orderType)) throw new HttpError(400, 'Please choose dine-in, takeaway or delivery.');

  const name = clean(body.name, 100);
  const phone = normalizePhone(clean(body.phone, 20));
  if (name.length < 2) throw new HttpError(400, 'Please enter your name.');
  if (!isPhone(phone)) throw new HttpError(400, 'Please enter a valid mobile number like 03001234567.');

  const notes = clean(body.notes, 255) || null;
  let tableId = null;
  let address = null;
  let latitude = null;
  let longitude = null;

  if (orderType === 'dine_in') {
    tableId = Number(body.table_id);
    if (!Number.isInteger(tableId) || tableId < 1) throw new HttpError(400, 'Please select your table number for dine-in.');
  }
  if (orderType === 'delivery') {
    address = clean(body.address, 255);
    if (address.length < 8) throw new HttpError(400, 'Please enter your full delivery address.');
    latitude = readCoordinate(body.latitude, -90, 90);
    longitude = readCoordinate(body.longitude, -180, 180);
    if (latitude === null || longitude === null) { latitude = null; longitude = null; }
  }

  // ----- 3. payment method -----
  const pay = body.payment || {};
  let method = clean(pay.method, 20);
  if (!['jazzcash', 'easypaisa', 'sadapay', 'bank', 'cod'].includes(method)) {
    throw new HttpError(400, 'Please choose a payment method.');
  }
  if (settings['gateway_' + method] !== '1') throw new HttpError(400, 'That payment method is not available right now.');

  let maskedAccount = null;
  if (ONLINE_METHODS.includes(method)) {
    if (settings.demo_payment_mode !== '1') {
      throw new HttpError(400, 'Online payment gateways are not connected yet. Please choose cash.');
    }
    const account = clean(pay.account, 40).replace(/\s/g, '');
    if (method === 'bank') {
      if (!/^[A-Za-z0-9]{8,24}$/.test(account)) throw new HttpError(400, 'Please enter a valid bank account number or IBAN (8 to 24 letters or digits).');
    } else if (!isPhone(account)) {
      throw new HttpError(400, 'Please enter your mobile wallet number like 03001234567.');
    }
    maskedAccount = '****' + account.slice(-4);   // we NEVER store the full number
  }
  if (method === 'cod' && orderType !== 'delivery') method = 'cash';   // "pay at the restaurant"

  // ----- 4. money (always calculated on the server) -----
  const subtotal = round2(lines.reduce((s, l) => s + l.price * l.qty, 0));
  const discountPercent = status.discountPercent;                      // 40 on Saturday and Sunday
  const discountAmount = round2((subtotal * discountPercent) / 100);
  const taxPercent = Number(settings.tax_percent) || 0;
  const taxAmount = round2(((subtotal - discountAmount) * taxPercent) / 100);
  const deliveryFee = orderType === 'delivery' ? Number(settings.delivery_fee) || 0 : 0;
  const total = round2(subtotal - discountAmount + taxAmount + deliveryFee);

  const maxPrep = Math.max(...lines.map((l) => l.prep));
  const estimatedMinutes = maxPrep + (orderType === 'delivery' ? 20 : 0);
  const allowedMinutes = estimatedMinutes + 10;

  // ----- 5. save everything in one transaction -----
  return withTransaction(async (conn) => {
    if (tableId) {
      const [t] = await conn.query('SELECT id FROM dining_tables WHERE id = ? FOR UPDATE', [tableId]);
      if (!t.length) throw new HttpError(400, 'That table does not exist.');
    }

    const [ins] = await conn.query(
      `INSERT INTO orders (order_number, customer_id, order_type, table_id, status, subtotal,
         discount_percent, discount_amount, tax_amount, delivery_fee, total, customer_name,
         customer_phone, delivery_address, latitude, longitude, notes, estimated_minutes)
       VALUES (?,?,?,?,'placed',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        'TMP-' + crypto.randomBytes(6).toString('hex'), customer.id, orderType, tableId,
        subtotal, discountPercent, discountAmount, taxAmount, deliveryFee, total,
        name, phone, address, latitude, longitude, notes, estimatedMinutes
      ]
    );
    const orderId = ins.insertId;
    const orderNumber = 'ORD-' + String(orderId).padStart(5, '0');
    await conn.query('UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber, orderId]);

    await conn.query(
      'INSERT INTO order_items (order_id, food_item_id, item_name, quantity, unit_price, subtotal) VALUES ?',
      [lines.map((l) => [orderId, l.id, l.name, l.qty, l.price, round2(l.price * l.qty)])]
    );

    await deductStock(conn, lines, orderId, orderNumber);

    const isOnline = ONLINE_METHODS.includes(method);
    await conn.query(
      `INSERT INTO payments (order_id, method, amount, status, transaction_ref, payer_account, is_demo, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ${isOnline ? 'NOW()' : 'NULL'})`,
      [orderId, method, total, isOnline ? 'paid' : 'pending',
       isOnline ? 'DEMO-' + crypto.randomBytes(4).toString('hex').toUpperCase() : null, maskedAccount]
    );

    await conn.query('INSERT INTO invoices (order_id, invoice_number) VALUES (?, ?)', [orderId, 'INV-' + String(orderId).padStart(5, '0')]);

    if (orderType === 'delivery') {
      await conn.query("INSERT INTO deliveries (order_id, status, allowed_minutes) VALUES (?, 'unassigned', ?)", [orderId, allowedMinutes]);
    }
    if (tableId) await conn.query("UPDATE dining_tables SET status = 'occupied' WHERE id = ? AND status = 'free'", [tableId]);

    const count = lines.reduce((s, l) => s + l.qty, 0);
    await notify(conn, { role: 'chef', orderId, message: `New ${TYPE_LABEL[orderType]} order ${orderNumber} (${count} items).` });
    await notify(conn, {
      role: 'billing', orderId,
      message: isOnline ? `Verify ${method} payment of Rs. ${total} for ${orderNumber}.` : `${orderNumber}: Rs. ${total} will be paid in cash.`
    });
    await notify(conn, { userId: customer.id, orderId, message: `Your order ${orderNumber} has been placed.` });

    return {
      id: orderId, order_number: orderNumber, order_type: orderType, total, subtotal,
      discount_amount: discountAmount, estimated_minutes: estimatedMinutes,
      payment_method: method, payment_status: isOnline ? 'paid' : 'pending'
    };
  });
}

// ---------------------------------------------------------------
// CANCEL AN ORDER (customer, only before the chef starts preparing)
// ---------------------------------------------------------------
async function cancelOrder(customerId, orderId, reason) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE', [orderId, customerId]);
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Order not found.');
    if (!['placed', 'accepted'].includes(order.status)) {
      throw new HttpError(400, 'Sorry, this order can no longer be cancelled because the kitchen has already started preparing it.');
    }

    await conn.query("UPDATE orders SET status = 'cancelled', cancel_reason = ?, completed_at = NOW() WHERE id = ?", [reason || null, orderId]);

    // give the ingredients back
    const [moves] = await conn.query(
      "SELECT ingredient_id, SUM(-quantity_change) AS qty FROM stock_movements WHERE order_id = ? AND movement_type = 'order' GROUP BY ingredient_id",
      [orderId]
    );
    for (const m of moves) {
      const qty = r3(m.qty);
      await conn.query('UPDATE ingredients SET quantity = quantity + ? WHERE id = ?', [qty, m.ingredient_id]);
      await conn.query(
        "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, order_id) VALUES (?, 'adjustment', ?, ?, ?)",
        [m.ingredient_id, qty, 'Stock returned: ' + order.order_number + ' cancelled', orderId]
      );
    }
    await refreshStockBlocks(conn, moves.map((m) => m.ingredient_id));

    const [pay] = await conn.query('SELECT status, amount FROM payments WHERE order_id = ?', [orderId]);
    if (pay.length && pay[0].status === 'paid') {
      await notify(conn, { role: 'billing', orderId, message: `${order.order_number} was cancelled. Refund of Rs. ${pay[0].amount} is needed.` });
    } else {
      await conn.query("UPDATE payments SET status = 'failed' WHERE order_id = ?", [orderId]);
    }
    await conn.query("UPDATE deliveries SET status = 'failed', failure_reason = 'Order cancelled by customer' WHERE order_id = ?", [orderId]);
    await notify(conn, { role: 'chef', orderId, message: `Order ${order.order_number} was cancelled by the customer.` });
    return { order_number: order.order_number };
  });
}

module.exports = { createOrder, cancelOrder, notify, refreshStockBlocks, deductStock, ONLINE_METHODS };