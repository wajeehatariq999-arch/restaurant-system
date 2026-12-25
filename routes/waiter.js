// routes/waiter.js  (only the WAITER can use these)
const express = require('express');
const { pool } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/helpers');
const { clean } = require('../utils/validate');
const { notify } = require('../utils/orderService');
const { createWalkInOrder } = require('../utils/walkinService');

const router = express.Router();
router.use(authenticate, requireRole('waiter'));

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

// GET /api/waiter/orders   orders the waiter must watch or act on
router.get('/orders', asyncHandler(async (req, res) => {
  const [orders] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.notes, o.customer_name, o.placed_at, o.ready_at,
            o.waiter_id, t.table_number,
            CONCAT(ru.first_name, ' ', ru.last_name) AS rider_name, d.rider_id
     FROM orders o
     LEFT JOIN dining_tables t ON t.id = o.table_id
     LEFT JOIN deliveries d ON d.order_id = o.id
     LEFT JOIN users ru ON ru.id = d.rider_id
     WHERE (o.order_type IN ('dine_in','takeaway') AND o.status IN ('placed','accepted','preparing','ready'))
        OR (o.order_type = 'delivery' AND o.status = 'ready')
     ORDER BY o.placed_at ASC`
  );

  let itemMap = {};
  if (orders.length) {
    const [items] = await pool.query(
      'SELECT order_id, item_name, quantity FROM order_items WHERE order_id IN (?) ORDER BY id', [orders.map((o) => o.id)]
    );
    items.forEach((i) => { (itemMap[i.order_id] = itemMap[i.order_id] || []).push({ name: i.item_name, quantity: i.quantity }); });
  }

  const [served] = await pool.query(
    "SELECT COUNT(*) AS n FROM orders WHERE waiter_id = ? AND status = 'served' AND DATE(completed_at) = CURDATE()", [req.user.id]
  );

  res.json({
    served_today: Number(served[0].n),
    orders: orders.map((o) => ({
      id: o.id, order_number: o.order_number, order_type: o.order_type, status: o.status, notes: o.notes,
      customer_name: o.customer_name, placed_at: o.placed_at, ready_at: o.ready_at, table_number: o.table_number,
      rider_name: o.rider_id ? o.rider_name : null,
      handed_over: o.order_type === 'delivery' && o.waiter_id !== null,   // "waiter_id" is filled when handed to the rider
      items: itemMap[o.id] || []
    }))
  });
}));

// POST /api/waiter/orders/:id/serve   dine-in: serve at table / takeaway: give to customer
router.post('/orders/:id/serve', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query(
    "UPDATE orders SET status = 'served', waiter_id = ?, completed_at = NOW() WHERE id = ? AND status = 'ready' AND order_type IN ('dine_in','takeaway')",
    [req.user.id, id]
  );
  if (!r.affectedRows) throw new HttpError(409, 'This order is not ready yet, or it was already served.');

  const [o] = await pool.query('SELECT order_number, customer_id FROM orders WHERE id = ?', [id]);
  if (o[0].customer_id) {
    await notify(pool, { userId: o[0].customer_id, orderId: id, message: `Your order ${o[0].order_number} has been served. Enjoy! Please leave feedback from your dashboard.` });
  }
  res.json({ message: `${o[0].order_number} marked as served.` });
}));

// POST /api/waiter/orders/:id/handover   give a delivery order to the rider (order number must match)
router.post('/orders/:id/handover', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const typed = clean(req.body.order_number, 30).toUpperCase().replace(/\s/g, '');

  const [rows] = await pool.query(
    `SELECT o.order_number, o.status, o.waiter_id, d.rider_id
     FROM orders o JOIN deliveries d ON d.order_id = o.id WHERE o.id = ? AND o.order_type = 'delivery'`, [id]
  );
  if (!rows.length) throw new HttpError(404, 'Delivery order not found.');
  const o = rows[0];
  if (o.status !== 'ready') throw new HttpError(400, 'This order is not ready yet.');
  if (!o.rider_id) throw new HttpError(400, 'No rider is assigned to this order yet.');
  if (o.waiter_id !== null) throw new HttpError(409, 'This order was already handed over to the rider.');

  const shortForm = o.order_number.replace('ORD-', '');
  if (typed !== o.order_number && typed !== shortForm) {
    throw new HttpError(400, 'The order number does not match. Check the number on the bag and try again.');
  }

  const [r] = await pool.query("UPDATE orders SET waiter_id = ? WHERE id = ? AND status = 'ready' AND waiter_id IS NULL", [req.user.id, id]);
  if (!r.affectedRows) throw new HttpError(409, 'This order was already handed over.');
  await notify(pool, { userId: o.rider_id, orderId: id, message: `${o.order_number} was handed to you. Please confirm the pickup in your dashboard.` });
  res.json({ message: `${o.order_number} handed over to the rider.` });
}));

// GET /api/waiter/tables   all tables + today's reservations
router.get('/tables', asyncHandler(async (req, res) => {
  const [tables] = await pool.query(
    `SELECT t.id, t.table_number, t.capacity, t.status,
       (SELECT GROUP_CONCAT(o.order_number SEPARATOR ', ') FROM orders o
          WHERE o.table_id = t.id AND o.order_type = 'dine_in' AND o.status IN ('placed','accepted','preparing','ready')) AS active_orders,
       (SELECT GROUP_CONCAT(o.order_number SEPARATOR ', ') FROM orders o
          WHERE o.table_id = t.id AND o.order_type = 'dine_in' AND o.status = 'served' AND DATE(o.completed_at) = CURDATE()) AS served_orders
     FROM dining_tables t ORDER BY t.id`
  );
  const [reservations] = await pool.query(
    `SELECT r.id, r.reservation_time, r.guests, r.status, r.notes, t.table_number,
            CONCAT(u.first_name, ' ', u.last_name) AS customer_name, u.phone
     FROM reservations r
     JOIN dining_tables t ON t.id = r.table_id
     JOIN users u ON u.id = r.customer_id
     WHERE r.reservation_date = CURDATE() AND r.status IN ('pending','confirmed')
     ORDER BY r.reservation_time`
  );
  res.json({ tables, reservations });
}));

// POST /api/waiter/tables/:id/status   free / occupied / booked
router.post('/tables/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const status = clean(req.body.status, 10);
  if (!['free', 'occupied', 'booked'].includes(status)) throw new HttpError(400, 'Invalid table status.');

  if (status === 'free') {
    const [busy] = await pool.query(
      `SELECT COUNT(*) AS n FROM orders
       WHERE table_id = ? AND order_type = 'dine_in' AND status IN ('placed','accepted','preparing','ready')`, [id]
    );
    if (Number(busy[0].n) > 0) throw new HttpError(409, 'This table still has an order that has not been served yet.');
  }
  const [r] = await pool.query('UPDATE dining_tables SET status = ? WHERE id = ?', [status, id]);
  if (!r.affectedRows) throw new HttpError(404, 'Table not found.');
  res.json({ message: 'Table status updated.' });
}));

// POST /api/waiter/reservations/:id/seat   the reserved guests have arrived
router.post('/reservations/:id/seat', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    `SELECT id, table_id FROM reservations
     WHERE id = ? AND status IN ('pending','confirmed') AND reservation_date = CURDATE()`, [id]
  );
  if (!rows.length) throw new HttpError(404, 'This reservation is not active today.');
  await pool.query("UPDATE reservations SET status = 'completed' WHERE id = ?", [id]);
  await pool.query("UPDATE dining_tables SET status = 'occupied' WHERE id = ?", [rows[0].table_id]);
  res.json({ message: 'Guests seated. The table is now occupied.' });
}));

// POST /api/waiter/walkin-orders   waiter types an order for a customer in the restaurant
router.post('/walkin-orders', asyncHandler(async (req, res) => {
  const order = await createWalkInOrder(req.user, req.body || {});
  res.status(201).json({ message: `Order ${order.order_number} sent to the kitchen.`, order });
}));

module.exports = router;