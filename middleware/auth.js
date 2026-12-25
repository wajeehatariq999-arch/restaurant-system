// middleware/auth.js
// Checks who is logged in and what they are allowed to do.
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');

const COOKIE_NAME = 'rms_token';

// Where each role goes after login
const DASHBOARDS = {
  customer: '/dashboard/customer',
  admin: '/dashboard/admin',
  chef: '/dashboard/chef',
  waiter: '/dashboard/waiter',
  rider: '/dashboard/rider',
  inventory: '/dashboard/inventory',
  billing: '/dashboard/billing'
};

function cookieOptions() {
  return {
    httpOnly: true,                              // JavaScript in the browser cannot read this cookie
    sameSite: 'lax',                             // helps against cross-site attacks
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000                   // 8 hours
  };
}

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '8h' });
}

// Reads the cookie, verifies it, and loads the user from the database.
// Returns null when nobody (valid) is logged in.
async function getUserFromRequest(req) {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (!token) return null;

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return null; // expired or tampered token
  }

  const [rows] = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.address,
            u.is_active, u.is_blocked, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?`,
    [payload.id]
  );
  const user = rows[0];
  // Re-checking the database means a blocked/deactivated user is locked out immediately
  if (!user || !user.is_active || user.is_blocked) return null;
  return user;
}

// For API routes: answers 401 (JSON) when not logged in
async function authenticate(req, res, next) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return res.status(401).json({ error: 'Please log in first.' });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// For HTML pages: redirects to the login page when not logged in
async function authenticatePage(req, res, next) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return res.redirect('/login.html?next=' + encodeURIComponent(req.originalUrl));
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// Use AFTER authenticate:  router.use(authenticate, requireRole('chef'))
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'You do not have permission to do this.' });
    }
    next();
  };
}

module.exports = {
  COOKIE_NAME, DASHBOARDS, cookieOptions, signToken,
  getUserFromRequest, authenticate, authenticatePage, requireRole
};