// routes/admin.js  (only the ADMIN can use these)
const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError, round2 } = require('../utils/helpers');
const { clean, isEmail, normalizePhone, isPhone, isName, isStrongPassword } = require('../utils/validate');
const { notify, refreshStockBlocks } = require('../utils/orderService');
const { assignRider } = require('../utils/deliveryService');

const router = express.Router();
router.use(authenticate, requireRole('admin'));

const IN_PROGRESS = ['placed', 'accepted', 'preparing', 'ready', 'out_for_delivery'];
const ALL_STATUSES = ['placed', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'served', 'delivered', 'cancelled', 'failed'];
const STAFF_ROLES = ['admin', 'chef', 'waiter', 'rider', 'inventory', 'billing'];
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const pad = (n) => String(n).padStart(2, '0');
const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

// ---------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------
function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

// Accepts only a real date like 2026-12-19. Returns null otherwise.
function readDate(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return s;
}

function addDays(str, n) {
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
}

// every date from "from" to "to" (inclusive)
function dateList(from, to) {
  const list = [];
  let cur = from;
  while (cur <= to && list.length < 400) { list.push(cur); cur = addDays(cur, 1); }
  return list;
}

async function dbToday() {
  const [r] = await pool.query('SELECT CURDATE() AS d');
  return r[0].d;
}

function readNumber(value, label, min, max) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `Please enter a valid ${label} (${min} to ${max}).`);
  }
  return n;
}

// An image FILE NAME only (the photo itself is put in the images folder by hand)
function readImage(value) {
  const s = clean(value, 100);
  if (!s) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,90}\.(jpg|jpeg|png|webp|gif|svg)$/i.test(s)) {
    throw new HttpError(400, 'The image must be a file name like my-dish.jpg (letters, numbers, - and _ only; jpg, png, webp, gif or svg).');
  }
  return s;
}

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
}

// ===============================================================
// OVERVIEW
// ===============================================================
router.get('/summary', asyncHandler(async (req, res) => {
  const [t] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM orders WHERE DATE(placed_at) = CURDATE()) AS orders_today,
       (SELECT COUNT(*) FROM orders WHERE status IN (?)) AS active_orders,
       (SELECT COALESCE(SUM(total), 0) FROM orders WHERE status IN ('served','delivered') AND DATE(completed_at) = CURDATE()) AS sales_today,
       (SELECT COUNT(*) FROM orders WHERE status IN ('served','delivered') AND DATE(completed_at) = CURDATE()) AS completed_today,
       (SELECT COUNT(*) FROM orders WHERE status = 'cancelled' AND DATE(placed_at) = CURDATE()) AS cancelled_today,
       (SELECT COUNT(*) FROM deliveries d JOIN orders o ON o.id = d.order_id
          WHERE d.status = 'unassigned' AND o.status IN ('accepted','preparing','ready')) AS unassigned_deliveries,
       (SELECT COUNT(*) FROM orders WHERE status = 'placed' AND TIMESTAMPDIFF(MINUTE, placed_at, NOW()) > 10) AS waiting_orders,
       (SELECT COUNT(*) FROM complaints WHERE status IN ('open','in_review')) AS open_complaints,
       (SELECT COUNT(*) FROM ingredients WHERE quantity <= reorder_level) AS low_stock,
       (SELECT COUNT(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'customer') AS customers,
       (SELECT COUNT(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name <> 'customer' AND u.is_active = 1) AS staff,
       (SELECT COUNT(*) FROM reservations WHERE reservation_date = CURDATE() AND status IN ('pending','confirmed')) AS reservations_today,
       (SELECT COUNT(*) FROM deliveries d JOIN orders o ON o.id = d.order_id
          WHERE d.status = 'failed' AND o.status = 'failed' AND o.completed_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS failed_deliveries`,
    [IN_PROGRESS]
  );
  const x = t[0];

  const [rating] = await pool.query(
    'SELECT COUNT(*) AS n, AVG((food_rating + service_rating + management_rating) / 3) AS avg FROM feedback'
  );

  const today = await dbToday();
  const days = dateList(addDays(today, -6), today);
  const [series] = await pool.query(
    `SELECT DATE(completed_at) AS d, COUNT(*) AS n, COALESCE(SUM(total), 0) AS revenue
     FROM orders WHERE status IN ('served','delivered') AND DATE(completed_at) >= ? GROUP BY DATE(completed_at)`,
    [days[0]]
  );
  const byDay = {};
  series.forEach((s) => { byDay[s.d] = s; });

  const [top] = await pool.query(
    `SELECT oi.item_name AS name, SUM(oi.quantity) AS qty, SUM(oi.subtotal) AS revenue
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.status IN ('served','delivered') AND DATE(o.completed_at) >= ?
     GROUP BY oi.item_name ORDER BY qty DESC LIMIT 5`,
    [days[0]]
  );

  res.json({
    orders_today: Number(x.orders_today), active_orders: Number(x.active_orders),
    sales_today: Number(x.sales_today), completed_today: Number(x.completed_today), cancelled_today: Number(x.cancelled_today),
    unassigned_deliveries: Number(x.unassigned_deliveries), waiting_orders: Number(x.waiting_orders),
    open_complaints: Number(x.open_complaints), low_stock: Number(x.low_stock),
    customers: Number(x.customers), staff: Number(x.staff), reservations_today: Number(x.reservations_today),
    failed_deliveries: Number(x.failed_deliveries),
    rating_count: Number(rating[0].n), avg_rating: rating[0].avg === null ? 0 : Math.round(Number(rating[0].avg) * 10) / 10,
    series: days.map((d) => ({ date: d, orders: byDay[d] ? Number(byDay[d].n) : 0, revenue: byDay[d] ? Number(byDay[d].revenue) : 0 })),
    top_items: top.map((i) => ({ name: i.name, qty: Number(i.qty), revenue: Number(i.revenue) }))
  });
}));

// ===============================================================
// ORDERS
// ===============================================================
router.get('/orders', asyncHandler(async (req, res) => {
  const where = [];
  const params = [];

  const status = clean(req.query.status, 20);
  if (status === 'active') { where.push('o.status IN (?)'); params.push(IN_PROGRESS); }
  else if (ALL_STATUSES.includes(status)) { where.push('o.status = ?'); params.push(status); }

  const type = clean(req.query.type, 20);
  if (['dine_in', 'takeaway', 'delivery'].includes(type)) { where.push('o.order_type = ?'); params.push(type); }

  const q = clean(req.query.q, 50);
  if (q) {
    where.push('(o.order_number LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ?)');
    const like = '%' + q + '%';
    params.push(like, like, like);
  }
  const from = readDate(req.query.from);
  const to = readDate(req.query.to);
  if (from) { where.push('DATE(o.placed_at) >= ?'); params.push(from); }
  if (to) { where.push('DATE(o.placed_at) <= ?'); params.push(to); }

  const [rows] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.total, o.customer_name, o.placed_at, t.table_number,
            p.method, p.status AS payment_status,
            CONCAT(ru.first_name, ' ', ru.last_name) AS rider_name
     FROM orders o
     LEFT JOIN dining_tables t ON t.id = o.table_id
     LEFT JOIN payments p ON p.order_id = o.id
     LEFT JOIN deliveries d ON d.order_id = o.id
     LEFT JOIN users ru ON ru.id = d.rider_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY o.id DESC LIMIT 200`,
    params
  );
  res.json({ orders: rows });
}));

router.get('/orders/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [orders] = await pool.query(
    `SELECT o.*, t.table_number,
            CONCAT(c.first_name, ' ', c.last_name) AS account_name, c.email AS account_email,
            CONCAT(ch.first_name, ' ', ch.last_name) AS chef_name,
            CONCAT(w.first_name, ' ', w.last_name) AS waiter_name
     FROM orders o
     LEFT JOIN dining_tables t ON t.id = o.table_id
     LEFT JOIN users c ON c.id = o.customer_id
     LEFT JOIN users ch ON ch.id = o.chef_id
     LEFT JOIN users w ON w.id = o.waiter_id
     WHERE o.id = ?`, [id]
  );
  if (!orders.length) throw new HttpError(404, 'Order not found.');
  const order = orders[0];

  const [items] = await pool.query('SELECT item_name, quantity, unit_price, subtotal FROM order_items WHERE order_id = ?', [id]);
  const [pay] = await pool.query(
    'SELECT method, status, amount, transaction_ref, payer_account, is_demo, paid_at, verified_at FROM payments WHERE order_id = ?', [id]
  );
  const [del] = await pool.query(
    `SELECT d.status, d.rider_id, d.allowed_minutes, d.assigned_at, d.picked_at, d.delivered_at, d.failure_reason,
            d.cash_collected, d.cash_handed_over, CONCAT(u.first_name, ' ', u.last_name) AS rider_name, u.phone AS rider_phone
     FROM deliveries d LEFT JOIN users u ON u.id = d.rider_id WHERE d.order_id = ?`, [id]
  );
  const [fb] = await pool.query(
    'SELECT food_rating, service_rating, management_rating, comment FROM feedback WHERE order_id = ?', [id]
  );
  const [inv] = await pool.query('SELECT invoice_number FROM invoices WHERE order_id = ?', [id]);

  const delivery = del[0] || null;
  res.json({
    order, items, payment: pay[0] || null, delivery, feedback: fb[0] || null,
    invoice_number: inv[0] ? inv[0].invoice_number : null,
    can_cancel: ['placed', 'accepted', 'preparing', 'ready'].includes(order.status) &&
      !(delivery && ['picked_up', 'on_the_way'].includes(delivery.status)),
    can_assign: !!delivery && ['unassigned', 'assigned'].includes(delivery.status) &&
      ['placed', 'accepted', 'preparing', 'ready'].includes(order.status)
  });
}));

// POST /api/admin/orders/:id/cancel   { reason }
router.post('/orders/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const reason = clean(req.body.reason, 150);
  if (reason.length < 3) throw new HttpError(400, 'Please give a reason for cancelling the order.');

  const number = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [id]);
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Order not found.');
    if (!['placed', 'accepted', 'preparing', 'ready'].includes(order.status)) {
      throw new HttpError(400, 'This order can no longer be cancelled (it is already out for delivery, completed or cancelled).');
    }
    const [del] = await conn.query('SELECT rider_id, status FROM deliveries WHERE order_id = ? FOR UPDATE', [id]);
    if (del.length && ['picked_up', 'on_the_way'].includes(del[0].status)) {
      throw new HttpError(400, 'The rider already has this order. Ask the rider to report a failed delivery instead.');
    }

    await conn.query("UPDATE orders SET status = 'cancelled', cancel_reason = ?, completed_at = NOW() WHERE id = ?", ['Cancelled by restaurant: ' + reason, id]);

    // give the ingredients back
    const [moves] = await conn.query(
      "SELECT ingredient_id, SUM(-quantity_change) AS qty FROM stock_movements WHERE order_id = ? AND movement_type = 'order' GROUP BY ingredient_id", [id]
    );
    for (const m of moves) {
      const qty = r3(m.qty);
      await conn.query('UPDATE ingredients SET quantity = quantity + ? WHERE id = ?', [qty, m.ingredient_id]);
      await conn.query(
        "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, order_id, user_id) VALUES (?, 'adjustment', ?, ?, ?, ?)",
        [m.ingredient_id, qty, 'Stock returned: ' + order.order_number + ' cancelled by admin', id, req.user.id]
      );
    }
    await refreshStockBlocks(conn, moves.map((m) => m.ingredient_id));

    const [pay] = await conn.query('SELECT status, amount FROM payments WHERE order_id = ?', [id]);
    if (pay.length && pay[0].status === 'paid') {
      await notify(conn, { role: 'billing', orderId: id, message: `${order.order_number} was cancelled by the admin. Refund of Rs. ${pay[0].amount} is needed.` });
    } else if (pay.length) {
      await conn.query("UPDATE payments SET status = 'failed' WHERE order_id = ?", [id]);
    }
    if (del.length) {
      await conn.query("UPDATE deliveries SET status = 'failed', failure_reason = 'Order cancelled by the restaurant' WHERE order_id = ?", [id]);
      if (del[0].rider_id) await notify(conn, { userId: del[0].rider_id, orderId: id, message: `Delivery ${order.order_number} was cancelled by the restaurant.` });
    }
    await notify(conn, { role: 'chef', orderId: id, message: `Order ${order.order_number} was cancelled by the admin.` });
    if (order.status === 'ready') await notify(conn, { role: 'waiter', orderId: id, message: `Order ${order.order_number} was cancelled by the admin. Do not serve it.` });
    if (order.customer_id) {
      await notify(conn, { userId: order.customer_id, orderId: id, message: `Your order ${order.order_number} was cancelled by the restaurant: ${reason}`.slice(0, 250) });
    }
    return order.order_number;
  });
  res.json({ message: `Order ${number} cancelled.` });
}));

// ===============================================================
// DELIVERIES AND RIDERS
// ===============================================================
const RIDERS_SQL = `
  SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.phone, u.is_active,
         (SELECT COUNT(*) FROM deliveries d WHERE d.rider_id = u.id AND d.status IN ('assigned','picked_up','on_the_way')) AS active_count,
         (SELECT COUNT(*) FROM deliveries d WHERE d.rider_id = u.id AND d.status = 'delivered' AND DATE(d.delivered_at) = CURDATE()) AS delivered_today
  FROM users u JOIN roles r ON r.id = u.role_id
  WHERE r.name = 'rider' ORDER BY u.first_name, u.last_name`;

router.get('/riders', asyncHandler(async (req, res) => {
  const [riders] = await pool.query(RIDERS_SQL);
  res.json({ riders });
}));

router.get('/deliveries', asyncHandler(async (req, res) => {
  const [active] = await pool.query(
    `SELECT o.id, o.order_number, o.status AS order_status, o.customer_name, o.customer_phone, o.delivery_address,
            o.total, o.placed_at, o.waiter_id,
            d.status AS delivery_status, d.allowed_minutes, d.rider_id, d.latitude, d.longitude, d.location_updated_at,
            CONCAT(u.first_name, ' ', u.last_name) AS rider_name, p.method, p.status AS payment_status
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     LEFT JOIN users u ON u.id = d.rider_id
     LEFT JOIN payments p ON p.order_id = o.id
     WHERE o.status NOT IN ('cancelled','failed','delivered')
     ORDER BY o.placed_at`
  );
  const [riders] = await pool.query(RIDERS_SQL);
  const [failed] = await pool.query(
    `SELECT o.id, o.order_number, o.customer_id, o.customer_name, o.total, o.completed_at, d.failure_reason,
            CONCAT(ru.first_name, ' ', ru.last_name) AS rider_name, c.is_blocked
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     LEFT JOIN users ru ON ru.id = d.rider_id
     LEFT JOIN users c ON c.id = o.customer_id
     WHERE d.status = 'failed' AND o.status = 'failed' AND o.completed_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
     ORDER BY o.completed_at DESC`
  );
  res.json({ active, riders, failed });
}));

// POST /api/admin/deliveries/:orderId/assign   { rider_id }
router.post('/deliveries/:orderId/assign', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const riderId = Number(req.body.rider_id);
  if (!Number.isInteger(riderId) || riderId < 1) throw new HttpError(400, 'Please choose a rider.');

  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT d.status AS dstatus, d.rider_id, o.status AS ostatus, o.order_number
       FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE d.order_id = ? FOR UPDATE`, [orderId]
    );
    if (!rows.length) throw new HttpError(404, 'This is not a delivery order.');
    const cur = rows[0];
    if (!['placed', 'accepted', 'preparing', 'ready'].includes(cur.ostatus)) throw new HttpError(400, 'This order can no longer be given to a different rider.');
    if (!['unassigned', 'assigned'].includes(cur.dstatus)) throw new HttpError(400, 'The rider has already picked up this order.');
    if (cur.rider_id === riderId) throw new HttpError(400, 'This rider already has the order.');

    const [rr] = await conn.query(
      `SELECT u.id, u.first_name, u.last_name FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND r.name = 'rider' AND u.is_active = 1 AND u.is_blocked = 0`, [riderId]
    );
    if (!rr.length) throw new HttpError(400, 'That rider is not available.');

    await assignRider(conn, orderId, riderId, cur.order_number);
    if (cur.ostatus === 'ready') {
      // the food must be handed to the NEW rider, so the old hand-over is cancelled
      await conn.query('UPDATE orders SET waiter_id = NULL WHERE id = ?', [orderId]);
      await notify(conn, { role: 'waiter', orderId, message: `${cur.order_number}: the rider is now ${rr[0].first_name} ${rr[0].last_name}. Hand it over to the new rider.` });
    }
    if (cur.rider_id) await notify(conn, { userId: cur.rider_id, orderId, message: `Delivery ${cur.order_number} was given to another rider.` });
    return { order_number: cur.order_number, rider: rr[0].first_name + ' ' + rr[0].last_name };
  });
  res.json({ message: `${result.order_number} assigned to ${result.rider}.` });
}));

// ===============================================================
// MENU: CATEGORIES, DISHES, RECIPES
// ===============================================================
router.get('/menu', asyncHandler(async (req, res) => {
  const [categories] = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.image, c.sort_order, c.is_active,
            (SELECT COUNT(*) FROM food_items f WHERE f.category_id = c.id) AS item_count
     FROM categories c ORDER BY c.sort_order, c.name`
  );
  const [items] = await pool.query(
    `SELECT f.id, f.category_id, c.name AS category_name, f.name, f.description, f.ingredients_text, f.price,
            f.prep_minutes, f.image, f.is_available, f.stock_blocked, f.is_featured,
            (SELECT COUNT(*) FROM recipe_items r WHERE r.food_item_id = f.id) AS recipe_count
     FROM food_items f JOIN categories c ON c.id = f.category_id
     ORDER BY c.sort_order, f.id`
  );
  res.json({ categories, items });
}));

function readCategory(body) {
  const name = clean(body.name, 60);
  if (name.length < 2) throw new HttpError(400, 'Please enter the category name.');
  return {
    name,
    description: clean(body.description, 200) || null,
    image: readImage(body.image),
    sortOrder: Math.round(readNumber(body.sort_order === '' || body.sort_order === undefined ? 0 : body.sort_order, 'sort order', 0, 999)),
    active: bool(body.is_active)
  };
}

router.post('/categories', asyncHandler(async (req, res) => {
  const c = readCategory(req.body);
  const base = slugify(c.name);
  if (!base) throw new HttpError(400, 'The category name must contain letters or numbers.');
  const [dupName] = await pool.query('SELECT id FROM categories WHERE name = ?', [c.name]);
  if (dupName.length) throw new HttpError(409, 'A category with this name already exists.');

  let slug = base;
  for (let i = 2; i < 50; i++) {
    const [s] = await pool.query('SELECT id FROM categories WHERE slug = ?', [slug]);
    if (!s.length) break;
    slug = base + '-' + i;
  }
  await pool.query(
    'INSERT INTO categories (name, slug, description, image, sort_order, is_active) VALUES (?,?,?,?,?,?)',
    [c.name, slug, c.description, c.image, c.sortOrder, c.active]
  );
  res.status(201).json({ message: `Category "${c.name}" added.` });
}));

router.put('/categories/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const c = readCategory(req.body);
  const [dup] = await pool.query('SELECT id FROM categories WHERE name = ? AND id <> ?', [c.name, id]);
  if (dup.length) throw new HttpError(409, 'Another category already has this name.');
  const [r] = await pool.query(
    'UPDATE categories SET name = ?, description = ?, image = ?, sort_order = ?, is_active = ? WHERE id = ?',
    [c.name, c.description, c.image, c.sortOrder, c.active, id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'Category not found.');
  res.json({ message: 'Category updated.' });
}));

router.delete('/categories/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query('SELECT name, (SELECT COUNT(*) FROM food_items f WHERE f.category_id = categories.id) AS n FROM categories WHERE id = ?', [id]);
  if (!rows.length) throw new HttpError(404, 'Category not found.');
  if (Number(rows[0].n) > 0) throw new HttpError(409, `"${rows[0].name}" still has ${rows[0].n} dish(es). Move or delete them first, or switch the category off instead.`);
  await pool.query('DELETE FROM categories WHERE id = ?', [id]);
  res.json({ message: 'Category deleted.' });
}));

function readItem(body) {
  const categoryId = Number(body.category_id);
  if (!Number.isInteger(categoryId) || categoryId < 1) throw new HttpError(400, 'Please choose a category.');
  const name = clean(body.name, 100);
  if (name.length < 2) throw new HttpError(400, 'Please enter the dish name.');
  return {
    categoryId, name,
    description: clean(body.description, 1000) || null,
    ingredientsText: clean(body.ingredients_text, 255) || null,
    price: round2(readNumber(body.price, 'price', 1, 1000000)),
    prep: Math.round(readNumber(body.prep_minutes, 'preparation time in minutes', 1, 240)),
    image: readImage(body.image),
    available: bool(body.is_available),
    featured: bool(body.is_featured)
  };
}

async function checkItemRules(db, it, exceptId) {
  const [cat] = await db.query('SELECT id FROM categories WHERE id = ?', [it.categoryId]);
  if (!cat.length) throw new HttpError(400, 'That category does not exist.');
  const [dup] = await db.query('SELECT id FROM food_items WHERE category_id = ? AND name = ? AND id <> ?', [it.categoryId, it.name, exceptId || 0]);
  if (dup.length) throw new HttpError(409, 'This category already has a dish with the same name.');
}

router.post('/items', asyncHandler(async (req, res) => {
  const it = readItem(req.body);
  await checkItemRules(pool, it, 0);
  const [ins] = await pool.query(
    `INSERT INTO food_items (category_id, name, description, ingredients_text, price, prep_minutes, image, is_available, is_featured)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [it.categoryId, it.name, it.description, it.ingredientsText, it.price, it.prep, it.image, it.available, it.featured]
  );
  res.status(201).json({ message: `"${it.name}" added to the menu. Use "Recipe" so stock is deducted when it is ordered.`, id: ins.insertId });
}));

router.put('/items/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const it = readItem(req.body);
  await checkItemRules(pool, it, id);
  const [r] = await pool.query(
    `UPDATE food_items SET category_id = ?, name = ?, description = ?, ingredients_text = ?, price = ?, prep_minutes = ?,
       image = ?, is_available = ?, is_featured = ? WHERE id = ?`,
    [it.categoryId, it.name, it.description, it.ingredientsText, it.price, it.prep, it.image, it.available, it.featured, id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'Dish not found.');
  res.json({ message: 'Dish updated.' });
}));

router.post('/items/:id/availability', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query('UPDATE food_items SET is_available = ? WHERE id = ?', [bool(req.body.available), id]);
  if (!r.affectedRows) throw new HttpError(404, 'Dish not found.');
  res.json({ message: bool(req.body.available) ? 'Dish switched on.' : 'Dish switched off (hidden from customers).' });
}));

router.post('/items/:id/featured', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query('UPDATE food_items SET is_featured = ? WHERE id = ?', [bool(req.body.featured), id]);
  if (!r.affectedRows) throw new HttpError(404, 'Dish not found.');
  res.json({ message: bool(req.body.featured) ? 'Dish is now featured on the homepage.' : 'Dish removed from the featured list.' });
}));

router.delete('/items/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query('DELETE FROM food_items WHERE id = ?', [id]);
  if (!r.affectedRows) throw new HttpError(404, 'Dish not found.');
  res.json({ message: 'Dish deleted. (Old orders keep the dish name.)' });
}));

router.get('/items/:id/recipe', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [f] = await pool.query('SELECT id, name FROM food_items WHERE id = ?', [id]);
  if (!f.length) throw new HttpError(404, 'Dish not found.');
  const [lines] = await pool.query(
    `SELECT r.ingredient_id, i.name, i.unit, r.quantity_needed AS quantity
     FROM recipe_items r JOIN ingredients i ON i.id = r.ingredient_id WHERE r.food_item_id = ? ORDER BY i.name`, [id]
  );
  const [ingredients] = await pool.query('SELECT id, name, unit FROM ingredients ORDER BY name');
  res.json({ item: f[0], lines, ingredients });
}));

// PUT /api/admin/items/:id/recipe   { lines: [ { ingredient_id, quantity } ] }
router.put('/items/:id/recipe', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (lines.length > 30) throw new HttpError(400, 'A recipe can have at most 30 ingredients.');

  const seen = new Set();
  const clean_lines = lines.map((l) => {
    const ing = Number(l && l.ingredient_id);
    if (!Number.isInteger(ing) || ing < 1) throw new HttpError(400, 'Please choose an ingredient on every line.');
    if (seen.has(ing)) throw new HttpError(400, 'An ingredient is listed twice. Combine them into one line.');
    seen.add(ing);
    return [id, ing, r3(readNumber(l.quantity, 'quantity', 0.001, 100000))];
  });

  await withTransaction(async (conn) => {
    const [f] = await conn.query('SELECT id FROM food_items WHERE id = ? FOR UPDATE', [id]);
    if (!f.length) throw new HttpError(404, 'Dish not found.');
    if (clean_lines.length) {
      const [found] = await conn.query('SELECT id FROM ingredients WHERE id IN (?)', [clean_lines.map((l) => l[1])]);
      if (found.length !== clean_lines.length) throw new HttpError(400, 'One of the ingredients does not exist.');
    }
    await conn.query('DELETE FROM recipe_items WHERE food_item_id = ?', [id]);
    if (clean_lines.length) await conn.query('INSERT INTO recipe_items (food_item_id, ingredient_id, quantity_needed) VALUES ?', [clean_lines]);
    await refreshStockBlocks(conn);       // re-check which dishes are blocked by stock
  });
  res.json({ message: clean_lines.length ? 'Recipe saved. Stock will now be deducted for this dish.' : 'Recipe cleared. No stock is deducted for this dish.' });
}));

// ===============================================================
// TABLES
// ===============================================================
router.get('/tables', asyncHandler(async (req, res) => {
  const [tables] = await pool.query(
    `SELECT t.id, t.table_number, t.capacity, t.status,
       (SELECT GROUP_CONCAT(o.order_number SEPARATOR ', ') FROM orders o
          WHERE o.table_id = t.id AND o.order_type = 'dine_in' AND o.status IN ('placed','accepted','preparing','ready')) AS active_orders,
       (SELECT COUNT(*) FROM reservations r
          WHERE r.table_id = t.id AND r.status IN ('pending','confirmed') AND r.reservation_date >= CURDATE()) AS upcoming
     FROM dining_tables t ORDER BY t.id`
  );
  res.json({ tables: tables.map((t) => ({ ...t, upcoming: Number(t.upcoming) })) });
}));

function readTable(body) {
  const number = clean(body.table_number, 10);
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]{0,9}$/.test(number)) throw new HttpError(400, 'Table number must be 1 to 10 letters or digits, like T9.');
  return { number, capacity: Math.round(readNumber(body.capacity, 'number of seats', 1, 20)) };
}

router.post('/tables', asyncHandler(async (req, res) => {
  const t = readTable(req.body);
  const [dup] = await pool.query('SELECT id FROM dining_tables WHERE table_number = ?', [t.number]);
  if (dup.length) throw new HttpError(409, 'A table with this number already exists.');
  await pool.query('INSERT INTO dining_tables (table_number, capacity) VALUES (?, ?)', [t.number, t.capacity]);
  res.status(201).json({ message: `Table ${t.number} added.` });
}));

router.put('/tables/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const t = readTable(req.body);
  const [dup] = await pool.query('SELECT id FROM dining_tables WHERE table_number = ? AND id <> ?', [t.number, id]);
  if (dup.length) throw new HttpError(409, 'Another table already has this number.');
  const [r] = await pool.query('UPDATE dining_tables SET table_number = ?, capacity = ? WHERE id = ?', [t.number, t.capacity, id]);
  if (!r.affectedRows) throw new HttpError(404, 'Table not found.');
  res.json({ message: 'Table updated.' });
}));

router.post('/tables/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = clean(req.body.status, 10);
  if (!['free', 'occupied', 'booked'].includes(status)) throw new HttpError(400, 'Invalid table status.');
  const [r] = await pool.query('UPDATE dining_tables SET status = ? WHERE id = ?', [status, id]);
  if (!r.affectedRows) throw new HttpError(404, 'Table not found.');
  res.json({ message: 'Table status updated.' });
}));

router.delete('/tables/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    `SELECT table_number,
       (SELECT COUNT(*) FROM orders o WHERE o.table_id = dining_tables.id AND o.status IN ('placed','accepted','preparing','ready')) AS active_orders,
       (SELECT COUNT(*) FROM reservations r WHERE r.table_id = dining_tables.id AND r.status IN ('pending','confirmed') AND r.reservation_date >= CURDATE()) AS upcoming
     FROM dining_tables WHERE id = ?`, [id]
  );
  if (!rows.length) throw new HttpError(404, 'Table not found.');
  if (Number(rows[0].active_orders) > 0) throw new HttpError(409, 'This table has an order in progress.');
  if (Number(rows[0].upcoming) > 0) throw new HttpError(409, 'This table has upcoming reservations. Cancel them first.');
  await pool.query('DELETE FROM dining_tables WHERE id = ?', [id]);
  res.json({ message: `Table ${rows[0].table_number} deleted.` });
}));

// ===============================================================
// RESERVATIONS
// ===============================================================
router.get('/reservations', asyncHandler(async (req, res) => {
  const where = [];
  const params = [];
  const scope = clean(req.query.scope, 10);
  if (scope === 'upcoming') where.push("r.reservation_date >= CURDATE() AND r.status IN ('pending','confirmed')");
  const status = clean(req.query.status, 12);
  if (['pending', 'confirmed', 'cancelled', 'completed'].includes(status)) { where.push('r.status = ?'); params.push(status); }
  const date = readDate(req.query.date);
  if (date) { where.push('r.reservation_date = ?'); params.push(date); }
  const q = clean(req.query.q, 50);
  if (q) {
    where.push("(CONCAT(u.first_name, ' ', u.last_name) LIKE ? OR u.phone LIKE ? OR u.email LIKE ?)");
    const like = '%' + q + '%';
    params.push(like, like, like);
  }
  const order = scope === 'upcoming' ? 'r.reservation_date ASC, r.reservation_time ASC' : 'r.reservation_date DESC, r.reservation_time DESC';
  const [rows] = await pool.query(
    `SELECT r.id, r.reservation_date, r.reservation_time, r.guests, r.status, r.notes, t.table_number,
            CONCAT(u.first_name, ' ', u.last_name) AS customer_name, u.phone, u.email
     FROM reservations r
     JOIN dining_tables t ON t.id = r.table_id
     JOIN users u ON u.id = r.customer_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY ${order} LIMIT 200`,
    params
  );
  res.json({ reservations: rows });
}));

router.post('/reservations/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = clean(req.body.status, 12);
  if (!['confirmed', 'cancelled', 'completed'].includes(status)) throw new HttpError(400, 'Invalid reservation status.');
  const [rows] = await pool.query(
    `SELECT r.id, r.status, r.customer_id, r.reservation_date, r.reservation_time, t.table_number
     FROM reservations r JOIN dining_tables t ON t.id = r.table_id WHERE r.id = ?`, [id]
  );
  if (!rows.length) throw new HttpError(404, 'Reservation not found.');
  const cur = rows[0];
  if (!['pending', 'confirmed'].includes(cur.status)) throw new HttpError(400, `This reservation is already ${cur.status}.`);
  await pool.query('UPDATE reservations SET status = ? WHERE id = ?', [status, id]);
  if (status === 'cancelled') {
    await notify(pool, {
      userId: cur.customer_id,
      message: `Your reservation for table ${cur.table_number} on ${String(cur.reservation_date).slice(0, 10)} at ${String(cur.reservation_time).slice(0, 5)} was cancelled by the restaurant.`
    });
  }
  res.json({ message: 'Reservation ' + status + '.' });
}));

// ===============================================================
// FEEDBACK AND COMPLAINTS
// ===============================================================
router.get('/feedback', asyncHandler(async (req, res) => {
  const low = req.query.low === '1';
  const [stats] = await pool.query(
    `SELECT COUNT(*) AS n, AVG(food_rating) AS food, AVG(service_rating) AS service, AVG(management_rating) AS management FROM feedback`
  );
  const [rows] = await pool.query(
    `SELECT f.id, f.food_rating, f.service_rating, f.management_rating, f.comment, f.created_at,
            o.order_number, o.order_type, CONCAT(u.first_name, ' ', u.last_name) AS customer_name
     FROM feedback f JOIN orders o ON o.id = f.order_id JOIN users u ON u.id = f.customer_id
     ${low ? 'WHERE LEAST(f.food_rating, f.service_rating, f.management_rating) <= 2' : ''}
     ORDER BY f.id DESC LIMIT 100`
  );
  const one = (n) => (n === null ? 0 : Math.round(Number(n) * 10) / 10);
  const food = one(stats[0].food), service = one(stats[0].service), management = one(stats[0].management);
  res.json({
    stats: { count: Number(stats[0].n), food, service, management, overall: Math.round(((food + service + management) / 3) * 10) / 10 },
    feedback: rows
  });
}));

router.get('/complaints', asyncHandler(async (req, res) => {
  const status = clean(req.query.status, 12);
  const filter = ['open', 'in_review', 'resolved'].includes(status) ? 'WHERE c.status = ?' : '';
  const [rows] = await pool.query(
    `SELECT c.id, c.subject, c.message, c.status, c.admin_reply, c.created_at, c.resolved_at, o.order_number,
            CONCAT(u.first_name, ' ', u.last_name) AS customer_name, u.phone
     FROM complaints c JOIN users u ON u.id = c.customer_id LEFT JOIN orders o ON o.id = c.order_id
     ${filter} ORDER BY (c.status = 'resolved'), c.id DESC LIMIT 100`,
    filter ? [status] : []
  );
  res.json({ complaints: rows });
}));

// POST /api/admin/complaints/:id   { status, reply }
router.post('/complaints/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = clean(req.body.status, 12);
  if (!['open', 'in_review', 'resolved'].includes(status)) throw new HttpError(400, 'Invalid status.');
  const reply = clean(req.body.reply, 1000);

  const [rows] = await pool.query('SELECT id, customer_id, subject, status, admin_reply FROM complaints WHERE id = ?', [id]);
  if (!rows.length) throw new HttpError(404, 'Complaint not found.');
  const c = rows[0];
  const newReply = reply || c.admin_reply;
  await pool.query(
    `UPDATE complaints SET status = ?, admin_reply = ?, resolved_at = ${status === 'resolved' ? 'NOW()' : 'NULL'} WHERE id = ?`,
    [status, newReply, id]
  );
  if (reply || status !== c.status) {
    const text = reply
      ? `Reply to your complaint "${c.subject}": ${reply}`
      : `Your complaint "${c.subject}" is now ${status.replace('_', ' ')}.`;
    await notify(pool, { userId: c.customer_id, message: text.slice(0, 250) });
  }
  res.json({ message: 'Complaint updated.' });
}));

// ===============================================================
// CUSTOMERS
// ===============================================================
router.get('/customers', asyncHandler(async (req, res) => {
  const q = clean(req.query.q, 50);
  const params = [];
  let filter = '';
  if (q) {
    filter = "AND (CONCAT(u.first_name, ' ', u.last_name) LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)";
    const like = '%' + q + '%';
    params.push(like, like, like);
  }
  const [rows] = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.is_blocked, u.blocked_reason, u.created_at, u.last_login,
            (SELECT COUNT(*) FROM orders o WHERE o.customer_id = u.id) AS orders_count,
            (SELECT COALESCE(SUM(o.total), 0) FROM orders o WHERE o.customer_id = u.id AND o.status IN ('served','delivered')) AS spent
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name = 'customer' ${filter}
     ORDER BY u.id DESC LIMIT 200`,
    params
  );
  res.json({ customers: rows.map((c) => ({ ...c, orders_count: Number(c.orders_count), spent: Number(c.spent) })) });
}));

router.post('/customers/:id/block', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const reason = clean(req.body.reason, 200);
  if (reason.length < 3) throw new HttpError(400, 'Please give a reason for blocking this customer.');
  const [r] = await pool.query(
    "UPDATE users u JOIN roles r ON r.id = u.role_id SET u.is_blocked = 1, u.blocked_reason = ? WHERE u.id = ? AND r.name = 'customer'",
    [reason, id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'Customer not found.');
  res.json({ message: 'Customer blocked. They are logged out and can no longer log in.' });
}));

router.post('/customers/:id/unblock', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query(
    "UPDATE users u JOIN roles r ON r.id = u.role_id SET u.is_blocked = 0, u.blocked_reason = NULL WHERE u.id = ? AND r.name = 'customer'", [id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'Customer not found.');
  res.json({ message: 'Customer unblocked.' });
}));

// ===============================================================
// STAFF ACCOUNTS (only the admin can create them)
// ===============================================================
async function otherActiveAdmins(conn, exceptId) {
  const [r] = await conn.query(
    "SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'admin' AND u.is_active = 1 AND u.id <> ?", [exceptId]
  );
  return Number(r[0].n);
}
async function activeDeliveries(conn, riderId) {
  const [r] = await conn.query("SELECT COUNT(*) AS n FROM deliveries WHERE rider_id = ? AND status IN ('assigned','picked_up','on_the_way')", [riderId]);
  return Number(r[0].n);
}
async function loadStaffMember(conn, id) {
  const [rows] = await conn.query(
    `SELECT u.id, u.is_active, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? FOR UPDATE`, [id]
  );
  if (!rows.length || rows[0].role === 'customer') throw new HttpError(404, 'Staff account not found.');
  return rows[0];
}

router.get('/staff', asyncHandler(async (req, res) => {
  const [staff] = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.is_active, u.last_login, u.created_at,
            r.name AS role, r.label AS role_label
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name <> 'customer' ORDER BY r.id, u.first_name`
  );
  const [roles] = await pool.query("SELECT name, label FROM roles WHERE name <> 'customer' ORDER BY id");
  res.json({ staff, roles });
}));

function readStaffFields(body) {
  const first = clean(body.first_name, 50);
  const last = clean(body.last_name, 50);
  const email = clean(body.email, 120).toLowerCase();
  const phone = normalizePhone(clean(body.phone, 20));
  const role = clean(body.role, 20);
  if (!isName(first) || !isName(last)) throw new HttpError(400, 'Please enter a valid first and last name (letters only).');
  if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
  if (!isPhone(phone)) throw new HttpError(400, 'Please enter a valid mobile number like 03001234567.');
  if (!STAFF_ROLES.includes(role)) throw new HttpError(400, 'Please choose a role.');
  return { first, last, email, phone, role };
}

router.post('/staff', asyncHandler(async (req, res) => {
  const s = readStaffFields(req.body);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!isStrongPassword(password)) throw new HttpError(400, 'The starting password must be at least 8 characters with a letter and a number.');
  const [dup] = await pool.query('SELECT id FROM users WHERE email = ?', [s.email]);
  if (dup.length) throw new HttpError(409, 'An account with this email already exists.');

  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO users (role_id, first_name, last_name, email, phone, password_hash, accepted_terms)
     VALUES ((SELECT id FROM roles WHERE name = ?), ?, ?, ?, ?, ?, 1)`,
    [s.role, s.first, s.last, s.email, s.phone, hash]
  );
  res.status(201).json({ message: `Account created for ${s.first} ${s.last}. Give them the email and starting password.` });
}));

router.put('/staff/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = readStaffFields(req.body);

  await withTransaction(async (conn) => {
    const cur = await loadStaffMember(conn, id);
    const [dup] = await conn.query('SELECT id FROM users WHERE email = ? AND id <> ?', [s.email, id]);
    if (dup.length) throw new HttpError(409, 'Another account already uses this email.');

    if (cur.role !== s.role) {
      if (id === req.user.id) throw new HttpError(400, 'You cannot change your own role.');
      if (cur.role === 'admin' && cur.is_active && (await otherActiveAdmins(conn, id)) === 0) {
        throw new HttpError(400, 'This is the only active admin. Create another admin first.');
      }
      if (cur.role === 'rider' && (await activeDeliveries(conn, id)) > 0) {
        throw new HttpError(400, 'This rider has active deliveries. Reassign them first.');
      }
    }
    await conn.query(
      `UPDATE users SET first_name = ?, last_name = ?, email = ?, phone = ?, role_id = (SELECT id FROM roles WHERE name = ?) WHERE id = ?`,
      [s.first, s.last, s.email, s.phone, s.role, id]
    );
  });
  res.json({ message: 'Staff account updated. If the role changed, the person must log in again.' });
}));

router.post('/staff/:id/active', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const active = bool(req.body.active);
  await withTransaction(async (conn) => {
    const cur = await loadStaffMember(conn, id);
    if (!active) {
      if (id === req.user.id) throw new HttpError(400, 'You cannot deactivate your own account.');
      if (cur.role === 'admin' && (await otherActiveAdmins(conn, id)) === 0) throw new HttpError(400, 'This is the only active admin.');
      if (cur.role === 'rider' && (await activeDeliveries(conn, id)) > 0) throw new HttpError(400, 'This rider has active deliveries. Reassign them first.');
    }
    await conn.query('UPDATE users SET is_active = ? WHERE id = ?', [active, id]);
  });
  res.json({ message: active ? 'Account activated.' : 'Account deactivated. The person is logged out and cannot log in.' });
}));

router.post('/staff/:id/reset-password', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!isStrongPassword(password)) throw new HttpError(400, 'The new password must be at least 8 characters with a letter and a number.');
  const hash = await bcrypt.hash(password, 10);
  const [r] = await pool.query(
    "UPDATE users u JOIN roles r ON r.id = u.role_id SET u.password_hash = ? WHERE u.id = ? AND r.name <> 'customer'", [hash, id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'Staff account not found.');
  res.json({ message: 'Password reset. Give the new password to the staff member.' });
}));

// ===============================================================
// STAFF PERFORMANCE
// ===============================================================
router.get('/performance', asyncHandler(async (req, res) => {
  let days = Number(req.query.days);
  if (![7, 30, 90].includes(days)) days = 30;
  const since = `DATE_SUB(NOW(), INTERVAL ${days} DAY)`;
  const staffJoin = (role) => `FROM users u JOIN roles r ON r.id = u.role_id AND r.name = '${role}'`;

  const [chefs] = await pool.query(
    `SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.is_active, COUNT(o.id) AS cooked,
            AVG(TIMESTAMPDIFF(MINUTE, o.accepted_at, o.ready_at)) AS avg_prep
     ${staffJoin('chef')}
     LEFT JOIN orders o ON o.chef_id = u.id AND o.ready_at IS NOT NULL AND o.ready_at >= ${since}
     GROUP BY u.id, u.first_name, u.last_name, u.is_active ORDER BY cooked DESC`
  );
  const [waiters] = await pool.query(
    `SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.is_active, COUNT(o.id) AS handled,
            COALESCE(SUM(o.status IN ('served','delivered')), 0) AS completed
     ${staffJoin('waiter')}
     LEFT JOIN orders o ON o.waiter_id = u.id AND o.placed_at >= ${since}
     GROUP BY u.id, u.first_name, u.last_name, u.is_active ORDER BY handled DESC`
  );
  const [riders] = await pool.query(
    `SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.is_active,
            COALESCE(SUM(d.status = 'delivered'), 0) AS delivered,
            COALESCE(SUM(d.status = 'delivered' AND TIMESTAMPDIFF(MINUTE, o.placed_at, d.delivered_at) <= d.allowed_minutes), 0) AS on_time,
            COALESCE(SUM(d.status = 'failed' AND o.status = 'failed'), 0) AS failed,
            AVG(CASE WHEN d.status = 'delivered' THEN TIMESTAMPDIFF(MINUTE, o.placed_at, d.delivered_at) END) AS avg_minutes
     ${staffJoin('rider')}
     LEFT JOIN deliveries d ON d.rider_id = u.id AND d.assigned_at >= ${since}
     LEFT JOIN orders o ON o.id = d.order_id
     GROUP BY u.id, u.first_name, u.last_name, u.is_active ORDER BY delivered DESC`
  );
  const [billing] = await pool.query(
    `SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.is_active,
       (SELECT COUNT(*) FROM payments p WHERE p.verified_by = u.id AND p.verified_at >= ${since}) AS verified,
       (SELECT COUNT(*) FROM refunds rf WHERE rf.processed_by = u.id AND rf.created_at >= ${since}) AS refunds,
       (SELECT COALESCE(SUM(rf.amount), 0) FROM refunds rf WHERE rf.processed_by = u.id AND rf.created_at >= ${since}) AS refund_total
     ${staffJoin('billing')} ORDER BY verified DESC`
  );
  const [inventory] = await pool.query(
    `SELECT u.id, CONCAT(u.first_name, ' ', u.last_name) AS name, u.is_active,
       (SELECT COUNT(*) FROM stock_purchases sp WHERE sp.recorded_by = u.id AND sp.purchased_at >= ${since}) AS purchases,
       (SELECT COUNT(*) FROM stock_movements m WHERE m.user_id = u.id AND m.movement_type = 'wastage' AND m.created_at >= ${since}) AS wastage
     ${staffJoin('inventory')} ORDER BY purchases DESC`
  );

  const n = (v) => Number(v) || 0;
  const avg = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
  res.json({
    days,
    chefs: chefs.map((c) => ({ ...c, cooked: n(c.cooked), avg_prep: avg(c.avg_prep) })),
    waiters: waiters.map((w) => ({ ...w, handled: n(w.handled), completed: n(w.completed) })),
    riders: riders.map((r) => ({ ...r, delivered: n(r.delivered), on_time: n(r.on_time), failed: n(r.failed), avg_minutes: avg(r.avg_minutes) })),
    billing: billing.map((b) => ({ ...b, verified: n(b.verified), refunds: n(b.refunds), refund_total: n(b.refund_total) })),
    inventory: inventory.map((i) => ({ ...i, purchases: n(i.purchases), wastage: n(i.wastage) }))
  });
}));

// ===============================================================
// SALES REPORTS
// ===============================================================
router.get('/reports', asyncHandler(async (req, res) => {
  const today = await dbToday();
  let to = readDate(req.query.to) || today;
  let from = readDate(req.query.from) || addDays(to, -6);
  if (from > to) { const tmp = from; from = to; to = tmp; }
  if (addDays(from, 365) < to) throw new HttpError(400, 'Please choose a period of at most one year.');

  const done = "o.status IN ('served','delivered') AND DATE(o.completed_at) BETWEEN ? AND ?";
  const range = [from, to];

  const [tot] = await pool.query(
    `SELECT COUNT(*) AS completed, COALESCE(SUM(o.total), 0) AS revenue, COALESCE(SUM(o.subtotal), 0) AS subtotal,
            COALESCE(SUM(o.discount_amount), 0) AS discount, COALESCE(SUM(o.tax_amount), 0) AS tax, COALESCE(SUM(o.delivery_fee), 0) AS fees
     FROM orders o WHERE ${done}`, range
  );
  const [cnt] = await pool.query(
    `SELECT COUNT(*) AS placed, COALESCE(SUM(status = 'cancelled'), 0) AS cancelled, COALESCE(SUM(status = 'failed'), 0) AS failed
     FROM orders WHERE DATE(placed_at) BETWEEN ? AND ?`, range
  );
  const [ref] = await pool.query('SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM refunds WHERE DATE(created_at) BETWEEN ? AND ?', range);
  const [fb] = await pool.query(
    `SELECT COUNT(*) AS n, AVG((food_rating + service_rating + management_rating) / 3) AS avg FROM feedback WHERE DATE(created_at) BETWEEN ? AND ?`, range
  );

  const [dailyRows] = await pool.query(
    `SELECT DATE(o.completed_at) AS d, COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS revenue FROM orders o WHERE ${done} GROUP BY DATE(o.completed_at)`, range
  );
  const byDay = {};
  dailyRows.forEach((r) => { byDay[r.d] = r; });

  const [byType] = await pool.query(
    `SELECT o.order_type, COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS revenue FROM orders o WHERE ${done} GROUP BY o.order_type ORDER BY revenue DESC`, range
  );
  const [byMethod] = await pool.query(
    `SELECT p.method, COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS revenue
     FROM orders o JOIN payments p ON p.order_id = o.id WHERE ${done} GROUP BY p.method ORDER BY revenue DESC`, range
  );
  const [topItems] = await pool.query(
    `SELECT oi.item_name AS name, SUM(oi.quantity) AS qty, SUM(oi.subtotal) AS revenue
     FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${done}
     GROUP BY oi.item_name ORDER BY qty DESC LIMIT 10`, range
  );
  const [byCategory] = await pool.query(
    `SELECT c.name, SUM(oi.quantity) AS qty, SUM(oi.subtotal) AS revenue
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     JOIN food_items f ON f.id = oi.food_item_id JOIN categories c ON c.id = f.category_id
     WHERE ${done} GROUP BY c.id, c.name ORDER BY revenue DESC`, range
  );
  const [byHour] = await pool.query(
    `SELECT HOUR(o.placed_at) AS h, COUNT(*) AS n FROM orders o WHERE ${done} GROUP BY HOUR(o.placed_at) ORDER BY h`, range
  );

  const revenue = Number(tot[0].revenue);
  const completed = Number(tot[0].completed);
  res.json({
    from, to,
    completed, revenue,
    average_order: completed ? round2(revenue / completed) : 0,
    subtotal: Number(tot[0].subtotal), discount: Number(tot[0].discount), tax: Number(tot[0].tax), delivery_fees: Number(tot[0].fees),
    placed: Number(cnt[0].placed), cancelled: Number(cnt[0].cancelled), failed: Number(cnt[0].failed),
    refunded: Number(ref[0].total), refunds_count: Number(ref[0].n),
    feedback_count: Number(fb[0].n), feedback_avg: fb[0].avg === null ? 0 : Math.round(Number(fb[0].avg) * 10) / 10,
    daily: dateList(from, to).map((d) => ({ date: d, orders: byDay[d] ? Number(byDay[d].n) : 0, revenue: byDay[d] ? Number(byDay[d].revenue) : 0 })),
    by_type: byType.map((t) => ({ type: t.order_type, n: Number(t.n), revenue: Number(t.revenue) })),
    by_method: byMethod.map((m) => ({ method: m.method, n: Number(m.n), revenue: Number(m.revenue) })),
    top_items: topItems.map((i) => ({ name: i.name, qty: Number(i.qty), revenue: Number(i.revenue) })),
    by_category: byCategory.map((c) => ({ name: c.name, qty: Number(c.qty), revenue: Number(c.revenue) })),
    by_hour: byHour.map((h) => ({ hour: Number(h.h), n: Number(h.n) }))
  });
}));

// ===============================================================
// SYSTEM SETTINGS
// ===============================================================
const BOOL_SETTINGS = [
  'enforce_opening_hours', 'demo_payment_mode',
  'gateway_jazzcash', 'gateway_easypaisa', 'gateway_sadapay', 'gateway_bank', 'gateway_cod'
];
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function readTime(value, label, allow24) {
  const s = clean(value, 5);
  if (TIME_RE.test(s) || (allow24 && s === '24:00')) return s;
  throw new HttpError(400, `Please enter the ${label} like 09:00 (24-hour format).`);
}
const minutesOf = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

router.get('/settings', asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT setting_key, setting_value FROM settings');
  const settings = {};
  rows.forEach((r) => { settings[r.setting_key] = r.setting_value; });
  res.json({ settings });
}));

router.put('/settings', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const out = {};

  const name = clean(b.restaurant_name, 80);
  if (name.length < 2) throw new HttpError(400, 'Please enter the restaurant name.');
  out.restaurant_name = name;

  const phone = clean(b.restaurant_phone, 30);
  if (phone && !/^[0-9+\-\s()]{5,30}$/.test(phone)) throw new HttpError(400, 'Please enter a valid restaurant phone number.');
  out.restaurant_phone = phone;

  const address = clean(b.restaurant_address, 200);
  if (address.length < 5) throw new HttpError(400, 'Please enter the restaurant address.');
  out.restaurant_address = address;

  const open = readTime(b.open_time, 'opening time', false);
  const close = readTime(b.close_time, 'closing time', true);
  let closeMin = minutesOf(close);
  if (closeMin === 0) closeMin = 1440;
  if (closeMin <= minutesOf(open)) throw new HttpError(400, 'The closing time must be later than the opening time (use 24:00 for midnight).');
  out.open_time = open;
  out.close_time = close;

  out.weekend_discount_percent = String(round2(readNumber(b.weekend_discount_percent, 'weekend discount %', 0, 100)));
  out.tax_percent = String(round2(readNumber(b.tax_percent, 'tax %', 0, 50)));
  out.delivery_fee = String(round2(readNumber(b.delivery_fee, 'delivery fee', 0, 5000)));

  BOOL_SETTINGS.forEach((k) => { out[k] = bool(b[k]) ? '1' : '0'; });
  if (!['gateway_jazzcash', 'gateway_easypaisa', 'gateway_sadapay', 'gateway_bank', 'gateway_cod'].some((k) => out[k] === '1')) {
    throw new HttpError(400, 'At least one payment method must stay active.');
  }
  out.policy_text = clean(b.policy_text, 500);

  await pool.query(
    'INSERT INTO settings (setting_key, setting_value) VALUES ? ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
    [Object.entries(out)]
  );
  res.json({ message: 'Settings saved. They are active immediately on the website.' });
}));

module.exports = router;