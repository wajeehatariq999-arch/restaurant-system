// routes/notifications.js
const express = require('express');
const { pool } = require('../config/db');
const { authenticate } = require('../middleware/auth');
const { asyncHandler } = require('../utils/helpers');

const router = express.Router();
router.use(authenticate);

// GET /api/notifications  -> my latest notifications (personal ones + ones sent to my role)
router.get('/', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT id, order_id, message, is_read, created_at FROM notifications
     WHERE user_id = ? OR target_role = ?
     ORDER BY id DESC LIMIT 30`,
    [req.user.id, req.user.role]
  );
  const [cnt] = await pool.query(
    'SELECT COUNT(*) AS n FROM notifications WHERE (user_id = ? OR target_role = ?) AND is_read = 0',
    [req.user.id, req.user.role]
  );
  res.json({ unread: Number(cnt[0].n), notifications: rows });
}));

// POST /api/notifications/read-all
router.post('/read-all', asyncHandler(async (req, res) => {
  await pool.query('UPDATE notifications SET is_read = 1 WHERE (user_id = ? OR target_role = ?) AND is_read = 0', [req.user.id, req.user.role]);
  res.json({ message: 'All notifications marked as read.' });
}));

module.exports = router;