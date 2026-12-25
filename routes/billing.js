// routes/billing.js  (only BILLING STAFF can use these)
const express = require('express');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError, round2 } = require('../utils/helpers');
const { clean } = require('../utils/validate');
const { notify, ONLINE_METHODS } = require('../utils/orderService');

const router = express.Router();
router.use(authenticate, requireRole('billing'));

const IN_PROGRESS = ['placed', 'accepted', 'preparing', 'ready', 'out_for_delivery'];
const ALL_METHODS = ['jazzcash', 'easypaisa', 'sadapay', 'bank', 'cod', 'cash'];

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

// One row = one payment together with its order
const PAY_SELECT = `
  SELECT p.id AS payment_id, p.order_id, p.method, p.amount, p.status AS payment_status, p.transaction_ref,
         p.payer_account, p.is_demo, p.paid_at, p.verified_at,
         o.order_number, o.order_type, o.status AS order_status, o.customer_name, o.placed_at, t.table_number,
         (SELECT GROUP_CONCAT(CONCAT(oi.quantity, ' x ', oi.item_name) SEPARATOR ', ')
            FROM order_items oi WHERE oi.order_id = o.id) AS items_text
  FROM payments p
  JOIN orders o ON o.id = p.order_id
  LEFT JOIN dining_tables t ON t.id = o.table_id`;

// Locks one payment row so two billing staff cannot change it at the same moment
async function lockPayment(conn, orderId) {
  const [rows] = await conn.query(
    `SELECT p.id, p.method, p.status, p.amount, p.verified_at,
            o.order_number, o.status AS order_status, o.customer_id
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.order_id = ? FOR UPDATE`, [orderId]
  );
  if (!rows.length) throw new HttpError(404, 'Payment not found.');
  return rows[0];
}

// Counts of everything that still needs billing attention
async function outstanding(db = pool) {
  const [r] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.method = 'cash' AND p.status = 'pending' AND o.status NOT IN ('cancelled','failed')) AS cash_waiting,
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.method IN (?) AND p.status = 'paid' AND p.verified_at IS NULL AND o.status NOT IN ('cancelled','failed')) AS online_to_verify,
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.method IN (?) AND p.status = 'failed' AND o.status NOT IN ('cancelled','failed')) AS failed_online,
       (SELECT COUNT(*) FROM deliveries d JOIN payments p ON p.order_id = d.order_id
          WHERE d.status = 'delivered' AND d.cash_handed_over = 0 AND p.method = 'cod' AND p.status = 'pending') AS rider_cash_count,
       (SELECT COALESCE(SUM(d.cash_collected), 0) FROM deliveries d JOIN payments p ON p.order_id = d.order_id
          WHERE d.status = 'delivered' AND d.cash_handed_over = 0 AND p.method = 'cod' AND p.status = 'pending') AS rider_cash_total,
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.status = 'paid' AND o.status IN ('cancelled','failed')) AS refunds_needed,
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.status = 'pending' AND o.status IN ('cancelled','failed')) AS to_close,
       (SELECT COUNT(*) FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.method = 'cod' AND p.status = 'pending' AND o.status NOT IN ('cancelled','failed','delivered')) AS cod_in_transit`,
    [ONLINE_METHODS, ONLINE_METHODS]
  );
  const x = r[0];
  return {
    cash_waiting: Number(x.cash_waiting),
    online_to_verify: Number(x.online_to_verify),
    failed_online: Number(x.failed_online),
    rider_cash_count: Number(x.rider_cash_count),
    rider_cash_total: Number(x.rider_cash_total),
    refunds_needed: Number(x.refunds_needed),
    to_close: Number(x.to_close),
    cod_in_transit: Number(x.cod_in_transit)
  };
}

// ---------------------------------------------------------------
// GET /api/billing/summary   numbers for the overview page
// ---------------------------------------------------------------
router.get('/summary', asyncHandler(async (req, res) => {
  const [today] = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS collected, COUNT(*) AS n
     FROM payments WHERE status IN ('paid','refunded') AND DATE(paid_at) = CURDATE()`
  );
  const [ref] = await pool.query(
    'SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM refunds WHERE DATE(created_at) = CURDATE()'
  );
  const [byMethod] = await pool.query(
    `SELECT method, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total
     FROM payments WHERE status IN ('paid','refunded') AND DATE(paid_at) = CURDATE()
     GROUP BY method ORDER BY total DESC`
  );
  res.json({
    collected_today: Number(today[0].collected),
    payments_today: Number(today[0].n),
    refunds_today: Number(ref[0].total),
    refunds_today_count: Number(ref[0].n),
    by_method: byMethod.map((m) => ({ method: m.method, n: Number(m.n), total: Number(m.total) })),
    outstanding: await outstanding()
  });
}));

// ---------------------------------------------------------------
// GET /api/billing/pending   payments that need an action
// ---------------------------------------------------------------
router.get('/pending', asyncHandler(async (req, res) => {
  const [cash] = await pool.query(
    PAY_SELECT + ` WHERE p.method = 'cash' AND p.status = 'pending' AND o.status NOT IN ('cancelled','failed') ORDER BY o.placed_at`
  );
  const [online] = await pool.query(
    PAY_SELECT + ` WHERE p.method IN (?) AND p.status = 'paid' AND p.verified_at IS NULL AND o.status NOT IN ('cancelled','failed') ORDER BY o.placed_at`,
    [ONLINE_METHODS]
  );
  const [failed] = await pool.query(
    PAY_SELECT + ` WHERE p.method IN (?) AND p.status = 'failed' AND o.status NOT IN ('cancelled','failed') ORDER BY o.placed_at`,
    [ONLINE_METHODS]
  );
  res.json({ cash, online, failed_online: failed });
}));

// ---------------------------------------------------------------
// POST /api/billing/payments/:orderId/cash   record a cash payment
// (also used when an online payment failed and the customer pays cash instead)
// ---------------------------------------------------------------
router.post('/payments/:orderId/cash', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const received = Number(req.body.received);

  const result = await withTransaction(async (conn) => {
    const p = await lockPayment(conn, orderId);
    if (['cancelled', 'failed'].includes(p.order_status)) throw new HttpError(400, 'This order was cancelled or failed. Use the Refunds page instead.');
    const normalCash = p.method === 'cash' && p.status === 'pending';
    const instead = p.status === 'failed' && ONLINE_METHODS.includes(p.method);
    if (!normalCash && !instead) throw new HttpError(409, 'This payment does not need a cash payment.');
    if (!Number.isFinite(received) || received < p.amount - 0.001) {
      throw new HttpError(400, `The cash received is less than the bill (Rs. ${p.amount}).`);
    }
    if (received > 10000000) throw new HttpError(400, 'That amount is too large.');

    await conn.query(
      `UPDATE payments SET method = 'cash', status = 'paid', paid_at = NOW(), verified_by = ?, verified_at = NOW(),
         transaction_ref = ?, payer_account = NULL, is_demo = 0 WHERE id = ?`,
      [req.user.id, 'CASH-' + p.order_number, p.id]
    );
    if (p.customer_id) await notify(conn, { userId: p.customer_id, orderId, message: `Payment of Rs. ${p.amount} received for ${p.order_number}. Thank you!` });
    return { order_number: p.order_number, amount: p.amount, change: round2(received - p.amount) };
  });

  res.json({
    message: `Cash payment recorded for ${result.order_number}.` + (result.change > 0 ? ` Return Rs. ${result.change} change.` : ''),
    ...result
  });
}));

// ---------------------------------------------------------------
// POST /api/billing/payments/:orderId/verify   online payment was received
// ---------------------------------------------------------------
router.post('/payments/:orderId/verify', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const number = await withTransaction(async (conn) => {
    const p = await lockPayment(conn, orderId);
    if (!ONLINE_METHODS.includes(p.method) || p.status !== 'paid' || p.verified_at) {
      throw new HttpError(409, 'This payment is not waiting for verification.');
    }
    if (['cancelled', 'failed'].includes(p.order_status)) throw new HttpError(400, 'This order was cancelled. Use the Refunds page.');
    await conn.query('UPDATE payments SET verified_by = ?, verified_at = NOW() WHERE id = ?', [req.user.id, p.id]);
    return p.order_number;
  });
  res.json({ message: `Payment for ${number} verified.` });
}));

// ---------------------------------------------------------------
// POST /api/billing/payments/:orderId/reject   online payment was NOT received
// ---------------------------------------------------------------
router.post('/payments/:orderId/reject', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const reason = clean(req.body.reason, 150);
  if (reason.length < 3) throw new HttpError(400, 'Please give a reason.');

  const number = await withTransaction(async (conn) => {
    const p = await lockPayment(conn, orderId);
    if (!ONLINE_METHODS.includes(p.method) || p.status !== 'paid' || p.verified_at) {
      throw new HttpError(409, 'This payment is not waiting for verification.');
    }
    if (['cancelled', 'failed'].includes(p.order_status)) throw new HttpError(400, 'This order was cancelled. Use the Refunds page.');
    await conn.query("UPDATE payments SET status = 'failed' WHERE id = ?", [p.id]);
    await notify(conn, { role: 'admin', orderId, message: `Online payment for ${p.order_number} was rejected by billing: ${reason}. Decide whether to cancel the order or collect cash.` });
    if (p.customer_id) await notify(conn, { userId: p.customer_id, orderId, message: `We could not confirm your online payment for ${p.order_number}. Please contact the restaurant.` });
    return p.order_number;
  });
  res.json({ message: `Payment for ${number} rejected. The admin has been informed.` });
}));

// ---------------------------------------------------------------
// POST /api/billing/payments/:orderId/close   unpaid payment of a cancelled/failed order
// ---------------------------------------------------------------
router.post('/payments/:orderId/close', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const number = await withTransaction(async (conn) => {
    const p = await lockPayment(conn, orderId);
    if (p.status !== 'pending' || !['cancelled', 'failed'].includes(p.order_status)) {
      throw new HttpError(409, 'Only an unpaid payment of a cancelled or failed order can be closed.');
    }
    await conn.query("UPDATE payments SET status = 'failed' WHERE id = ?", [p.id]);
    return p.order_number;
  });
  res.json({ message: `Payment of ${number} closed (nothing was collected).` });
}));

// ---------------------------------------------------------------
// RIDER CASH (cash on delivery collected by riders)
// ---------------------------------------------------------------
const RIDER_ROW = `
  SELECT d.order_id, d.rider_id, d.cash_collected, d.delivered_at,
         o.order_number, o.total, o.customer_name,
         p.id AS payment_id,
         CONCAT(u.first_name, ' ', u.last_name) AS rider_name
  FROM deliveries d
  JOIN orders o ON o.id = d.order_id
  JOIN payments p ON p.order_id = d.order_id
  LEFT JOIN users u ON u.id = d.rider_id
  WHERE d.status = 'delivered' AND d.cash_handed_over = 0 AND p.method = 'cod' AND p.status = 'pending'`;

// Saves "billing received this cash from the rider"
async function receiveRiderCash(conn, row, amount, user) {
  await conn.query('UPDATE deliveries SET cash_handed_over = 1, handed_over_at = NOW() WHERE order_id = ?', [row.order_id]);
  await conn.query(
    "UPDATE payments SET status = 'paid', paid_at = NOW(), verified_by = ?, verified_at = NOW(), transaction_ref = ?, is_demo = 0 WHERE id = ?",
    [user.id, 'COD-RCV-' + amount, row.payment_id]
  );
  if (row.rider_id) {
    await notify(conn, { userId: row.rider_id, orderId: row.order_id, message: `Billing received Rs. ${amount} from you for ${row.order_number}. Thank you.` });
  }
  if (Math.abs(amount - row.total) > 0.009 || Math.abs(amount - row.cash_collected) > 0.009) {
    await notify(conn, {
      role: 'admin', orderId: row.order_id,
      message: `Cash mismatch on ${row.order_number}: bill Rs. ${row.total}, rider ${row.rider_name || ''} reported Rs. ${row.cash_collected}, billing received Rs. ${amount}.`
    });
  }
}

// GET /api/billing/rider-cash
router.get('/rider-cash', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(RIDER_ROW + ' ORDER BY d.rider_id, d.delivered_at');
  const [done] = await pool.query(
    `SELECT o.order_number, d.cash_collected, d.handed_over_at, CONCAT(u.first_name, ' ', u.last_name) AS rider_name
     FROM deliveries d JOIN orders o ON o.id = d.order_id LEFT JOIN users u ON u.id = d.rider_id
     WHERE d.cash_handed_over = 1 AND d.cash_collected > 0 AND DATE(d.handed_over_at) = CURDATE()
     ORDER BY d.handed_over_at DESC LIMIT 40`
  );
  res.json({ pending: rows, received_today: done });
}));

// POST /api/billing/rider-cash/:orderId/receive   { amount }
router.post('/rider-cash/:orderId/receive', asyncHandler(async (req, res) => {
  const orderId = parseId(req.params.orderId);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) throw new HttpError(400, 'Please enter the cash amount you received.');
  const amt = round2(amount);

  const number = await withTransaction(async (conn) => {
    const [rows] = await conn.query(RIDER_ROW + ' AND d.order_id = ? FOR UPDATE', [orderId]);
    if (!rows.length) throw new HttpError(404, 'This cash was already received or is not a cash on delivery order.');
    await receiveRiderCash(conn, rows[0], amt, req.user);
    return rows[0].order_number;
  });
  res.json({ message: `Cash for ${number} received (Rs. ${amt}).` });
}));

// POST /api/billing/rider-cash/rider/:riderId/receive-all   take everything this rider declared
router.post('/rider-cash/rider/:riderId/receive-all', asyncHandler(async (req, res) => {
  const riderId = parseId(req.params.riderId);
  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query(RIDER_ROW + ' AND d.rider_id = ? FOR UPDATE', [riderId]);
    if (!rows.length) throw new HttpError(404, 'This rider has no cash waiting.');
    let total = 0;
    for (const row of rows) {
      const amt = round2(row.cash_collected);
      await receiveRiderCash(conn, row, amt, req.user);
      total = round2(total + amt);
    }
    return { count: rows.length, total };
  });
  res.json({ message: `Received Rs. ${result.total} for ${result.count} order(s).` });
}));

// ---------------------------------------------------------------
// REFUNDS
// ---------------------------------------------------------------
// GET /api/billing/refunds
router.get('/refunds', asyncHandler(async (req, res) => {
  const [refund] = await pool.query(PAY_SELECT + " WHERE p.status = 'paid' AND o.status IN ('cancelled','failed') ORDER BY o.id DESC");
  const [close] = await pool.query(PAY_SELECT + " WHERE p.status = 'pending' AND o.status IN ('cancelled','failed') ORDER BY o.id DESC");
  const [history] = await pool.query(
    `SELECT r.id, r.amount, r.reason, r.created_at, o.order_number, o.customer_name, p.method,
            CONCAT(u.first_name, ' ', u.last_name) AS processed_by_name
     FROM refunds r
     JOIN orders o ON o.id = r.order_id
     JOIN payments p ON p.id = r.payment_id
     LEFT JOIN users u ON u.id = r.processed_by
     ORDER BY r.id DESC LIMIT 50`
  );
  res.json({ refund, close, history });
}));

// POST /api/billing/refunds   { order_id, reason, authorized_by }
router.post('/refunds', asyncHandler(async (req, res) => {
  const orderId = Number(req.body.order_id);
  if (!Number.isInteger(orderId) || orderId < 1) throw new HttpError(400, 'Invalid order.');
  const reason = clean(req.body.reason, 150);
  const authorizedBy = clean(req.body.authorized_by, 80);
  if (reason.length < 5) throw new HttpError(400, 'Please give a reason for the refund (at least 5 letters).');

  const result = await withTransaction(async (conn) => {
    const p = await lockPayment(conn, orderId);
    if (p.status === 'refunded') throw new HttpError(409, 'This payment was already refunded.');
    if (p.status !== 'paid') throw new HttpError(400, 'Only a paid payment can be refunded.');
    if (IN_PROGRESS.includes(p.order_status)) {
      throw new HttpError(400, 'This order is still in progress. It can be refunded after it is cancelled or completed.');
    }
    const inactive = ['cancelled', 'failed'].includes(p.order_status);
    if (!inactive && authorizedBy.length < 3) {
      throw new HttpError(400, 'This order was already delivered or served. Please enter who authorised the refund (admin name or complaint number).');
    }
    const fullReason = (reason + (authorizedBy ? ` (authorised by ${authorizedBy})` : '')).slice(0, 255);

    await conn.query('INSERT INTO refunds (payment_id, order_id, amount, reason, processed_by) VALUES (?,?,?,?,?)',
      [p.id, orderId, p.amount, fullReason, req.user.id]);
    await conn.query("UPDATE payments SET status = 'refunded' WHERE id = ?", [p.id]);

    if (p.customer_id) await notify(conn, { userId: p.customer_id, orderId, message: `A refund of Rs. ${p.amount} was processed for ${p.order_number}.` });
    if (!inactive) await notify(conn, { role: 'admin', orderId, message: `Refund of Rs. ${p.amount} processed for ${p.order_number} by billing. ${fullReason}` });
    return { order_number: p.order_number, amount: p.amount, method: p.method };
  });
  res.json({ message: `Refund of Rs. ${result.amount} processed for ${result.order_number}.`, refund: result });
}));

// ---------------------------------------------------------------
// BILLS AND PAYMENT HISTORY
// ---------------------------------------------------------------
// GET /api/billing/payments?q=&from=&to=&method=&status=
router.get('/payments', asyncHandler(async (req, res) => {
  const where = [];
  const params = [];

  const q = clean(req.query.q, 50);
  if (q) {
    where.push('(o.order_number LIKE ? OR o.customer_name LIKE ? OR i.invoice_number LIKE ?)');
    const like = '%' + q + '%';
    params.push(like, like, like);
  }
  const from = readDate(req.query.from);
  const to = readDate(req.query.to);
  if (from) { where.push('DATE(o.placed_at) >= ?'); params.push(from); }
  if (to) { where.push('DATE(o.placed_at) <= ?'); params.push(to); }
  const method = clean(req.query.method, 20);
  if (ALL_METHODS.includes(method)) { where.push('p.method = ?'); params.push(method); }
  const status = clean(req.query.status, 20);
  if (['pending', 'paid', 'failed', 'refunded'].includes(status)) { where.push('p.status = ?'); params.push(status); }

  const [rows] = await pool.query(
    `SELECT o.id AS order_id, o.order_number, o.order_type, o.status AS order_status, o.customer_name, o.placed_at,
            p.method, p.amount, p.status AS payment_status, p.paid_at, p.verified_at, p.is_demo,
            i.invoice_number, i.print_count
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     LEFT JOIN invoices i ON i.order_id = o.id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY o.id DESC LIMIT 200`,
    params
  );
  res.json({ payments: rows });
}));

// GET /api/billing/bills/:orderId   everything needed to show / print a bill
router.get('/bills/:orderId', asyncHandler(async (req, res) => {
  const id = parseId(req.params.orderId);
  const [orders] = await pool.query(
    `SELECT o.id, o.order_number, o.order_type, o.status, o.subtotal, o.discount_percent, o.discount_amount,
            o.tax_amount, o.delivery_fee, o.total, o.customer_name, o.customer_phone, o.delivery_address,
            o.notes, o.placed_at, o.completed_at, t.table_number
     FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id WHERE o.id = ?`, [id]
  );
  if (!orders.length) throw new HttpError(404, 'Order not found.');

  const [items] = await pool.query('SELECT item_name, quantity, unit_price, subtotal FROM order_items WHERE order_id = ?', [id]);
  const [pay] = await pool.query(
    `SELECT p.method, p.status, p.amount, p.transaction_ref, p.payer_account, p.is_demo, p.paid_at, p.verified_at,
            CONCAT(v.first_name, ' ', v.last_name) AS verified_by_name
     FROM payments p LEFT JOIN users v ON v.id = p.verified_by WHERE p.order_id = ?`, [id]
  );
  const [inv] = await pool.query('SELECT invoice_number, print_count, created_at FROM invoices WHERE order_id = ?', [id]);
  const [ref] = await pool.query('SELECT amount, reason, created_at FROM refunds WHERE order_id = ? ORDER BY id DESC LIMIT 1', [id]);

  res.json({
    order: orders[0], items,
    payment: pay[0] || null,
    invoice: inv[0] || null,
    refund: ref[0] || null,
    can_refund: !!pay[0] && pay[0].status === 'paid' && !IN_PROGRESS.includes(orders[0].status)
  });
}));

// POST /api/billing/bills/:orderId/printed   counts a printed receipt
router.post('/bills/:orderId/printed', asyncHandler(async (req, res) => {
  const id = parseId(req.params.orderId);
  await pool.query(
    'UPDATE invoices SET print_count = print_count + 1, generated_by = COALESCE(generated_by, ?) WHERE order_id = ?',
    [req.user.id, id]
  );
  res.json({ message: 'Receipt printed.' });
}));

// ---------------------------------------------------------------
// GET /api/billing/report?date=2026-12-19   daily sales report
// ---------------------------------------------------------------
router.get('/report', asyncHandler(async (req, res) => {
  let date = readDate(req.query.date);
  if (!date) {
    const [d] = await pool.query('SELECT CURDATE() AS d');
    date = d[0].d;
  }

  const [byMethod] = await pool.query(
    `SELECT method, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total
     FROM payments WHERE status IN ('paid','refunded') AND DATE(paid_at) = ?
     GROUP BY method ORDER BY total DESC`, [date]
  );
  const [parts] = await pool.query(
    `SELECT COALESCE(SUM(o.subtotal), 0) AS subtotal, COALESCE(SUM(o.discount_amount), 0) AS discount,
            COALESCE(SUM(o.tax_amount), 0) AS tax, COALESCE(SUM(o.delivery_fee), 0) AS delivery_fee,
            COALESCE(SUM(p.amount), 0) AS collected, COUNT(*) AS payments
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.status IN ('paid','refunded') AND DATE(p.paid_at) = ?`, [date]
  );
  const [refunds] = await pool.query(
    'SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM refunds WHERE DATE(created_at) = ?', [date]
  );
  const [orders] = await pool.query(
    `SELECT COUNT(*) AS placed, COALESCE(SUM(status = 'cancelled'), 0) AS cancelled, COALESCE(SUM(status = 'failed'), 0) AS failed
     FROM orders WHERE DATE(placed_at) = ?`, [date]
  );
  const [rider] = await pool.query(
    `SELECT COALESCE(SUM(cash_collected), 0) AS total, COUNT(*) AS n FROM deliveries
     WHERE cash_handed_over = 1 AND cash_collected > 0 AND DATE(handed_over_at) = ?`, [date]
  );
  const [transactions] = await pool.query(
    `SELECT o.order_number, o.customer_name, o.order_type, p.method, p.amount, p.status, p.paid_at, p.verified_at
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.status IN ('paid','refunded') AND DATE(p.paid_at) = ?
     ORDER BY p.paid_at`, [date]
  );

  const collected = Number(parts[0].collected);
  const refunded = Number(refunds[0].total);
  res.json({
    date,
    collected, refunded, net: round2(collected - refunded),
    payments: Number(parts[0].payments),
    refunds_count: Number(refunds[0].n),
    subtotal: Number(parts[0].subtotal), discount: Number(parts[0].discount),
    tax: Number(parts[0].tax), delivery_fee: Number(parts[0].delivery_fee),
    orders_placed: Number(orders[0].placed), orders_cancelled: Number(orders[0].cancelled), orders_failed: Number(orders[0].failed),
    rider_cash_received: Number(rider[0].total), rider_cash_orders: Number(rider[0].n),
    by_method: byMethod.map((m) => ({ method: m.method, n: Number(m.n), total: Number(m.total) })),
    transactions,
    outstanding: await outstanding()
  });
}));

module.exports = router;