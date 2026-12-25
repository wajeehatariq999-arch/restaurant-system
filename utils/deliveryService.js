// utils/deliveryService.js
// Shared rider-assignment helpers (also used by the Admin in Phase 6).
const { notify } = require('./orderService');

// Gives a delivery to one specific rider
async function assignRider(db, orderId, riderId, orderNumber) {
  await db.query(
    "UPDATE deliveries SET rider_id = ?, status = 'assigned', assigned_at = NOW() WHERE order_id = ? AND status IN ('unassigned','assigned')",
    [riderId, orderId]
  );
  await notify(db, { userId: riderId, orderId, message: `New delivery assigned to you: ${orderNumber}.` });
}

// Finds the active rider with the fewest unfinished deliveries
async function pickLeastBusyRider(db) {
  const [rows] = await db.query(
    `SELECT u.id,
            (SELECT COUNT(*) FROM deliveries d
             WHERE d.rider_id = u.id AND d.status IN ('assigned','picked_up','on_the_way')) AS busy
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name = 'rider' AND u.is_active = 1 AND u.is_blocked = 0
     ORDER BY busy ASC, u.id ASC LIMIT 1`
  );
  return rows.length ? rows[0].id : null;
}

// Assigns a rider automatically. Returns the rider id, or null if nobody is available.
async function autoAssign(db, orderId, orderNumber) {
  const [cur] = await db.query('SELECT rider_id FROM deliveries WHERE order_id = ?', [orderId]);
  if (!cur.length) return null;                    // this order is not a delivery order
  if (cur[0].rider_id) return cur[0].rider_id;     // already has a rider
  const riderId = await pickLeastBusyRider(db);
  if (!riderId) return null;
  await assignRider(db, orderId, riderId, orderNumber);
  return riderId;
}

module.exports = { assignRider, pickLeastBusyRider, autoAssign };