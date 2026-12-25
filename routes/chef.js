// routes/chef.js  (only the CHEF can use these)
const express = require('express');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/helpers');
const { clean } = require('../utils/validate');
const { notify } = require('../utils/orderService');
const { autoAssign } = require('../utils/deliveryService');

const router = express.Router();
router.use(authenticate, requireRole('chef'));

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

// { orderId: [ {name, quantity, instructions}, ... ] }
async function itemsFor(orderIds) {
  if (!orderIds.length) return {};
  const [rows] = await pool.query(
    'SELECT order_id, item_name, quantity, instructions FROM order_items WHERE order_id IN (?) ORDER BY id', [orderIds]
  );
  const map = {};
  rows.forEach((r) => {
    (map[r.order_id] = map[r.order_id] || []).push({ name: r.item_name, quantity: r.quantity, instructions: r.instructions });
  });
  return map;
}

// GET /api/chef/orders   the kitchen board
router.get('/orders', asyncHandler(async (req, res) => {
  const [orders] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.notes, o.estimated_minutes, o.placed_at,
            o.accepted_at, o.ready_at, t.table_number
     FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id
     WHERE o.status IN ('placed','accepted','preparing','ready')
     ORDER BY o.placed_at ASC`
  );
  const items = await itemsFor(orders.map((o) => o.id));
  const [cooked] = await pool.query(
    'SELECT COUNT(*) AS n FROM orders WHERE chef_id = ? AND ready_at IS NOT NULL AND DATE(ready_at) = CURDATE()', [req.user.id]
  );
  res.json({
    orders: orders.map((o) => ({ ...o, items: items[o.id] || [] })),
    cooked_today: Number(cooked[0].n)
  });
}));

// POST /api/chef/orders/:id/accept     placed -> accepted
router.post('/orders/:id/accept', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      "UPDATE orders SET status = 'accepted', chef_id = ?, accepted_at = NOW() WHERE id = ? AND status = 'placed'", [req.user.id, id]
    );
    if (!r.affectedRows) throw new HttpError(409, 'This order was already accepted or has been cancelled.');
    const [o] = await conn.query('SELECT order_number, customer_id FROM orders WHERE id = ?', [id]);
    if (o[0].customer_id) await notify(conn, { userId: o[0].customer_id, orderId: id, message: `Your order ${o[0].order_number} was accepted by the kitchen.` });
    return o[0];
  });
  res.json({ message: `Order ${order.order_number} accepted.` });
}));

// POST /api/chef/orders/:id/start      accepted -> preparing
router.post('/orders/:id/start', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      "UPDATE orders SET status = 'preparing', chef_id = ? WHERE id = ? AND status = 'accepted'", [req.user.id, id]
    );
    if (!r.affectedRows) throw new HttpError(409, 'This order cannot be started (it may have been cancelled).');
    const [o] = await conn.query('SELECT order_number, customer_id FROM orders WHERE id = ?', [id]);
    if (o[0].customer_id) await notify(conn, { userId: o[0].customer_id, orderId: id, message: `Your order ${o[0].order_number} is being prepared.` });
    return o[0];
  });
  res.json({ message: `Started cooking ${order.order_number}.` });
}));

// POST /api/chef/orders/:id/ready      preparing -> ready   (notifies the waiter)
router.post('/orders/:id/ready', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const result = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      "UPDATE orders SET status = 'ready', ready_at = NOW(), chef_id = ? WHERE id = ? AND status = 'preparing'", [req.user.id, id]
    );
    if (!r.affectedRows) throw new HttpError(409, 'This order is not in the "Preparing" stage.');

    const [rows] = await conn.query(
      `SELECT o.order_number, o.order_type, o.customer_id, t.table_number
       FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id WHERE o.id = ?`, [id]
    );
    const o = rows[0];
    let customerMsg = `Your order ${o.order_number} is ready.`;

    if (o.order_type === 'dine_in') {
      await notify(conn, { role: 'waiter', orderId: id, message: `${o.order_number} is ready to serve at table ${o.table_number || '?'}.` });
      customerMsg = `Your order ${o.order_number} is ready and will be served at your table.`;
    } else if (o.order_type === 'takeaway') {
      await notify(conn, { role: 'waiter', orderId: id, message: `${o.order_number} (takeaway) is ready at the counter.` });
      customerMsg = `Your takeaway order ${o.order_number} is ready for pickup.`;
    } else {
      const riderId = await autoAssign(conn, id, o.order_number);
      if (riderId) {
        await notify(conn, { role: 'waiter', orderId: id, message: `${o.order_number} is ready. Hand it over to the delivery rider.` });
        await notify(conn, { userId: riderId, orderId: id, message: `${o.order_number} is ready. Go to the counter to collect it.` });
      } else {
        await notify(conn, { role: 'waiter', orderId: id, message: `${o.order_number} is ready for delivery but no rider is assigned yet.` });
        await notify(conn, { role: 'admin', orderId: id, message: `No rider is available for ${o.order_number}. Please assign one.` });
      }
      customerMsg = `Your order ${o.order_number} is ready. The rider will collect it shortly.`;
    }
    if (o.customer_id) await notify(conn, { userId: o.customer_id, orderId: id, message: customerMsg });
    return o;
  });
  res.json({ message: `${result.order_number} marked as ready. The waiter has been notified.` });
}));

// GET /api/chef/lookups   dishes and ingredients for the "report a problem" form
router.get('/lookups', asyncHandler(async (req, res) => {
  const [foods] = await pool.query('SELECT id, name, is_available FROM food_items ORDER BY name');
  const [ingredients] = await pool.query('SELECT id, name, unit, quantity FROM ingredients ORDER BY name');
  res.json({ foods, ingredients });
}));

// POST /api/chef/report-item   a dish cannot be cooked: hide it from the menu
router.post('/report-item', asyncHandler(async (req, res) => {
  const foodId = Number(req.body.food_item_id);
  const reason = clean(req.body.reason, 200);
  if (!Number.isInteger(foodId) || foodId < 1) throw new HttpError(400, 'Please choose a dish.');
  const [f] = await pool.query('SELECT name FROM food_items WHERE id = ?', [foodId]);
  if (!f.length) throw new HttpError(404, 'Dish not found.');

  await pool.query('UPDATE food_items SET is_available = 0 WHERE id = ?', [foodId]);
  const text = `Chef ${req.user.first_name} marked "${f[0].name}" as unavailable${reason ? ': ' + reason : '.'}`;
  await notify(pool, { role: 'admin', message: text });
  await notify(pool, { role: 'inventory', message: text });
  res.json({ message: `"${f[0].name}" is now hidden from the menu. The admin can switch it back on.` });
}));

// POST /api/chef/report-shortage   an ingredient is running out
router.post('/report-shortage', asyncHandler(async (req, res) => {
  const ingId = Number(req.body.ingredient_id);
  const note = clean(req.body.note, 200);
  if (!Number.isInteger(ingId) || ingId < 1) throw new HttpError(400, 'Please choose an ingredient.');
  const [i] = await pool.query('SELECT name, unit, quantity FROM ingredients WHERE id = ?', [ingId]);
  if (!i.length) throw new HttpError(404, 'Ingredient not found.');

  const text = `Chef ${req.user.first_name} reports a shortage of ${i[0].name} (system shows ${i[0].quantity} ${i[0].unit})${note ? ': ' + note : '.'}`;
  await notify(pool, { role: 'inventory', message: text });
  await notify(pool, { role: 'admin', message: text });
  res.json({ message: 'The inventory manager has been informed.' });
}));

// GET /api/chef/history   orders this chef has finished cooking
router.get('/history', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.placed_at, o.ready_at, t.table_number,
            (SELECT GROUP_CONCAT(CONCAT(oi.quantity, ' x ', oi.item_name) SEPARATOR ', ')
               FROM order_items oi WHERE oi.order_id = o.id) AS items_text
     FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id
     WHERE o.chef_id = ? AND o.status IN ('ready','out_for_delivery','served','delivered','failed')
     ORDER BY o.id DESC LIMIT 40`,
    [req.user.id]
  );
  res.json({ orders: rows });
}));

module.exports = router;