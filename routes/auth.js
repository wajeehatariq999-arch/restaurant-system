// routes/auth.js
// Register (customers only), login, logout, current user, profile, passwords.
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { pool } = require('../config/db');
const {
  COOKIE_NAME, DASHBOARDS, cookieOptions, signToken, getUserFromRequest, authenticate
} = require('../middleware/auth');
const { asyncHandler } = require('../utils/helpers');
const {
  clean, isEmail, normalizePhone, isPhone, isName, isStrongPassword
} = require('../utils/validate');

const router = express.Router();

// Slows down password-guessing attacks
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' }
});

function sendLogin(res, user) {
  res.cookie(COOKIE_NAME, signToken(user), cookieOptions());
  return res.json({
    message: 'Login successful.',
    user: { id: user.id, name: `${user.first_name} ${user.last_name}`, email: user.email, role: user.role },
    redirect: DASHBOARDS[user.role]
  });
}

// ---------------------------------------------------------------
// POST /api/auth/register   (public sign-up: ALWAYS creates a customer)
// ---------------------------------------------------------------
router.post('/register', authLimiter, asyncHandler(async (req, res) => {
  const first = clean(req.body.first_name, 50);
  const last = clean(req.body.last_name, 50);
  const email = clean(req.body.email, 120).toLowerCase();
  const phone = normalizePhone(clean(req.body.phone, 20));
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const accepted = req.body.accept_terms === true || req.body.accept_terms === 'true';

  const errors = [];
  if (!isName(first)) errors.push('Please enter a valid first name (letters only, 2-50 characters).');
  if (!isName(last)) errors.push('Please enter a valid last name (letters only, 2-50 characters).');
  if (!isEmail(email)) errors.push('Please enter a valid email address.');
  if (!isPhone(phone)) errors.push('Please enter a valid Pakistani mobile number, e.g. 03001234567.');
  if (!isStrongPassword(password)) errors.push('Password must be at least 8 characters and include a letter and a number.');
  if (!accepted) errors.push('You must accept the Privacy Policy, Terms and Conditions and Cookie Policy.');
  if (errors.length) return res.status(400).json({ error: errors[0], errors });

  const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  if (existing.length) return res.status(409).json({ error: 'An account with this email already exists.' });

  const hash = await bcrypt.hash(password, 10);
  const [result] = await pool.query(
    `INSERT INTO users (role_id, first_name, last_name, email, phone, password_hash, accepted_terms)
     VALUES ((SELECT id FROM roles WHERE name = 'customer'), ?, ?, ?, ?, ?, 1)`,
    [first, last, email, phone, hash]
  );

  // log the new customer in straight away
  return sendLogin(res, { id: result.insertId, first_name: first, last_name: last, email, role: 'customer' });
}));

// ---------------------------------------------------------------
// POST /api/auth/login   (all seven roles use this)
// Optional "portal" = customer | staff | admin (the login-page selector)
// ---------------------------------------------------------------
router.post('/login', authLimiter, asyncHandler(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const portal = clean(req.body.portal, 20);

  if (!isEmail(email) || !password) {
    return res.status(400).json({ error: 'Please enter your email and password.' });
  }

  const [rows] = await pool.query(
    `SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = ? LIMIT 1`,
    [email]
  );
  const user = rows[0];
  const passwordOk = user ? await bcrypt.compare(password, user.password_hash) : false;
  if (!passwordOk) return res.status(401).json({ error: 'Invalid email or password.' });

  if (!user.is_active) return res.status(403).json({ error: 'This account is deactivated. Please contact the admin.' });
  if (user.is_blocked) return res.status(403).json({ error: 'This account has been blocked. Please contact the restaurant.' });

  // Make sure the chosen login type matches the account
  if (portal) {
    const matches =
      (portal === 'customer' && user.role === 'customer') ||
      (portal === 'admin' && user.role === 'admin') ||
      (portal === 'staff' && !['customer', 'admin'].includes(user.role));
    if (!matches) return res.status(403).json({ error: 'This account does not belong to the selected login type.' });
  }

  await pool.query('UPDATE users SET last_login = NOW() WHERE id = ?', [user.id]);
  return sendLogin(res, user);
}));

// ---------------------------------------------------------------
// POST /api/auth/logout
// ---------------------------------------------------------------
router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  res.json({ message: 'Logged out.' });
});

// ---------------------------------------------------------------
// GET /api/auth/me   (who am I?  returns { user: null } if nobody is logged in)
// ---------------------------------------------------------------
router.get('/me', asyncHandler(async (req, res) => {
  const user = await getUserFromRequest(req);
  if (!user) return res.json({ user: null });
  res.json({
    user: {
      id: user.id, first_name: user.first_name, last_name: user.last_name,
      name: `${user.first_name} ${user.last_name}`, email: user.email,
      phone: user.phone, address: user.address, role: user.role
    },
    dashboard: DASHBOARDS[user.role]
  });
}));

// ---------------------------------------------------------------
// PUT /api/auth/profile   (any logged-in user edits own details)
// ---------------------------------------------------------------
router.put('/profile', authenticate, asyncHandler(async (req, res) => {
  const first = clean(req.body.first_name, 50);
  const last = clean(req.body.last_name, 50);
  const phone = normalizePhone(clean(req.body.phone, 20));
  const address = clean(req.body.address, 255);

  if (!isName(first) || !isName(last)) return res.status(400).json({ error: 'Please enter a valid first and last name.' });
  if (!isPhone(phone)) return res.status(400).json({ error: 'Please enter a valid mobile number, e.g. 03001234567.' });

  await pool.query(
    'UPDATE users SET first_name = ?, last_name = ?, phone = ?, address = ? WHERE id = ?',
    [first, last, phone, address || null, req.user.id]
  );
  res.json({ message: 'Profile updated.' });
}));

// ---------------------------------------------------------------
// POST /api/auth/change-password   (logged-in users)
// ---------------------------------------------------------------
router.post('/change-password', authenticate, authLimiter, asyncHandler(async (req, res) => {
  const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
  const next = typeof req.body.new_password === 'string' ? req.body.new_password : '';

  if (!isStrongPassword(next)) {
    return res.status(400).json({ error: 'New password must be at least 8 characters and include a letter and a number.' });
  }
  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(current, rows[0].password_hash))) {
    return res.status(400).json({ error: 'Your current password is not correct.' });
  }
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(next, 10), req.user.id]);
  res.json({ message: 'Password changed successfully.' });
}));

// ---------------------------------------------------------------
// POST /api/auth/forgot-password   (DEMO version, customers only)
// A real system would email a reset link. Email sending is not set up in this
// student project, so the customer proves identity with email + registered phone.
// Staff passwords can only be reset by the admin.
// ---------------------------------------------------------------
router.post('/forgot-password', authLimiter, asyncHandler(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const phone = normalizePhone(clean(req.body.phone, 20));
  const newPassword = typeof req.body.new_password === 'string' ? req.body.new_password : '';

  if (!isEmail(email) || !isPhone(phone)) return res.status(400).json({ error: 'Enter your email and registered phone number.' });
  if (!isStrongPassword(newPassword)) {
    return res.status(400).json({ error: 'New password must be at least 8 characters and include a letter and a number.' });
  }

  const [rows] = await pool.query(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.email = ? AND u.phone = ? AND r.name = 'customer'`,
    [email, phone]
  );
  if (!rows.length) return res.status(404).json({ error: 'No customer account matches that email and phone number.' });

  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(newPassword, 10), rows[0].id]);
  res.json({ message: 'Password reset. You can now log in with your new password.' });
}));

module.exports = router;