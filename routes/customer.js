// routes/customer.js
// Everything a logged-in CUSTOMER can do. Other roles get "403 no permission".
const express = require('express');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/helpers');
const { clean } = require('../utils/validate');
const { getSettings } = require('../utils/settings');
const { createOrder, cancelOrder, notify } = require('../utils/orderService');

const router = express.Router();
router.use(authenticate, requireRole('customer'));

const FOOD_IMG = '/assets/images/foods/';
const PLACEHOLDER = '/assets/images/placeholder.svg';

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

// "HH:MM" -> minutes after midnight
function toMinutes(text, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

// Builds a real Date from "2026-12-25" and "19:30". Returns null if invalid (like 2026-02-31).
function parseLocal(date, time) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  const t = /^(\d{2}):(\d{2})$/.exec(time || '');
  if (!d || !t) return null;
  const y = Number(d[1]), mo = Number(d[2]), da = Number(d[3]), h = Number(t[1]), mi = Number(t[2]);
  const dt = new Date(y, mo - 1, da, h, mi, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== da || h > 23 || mi > 59) return null;
  return dt;
}

// ---------------------------------------------------------------
// GET /api/customer/summary   numbers for the overview page
// ---------------------------------------------------------------
router.get('/summary', asyncHandler(async (req, res) => {
  const [o] = await pool.query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(status IN ('placed','accepted','preparing','ready','out_for_delivery')), 0) AS active,
            COALESCE(SUM(CASE WHEN status IN ('served','delivered') THEN total END), 0) AS spent
     FROM orders WHERE customer_id = ?`,
    [req.user.id]
  );
  const [r] = await pool.query(
    `SELECT COUNT(*) AS n FROM reservations
     WHERE customer_id = ? AND status IN ('pending','confirmed') AND TIMESTAMP(reservation_date, reservation_time) >= NOW()`,
    [req.user.id]
  );
  res.json({
    total_orders: Number(o[0].total),
    active_orders: Number(o[0].active),
    total_spent: Number(o[0].spent),
    upcoming_reservations: Number(r[0].n)
  });
}));

// GET /api/customer/tables   for choosing a table when ordering dine-in
router.get('/tables', asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT id, table_number, capacity, status FROM dining_tables ORDER BY id');
  res.json({ tables: rows });
}));

// ---------------------------------------------------------------
// ORDERS
// ---------------------------------------------------------------
// POST /api/customer/orders   place an order
router.post('/orders', asyncHandler(async (req, res) => {
  const order = await createOrder(req.user, req.body || {});
  res.status(201).json({ message: 'Order placed successfully.', order });
}));

// GET /api/customer/orders   my orders (newest first)
router.get('/orders', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.total, o.placed_at, o.estimated_minutes,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            (SELECT GROUP_CONCAT(CONCAT(oi.quantity, ' x ', oi.item_name) SEPARATOR ', ')
               FROM order_items oi WHERE oi.order_id = o.id) AS items_text,
            p.method AS payment_method, p.status AS payment_status
     FROM orders o LEFT JOIN payments p ON p.order_id = o.id
     WHERE o.customer_id = ?
     ORDER BY o.id DESC LIMIT 100`,
    [req.user.id]
  );
  res.json({ orders: rows });
}));

// GET /api/customer/orders/:id   one order with items, payment, rider and review
router.get('/orders/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [orders] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.subtotal, o.discount_percent, o.discount_amount,
            o.tax_amount, o.delivery_fee, o.total, o.customer_name, o.customer_phone, o.delivery_address,
            o.latitude, o.longitude, o.notes, o.estimated_minutes, o.cancel_reason,
            o.placed_at, o.accepted_at, o.ready_at, o.completed_at, t.table_number
     FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id
     WHERE o.id = ? AND o.customer_id = ?`,
    [id, req.user.id]
  );
  if (!orders.length) throw new HttpError(404, 'Order not found.');
  const order = orders[0];

  const [items] = await pool.query('SELECT item_name, quantity, unit_price, subtotal FROM order_items WHERE order_id = ?', [id]);
  const [pay] = await pool.query('SELECT method, status, amount, transaction_ref, payer_account, is_demo, paid_at FROM payments WHERE order_id = ?', [id]);
  const [inv] = await pool.query('SELECT invoice_number FROM invoices WHERE order_id = ?', [id]);
  const [del] = await pool.query(
    `SELECT d.status, d.allowed_minutes, d.latitude, d.longitude, d.location_updated_at,
            d.picked_at, d.delivered_at, d.failure_reason,
            CONCAT(u.first_name, ' ', u.last_name) AS rider_name, u.phone AS rider_phone
     FROM deliveries d LEFT JOIN users u ON u.id = d.rider_id WHERE d.order_id = ?`,
    [id]
  );
  const [fb] = await pool.query(
    'SELECT food_rating, service_rating, management_rating, comment, created_at FROM feedback WHERE order_id = ?', [id]
  );

  res.json({
    order,
    items,
    payment: pay[0] || null,
    invoice_number: inv[0] ? inv[0].invoice_number : null,
    delivery: del[0] || null,
    feedback: fb[0] || null,
    can_cancel: ['placed', 'accepted'].includes(order.status),
    can_review: ['served', 'delivered'].includes(order.status) && !fb.length
  });
}));

// POST /api/customer/orders/:id/cancel
router.post('/orders/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const reason = clean(req.body.reason, 200) || 'Cancelled by customer';
  const result = await cancelOrder(req.user.id, id, reason);
  res.json({ message: `Order ${result.order_number} has been cancelled.` });
}));

// POST /api/customer/orders/:id/reorder   gives back the cart items to order again
router.post('/orders/:id/reorder', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [own] = await pool.query('SELECT id FROM orders WHERE id = ? AND customer_id = ?', [id, req.user.id]);
  if (!own.length) throw new HttpError(404, 'Order not found.');

  const [rows] = await pool.query(
    `SELECT f.id, f.name, f.price, f.prep_minutes, f.image, f.is_available, f.stock_blocked, oi.quantity
     FROM order_items oi JOIN food_items f ON f.id = oi.food_item_id WHERE oi.order_id = ?`,
    [id]
  );
  const items = [];
  const skipped = [];
  rows.forEach((r) => {
    if (r.is_available && !r.stock_blocked) {
      items.push({
        id: r.id, name: r.name, price: r.price, prep_minutes: r.prep_minutes, qty: r.quantity,
        image_url: r.image ? FOOD_IMG + encodeURIComponent(r.image) : PLACEHOLDER
      });
    } else skipped.push(r.name);
  });
  res.json({ items, skipped });
}));

// POST /api/customer/orders/:id/feedback   (only after the order was received)
router.post('/orders/:id/feedback', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query('SELECT id, status, order_number FROM orders WHERE id = ? AND customer_id = ?', [id, req.user.id]);
  const order = rows[0];
  if (!order) throw new HttpError(404, 'Order not found.');
  if (!['served', 'delivered'].includes(order.status)) {
    throw new HttpError(400, 'You can give feedback only after you have received your order.');
  }

  const food = Number(req.body.food_rating);
  const service = Number(req.body.service_rating);
  const management = Number(req.body.management_rating);
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= 5;
  if (!ok(food) || !ok(service) || !ok(management)) throw new HttpError(400, 'Please give a star rating (1 to 5) for food, service and management.');
  const comment = clean(req.body.comment, 1000) || null;

  const [exists] = await pool.query('SELECT id FROM feedback WHERE order_id = ?', [id]);
  if (exists.length) throw new HttpError(409, 'You have already given feedback for this order.');

  await pool.query(
    'INSERT INTO feedback (order_id, customer_id, food_rating, service_rating, management_rating, comment) VALUES (?,?,?,?,?,?)',
    [id, req.user.id, food, service, management, comment]
  );
  await notify(pool, { role: 'admin', orderId: id, message: `New feedback for ${order.order_number}: food ${food}/5, service ${service}/5, management ${management}/5.` });
  res.status(201).json({ message: 'Thank you for your feedback!' });
}));

// ---------------------------------------------------------------
// RESERVATIONS
// ---------------------------------------------------------------
// GET /api/customer/reservations/availability?date=2026-12-25&time=19:30&guests=4
router.get('/reservations/availability', asyncHandler(async (req, res) => {
  const date = clean(req.query.date, 10);
  const time = clean(req.query.time, 5);
  const guests = Number(req.query.guests);
  if (!parseLocal(date, time)) throw new HttpError(400, 'Please choose a valid date and time.');
  if (!Number.isInteger(guests) || guests < 1 || guests > 12) throw new HttpError(400, 'Guests must be between 1 and 12.');

  const [tables] = await pool.query(
    `SELECT t.id, t.table_number, t.capacity,
       EXISTS (SELECT 1 FROM reservations r
               WHERE r.table_id = t.id AND r.reservation_date = ? AND r.status IN ('pending','confirmed')
                 AND ABS(TIME_TO_SEC(TIMEDIFF(r.reservation_time, ?))) < 7200) AS booked
     FROM dining_tables t ORDER BY t.id`,
    [date, time + ':00']
  );
  res.json({
    tables: tables.map((t) => {
      const tooSmall = t.capacity < guests;
      const booked = !!t.booked;
      return {
        id: t.id, table_number: t.table_number, capacity: t.capacity,
        available: !tooSmall && !booked,
        reason: booked ? 'Booked' : tooSmall ? 'Too small' : ''
      };
    })
  });
}));

// GET /api/customer/reservations   my reservations
router.get('/reservations', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT r.id, r.reservation_date, r.reservation_time, r.guests, r.status, r.notes,
            t.table_number, t.capacity
     FROM reservations r JOIN dining_tables t ON t.id = r.table_id
     WHERE r.customer_id = ?
     ORDER BY r.reservation_date DESC, r.reservation_time DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({ reservations: rows });
}));

// POST /api/customer/reservations   book a table
router.post('/reservations', asyncHandler(async (req, res) => {
  const date = clean(req.body.date, 10);
  const time = clean(req.body.time, 5);
  const guests = Number(req.body.guests);
  const tableId = Number(req.body.table_id);
  const notes = clean(req.body.notes, 255) || null;

  const when = parseLocal(date, time);
  if (!when) throw new HttpError(400, 'Please choose a valid date and time.');
  const now = new Date();
  if (when.getTime() < now.getTime() + 15 * 60000) throw new HttpError(400, 'Please choose a time at least 15 minutes from now.');
  if (when.getTime() > now.getTime() + 30 * 86400000) throw new HttpError(400, 'Reservations can be made up to 30 days ahead.');
  if (!Number.isInteger(guests) || guests < 1 || guests > 12) throw new HttpError(400, 'Guests must be between 1 and 12.');
  if (!Number.isInteger(tableId) || tableId < 1) throw new HttpError(400, 'Please select a table.');

  const settings = await getSettings();
  const open = toMinutes(settings.open_time, 540);
  let close = toMinutes(settings.close_time, 1440);
  if (close === 0) close = 1440;
  const start = when.getHours() * 60 + when.getMinutes();
  if (start < open || start > close - 60) throw new HttpError(400, 'Please choose a time inside our opening hours (at least one hour before closing).');

  const [mine] = await pool.query(
    `SELECT COUNT(*) AS n FROM reservations WHERE customer_id = ? AND status IN ('pending','confirmed') AND TIMESTAMP(reservation_date, reservation_time) >= NOW()`,
    [req.user.id]
  );
  if (Number(mine[0].n) >= 5) throw new HttpError(400, 'You already have 5 upcoming reservations. Please cancel one first.');

  const result = await withTransaction(async (conn) => {
    const [t] = await conn.query('SELECT id, table_number, capacity FROM dining_tables WHERE id = ? FOR UPDATE', [tableId]);
    if (!t.length) throw new HttpError(400, 'That table does not exist.');
    if (t[0].capacity < guests) throw new HttpError(400, `Table ${t[0].table_number} seats only ${t[0].capacity} people.`);

    const [clash] = await conn.query(
      `SELECT id FROM reservations
       WHERE table_id = ? AND reservation_date = ? AND status IN ('pending','confirmed')
         AND ABS(TIME_TO_SEC(TIMEDIFF(reservation_time, ?))) < 7200`,
      [tableId, date, time + ':00']
    );
    if (clash.length) throw new HttpError(409, 'Sorry, that table was just booked for this time. Please choose another table.');

    const [ins] = await conn.query(
      `INSERT INTO reservations (customer_id, table_id, reservation_date, reservation_time, guests, status, notes)
       VALUES (?,?,?,?,?,'confirmed',?)`,
      [req.user.id, tableId, date, time + ':00', guests, notes]
    );
    const text = `New reservation: table ${t[0].table_number}, ${date} at ${time}, ${guests} guests (${req.user.first_name} ${req.user.last_name}).`;
    await notify(conn, { role: 'waiter', message: text });
    await notify(conn, { role: 'admin', message: text });
    return { id: ins.insertId, table_number: t[0].table_number };
  });

  res.status(201).json({ message: `Table ${result.table_number} is booked for ${date} at ${time}.`, reservation: result });
}));

// POST /api/customer/reservations/:id/cancel
router.post('/reservations/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    `SELECT id, status, TIMESTAMP(reservation_date, reservation_time) AS at_time FROM reservations WHERE id = ? AND customer_id = ?`,
    [id, req.user.id]
  );
  if (!rows.length) throw new HttpError(404, 'Reservation not found.');
  if (!['pending', 'confirmed'].includes(rows[0].status)) throw new HttpError(400, 'This reservation cannot be cancelled.');
  await pool.query("UPDATE reservations SET status = 'cancelled' WHERE id = ?", [id]);
  res.json({ message: 'Reservation cancelled.' });
}));

// ---------------------------------------------------------------
// COMPLAINTS
// ---------------------------------------------------------------
router.get('/complaints', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT c.id, c.subject, c.message, c.status, c.admin_reply, c.created_at, o.order_number
     FROM complaints c LEFT JOIN orders o ON o.id = c.order_id
     WHERE c.customer_id = ? ORDER BY c.id DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({ complaints: rows });
}));

router.post('/complaints', asyncHandler(async (req, res) => {
  const subject = clean(req.body.subject, 150);
  const message = clean(req.body.message, 2000);
  if (subject.length < 3) throw new HttpError(400, 'Please enter a short subject.');
  if (message.length < 10) throw new HttpError(400, 'Please describe the problem (at least 10 characters).');

  let orderId = null;
  if (req.body.order_id) {
    orderId = Number(req.body.order_id);
    const [own] = await pool.query('SELECT id FROM orders WHERE id = ? AND customer_id = ?', [orderId, req.user.id]);
    if (!own.length) throw new HttpError(400, 'That order does not belong to your account.');
  }

  const [ins] = await pool.query(
    'INSERT INTO complaints (customer_id, order_id, subject, message) VALUES (?,?,?,?)',
    [req.user.id, orderId, subject, message]
  );
  await notify(pool, { role: 'admin', orderId, message: `New complaint from ${req.user.first_name} ${req.user.last_name}: ${subject}` });
  res.status(201).json({ message: 'Your complaint has been sent. The restaurant will review it soon.', id: ins.insertId });
}));

module.exports = router;