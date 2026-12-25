// routes/rider.js  (only the DELIVERY RIDER can use these)
const express = require('express');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError, round2 } = require('../utils/helpers');
const { clean } = require('../utils/validate');
const { notify } = require('../utils/orderService');

const router = express.Router();
router.use(authenticate, requireRole('rider'));

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

const DELIVERY_SELECT = `
  SELECT o.id, o.order_number, o.status AS order_status, o.customer_name, o.customer_phone,
         o.delivery_address, o.latitude, o.longitude, o.notes, o.total, o.placed_at, o.waiter_id,
         d.status AS delivery_status, d.allowed_minutes,
         p.method AS payment_method, p.status AS payment_status,
         (SELECT GROUP_CONCAT(CONCAT(oi.quantity, ' x ', oi.item_name) SEPARATOR ', ')
            FROM order_items oi WHERE oi.order_id = o.id) AS items_text
  FROM deliveries d
  JOIN orders o ON o.id = d.order_id
  LEFT JOIN payments p ON p.order_id = o.id`;

// GET /api/rider/orders   my active deliveries + deliveries I can accept + my numbers
router.get('/orders', asyncHandler(async (req, res) => {
  const [mine] = await pool.query(
    DELIVERY_SELECT + ` WHERE d.rider_id = ? AND d.status IN ('assigned','picked_up','on_the_way')
                          AND o.status NOT IN ('cancelled','failed','delivered')
                        ORDER BY o.placed_at ASC`,
    [req.user.id]
  );
  const [available] = await pool.query(
    DELIVERY_SELECT + ` WHERE d.rider_id IS NULL AND d.status = 'unassigned' AND o.status IN ('accepted','preparing','ready')
                        ORDER BY o.placed_at ASC`
  );
  const [sum] = await pool.query(
    `SELECT COALESCE(SUM(d.status = 'delivered' AND DATE(d.delivered_at) = CURDATE()), 0) AS delivered_today,
            COALESCE(SUM(CASE WHEN d.status = 'delivered' AND d.cash_handed_over = 0 THEN d.cash_collected ELSE 0 END), 0) AS cash_to_hand_over
     FROM deliveries d WHERE d.rider_id = ?`, [req.user.id]
  );

  res.json({
    mine: mine.map((r) => {
      const { waiter_id, ...rest } = r;
      return { ...rest, handed_over: waiter_id !== null };    // waiter_id is filled when the waiter hands the food over
    }),
    // riders see only the area of an order they have not accepted yet (privacy)
    available: available.map((r) => ({
      id: r.id, order_number: r.order_number, order_status: r.order_status,
      delivery_address: r.delivery_address, total: r.total, placed_at: r.placed_at, items_text: r.items_text
    })),
    summary: {
      delivered_today: Number(sum[0].delivered_today),
      cash_to_hand_over: Number(sum[0].cash_to_hand_over),
      active: mine.length
    }
  });
}));

// POST /api/rider/orders/:id/claim   accept an unassigned delivery
router.post('/orders/:id/claim', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query(
    `UPDATE deliveries d JOIN orders o ON o.id = d.order_id
     SET d.rider_id = ?, d.status = 'assigned', d.assigned_at = NOW()
     WHERE d.order_id = ? AND d.rider_id IS NULL AND d.status = 'unassigned' AND o.status IN ('accepted','preparing','ready')`,
    [req.user.id, id]
  );
  if (!r.affectedRows) throw new HttpError(409, 'Sorry, this delivery was already taken or is no longer available.');
  res.json({ message: 'Delivery accepted. It now appears in "My deliveries".' });
}));

// POST /api/rider/orders/:id/arrived   tell the waiter "I am at the counter"
router.post('/orders/:id/arrived', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    `SELECT o.order_number FROM deliveries d JOIN orders o ON o.id = d.order_id
     WHERE d.order_id = ? AND d.rider_id = ? AND d.status = 'assigned' AND o.status = 'ready'`, [id, req.user.id]
  );
  if (!rows.length) throw new HttpError(400, 'This order is not ready for collection yet.');
  await notify(pool, { role: 'waiter', orderId: id, message: `Rider ${req.user.first_name} ${req.user.last_name} has arrived to collect ${rows[0].order_number}.` });
  res.json({ message: 'The waiter has been told that you are here.' });
}));

// POST /api/rider/orders/:id/pickup   confirm that the food was received from the waiter
router.post('/orders/:id/pickup', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT d.status AS dstatus, o.status AS ostatus, o.waiter_id, o.order_number, o.customer_id
       FROM deliveries d JOIN orders o ON o.id = d.order_id
       WHERE d.order_id = ? AND d.rider_id = ? FOR UPDATE`, [id, req.user.id]
    );
    if (!rows.length) throw new HttpError(404, 'Delivery not found.');
    const o = rows[0];
    if (o.dstatus !== 'assigned') throw new HttpError(409, 'You have already picked up this order.');
    if (o.ostatus !== 'ready') throw new HttpError(400, 'The kitchen has not finished this order yet.');
    if (o.waiter_id === null) throw new HttpError(400, 'The waiter has not handed this order over yet. Please wait at the counter.');

    await conn.query("UPDATE deliveries SET status = 'picked_up', picked_at = NOW() WHERE order_id = ?", [id]);
    await conn.query("UPDATE orders SET status = 'out_for_delivery' WHERE id = ?", [id]);
    if (o.customer_id) await notify(conn, { userId: o.customer_id, orderId: id, message: `Your order ${o.order_number} is out for delivery. Track your rider live from your dashboard.` });
    return o;
  });
  res.json({ message: `Pickup confirmed for ${order.order_number}.` });
}));

// POST /api/rider/orders/:id/ontheway
router.post('/orders/:id/ontheway', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query(
    "UPDATE deliveries SET status = 'on_the_way' WHERE order_id = ? AND rider_id = ? AND status = 'picked_up'", [id, req.user.id]
  );
  if (!r.affectedRows) throw new HttpError(409, 'Confirm the pickup first.');
  res.json({ message: 'Status updated: on the way.' });
}));

// POST /api/rider/location   live location (saved on all my active deliveries)
router.post('/location', asyncHandler(async (req, res) => {
  const lat = Number(req.body.latitude);
  const lng = Number(req.body.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new HttpError(400, 'Invalid location.');
  }
  const [r] = await pool.query(
    `UPDATE deliveries SET latitude = ?, longitude = ?, location_updated_at = NOW()
     WHERE rider_id = ? AND status IN ('picked_up','on_the_way')`, [lat, lng, req.user.id]
  );
  res.json({ updated: r.affectedRows });
}));

// POST /api/rider/orders/:id/deliver   mark delivered (+ cash collected for cash on delivery)
router.post('/orders/:id/deliver', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT d.status AS dstatus, o.order_number, o.customer_id, o.total, p.method, p.status AS pstatus
       FROM deliveries d JOIN orders o ON o.id = d.order_id LEFT JOIN payments p ON p.order_id = o.id
       WHERE d.order_id = ? AND d.rider_id = ? FOR UPDATE`, [id, req.user.id]
    );
    if (!rows.length) throw new HttpError(404, 'Delivery not found.');
    const o = rows[0];
    if (!['picked_up', 'on_the_way'].includes(o.dstatus)) throw new HttpError(400, 'Confirm the pickup before marking the order as delivered.');

    const isCod = o.method === 'cod' && o.pstatus === 'pending';
    let cash = 0;
    if (isCod) {
      cash = Number(req.body.cash_collected);
      if (!Number.isFinite(cash) || cash < 0 || cash > 1000000) throw new HttpError(400, 'Please enter the cash amount you collected from the customer.');
      cash = round2(cash);
    }

    await conn.query("UPDATE deliveries SET status = 'delivered', delivered_at = NOW(), cash_collected = ? WHERE order_id = ?", [cash, id]);
    await conn.query("UPDATE orders SET status = 'delivered', completed_at = NOW() WHERE id = ?", [id]);

    if (o.customer_id) await notify(conn, { userId: o.customer_id, orderId: id, message: `Your order ${o.order_number} was delivered. Enjoy! Please leave feedback from your dashboard.` });
    if (isCod) {
      await notify(conn, { role: 'billing', orderId: id, message: `${o.order_number}: rider ${req.user.first_name} collected Rs. ${cash} cash on delivery (bill Rs. ${o.total}). Cash must be handed over today.` });
      if (Math.abs(cash - o.total) > 0.009) {
        await notify(conn, { role: 'admin', orderId: id, message: `Cash mismatch on ${o.order_number}: bill Rs. ${o.total}, rider collected Rs. ${cash}.` });
      }
    }
    return { order_number: o.order_number, isCod, cash };
  });
  res.json({ message: `${result.order_number} delivered.` + (result.isCod ? ` Remember to hand Rs. ${result.cash} to the billing staff today.` : '') });
}));

// POST /api/rider/orders/:id/fail   report a failed delivery
router.post('/orders/:id/fail', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const reason = clean(req.body.reason, 250);
  if (reason.length < 3) throw new HttpError(400, 'Please give a reason for the failed delivery.');

  const order = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT d.status AS dstatus, o.order_number, o.customer_id
       FROM deliveries d JOIN orders o ON o.id = d.order_id
       WHERE d.order_id = ? AND d.rider_id = ? FOR UPDATE`, [id, req.user.id]
    );
    if (!rows.length) throw new HttpError(404, 'Delivery not found.');
    if (!['picked_up', 'on_the_way'].includes(rows[0].dstatus)) throw new HttpError(400, 'You can report a failure only after picking up the order.');

    await conn.query("UPDATE deliveries SET status = 'failed', failure_reason = ? WHERE order_id = ?", [reason, id]);
    await conn.query("UPDATE orders SET status = 'failed', completed_at = NOW() WHERE id = ?", [id]);
    await notify(conn, { role: 'admin', orderId: id, message: `Failed delivery ${rows[0].order_number}: ${reason}. Please review the rider's report.` });
    await notify(conn, { role: 'billing', orderId: id, message: `Failed delivery ${rows[0].order_number}. Check whether a refund is needed.` });
    if (rows[0].customer_id) await notify(conn, { userId: rows[0].customer_id, orderId: id, message: `We could not deliver ${rows[0].order_number}. Please contact the restaurant.` });
    return rows[0];
  });
  res.json({ message: `Failed delivery reported for ${order.order_number}. The admin has been informed.` });
}));

// GET /api/rider/history
router.get('/history', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT o.order_number, o.total, o.delivery_address, d.status, d.delivered_at, d.failure_reason,
            d.cash_collected, d.cash_handed_over, p.method AS payment_method
     FROM deliveries d JOIN orders o ON o.id = d.order_id LEFT JOIN payments p ON p.order_id = o.id
     WHERE d.rider_id = ? AND d.status IN ('delivered','failed')
     ORDER BY d.id DESC LIMIT 40`, [req.user.id]
  );
  res.json({ deliveries: rows });
}));

module.exports = router;