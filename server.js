// server.js
// Starts the web server. Run with:  npm start
require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const { pool, testConnection } = require('./config/db');
const { authenticatePage, DASHBOARDS } = require('./middleware/auth');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is missing in your .env file. Add a long random text and restart.');
  process.exit(1);
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// ---------- security + body parsing ----------
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }   // OpenStreetMap map tiles need this
}));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

// ---------- public website files (html, css, js, images) ----------
app.use(express.static(path.join(__dirname, 'public')));

// ---------- health check (used to test the database connection) ----------
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected', time: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ status: 'error', database: 'not connected', detail: err.message });
  }
});

// ---------- API routes ----------
// Each file in routes/ is connected automatically if it exists.
// (Files for later phases do not exist yet, so they are skipped for now.)
const ROUTES = [
  ['auth', '/api/auth'],
  ['notifications', '/api/notifications'],
  ['menu', '/api/menu'],
  ['customer', '/api/customer'],
  ['chef', '/api/chef'],
  ['waiter', '/api/waiter'],
  ['rider', '/api/rider'],
  ['inventory', '/api/inventory'],
  ['billing', '/api/billing'],
  ['admin', '/api/admin']
];

ROUTES.forEach(([file, mountPath]) => {
  const filePath = path.join(__dirname, 'routes', file + '.js');
  if (fs.existsSync(filePath)) {
    app.use(mountPath, require(filePath));
    console.log(`  [ok]      ${mountPath}`);
  } else {
    console.log(`  [pending] ${mountPath}  (routes/${file}.js not created yet)`);
  }
});

// ---------- protected dashboards ----------
// /dashboard/chef shows views/chef.html, but ONLY to a logged-in chef.
// Anyone else is sent to the login page or to their own dashboard.
app.get('/dashboard/:role', authenticatePage, (req, res) => {
  const wanted = req.params.role;
  if (!DASHBOARDS[wanted]) return res.status(404).send('Page not found');
  if (req.user.role !== wanted) return res.redirect(DASHBOARDS[req.user.role]);

  const file = path.join(__dirname, 'views', wanted + '.html');
  if (!fs.existsSync(file)) {
    return res.send(
      `<h2 style="font-family:Arial">Logged in as <b>${wanted}</b>.</h2>` +
      `<p style="font-family:Arial">This dashboard will be created in a later phase (views/${wanted}.html).</p>` +
      `<p style="font-family:Arial"><a href="/">Back to start page</a></p>`
    );
  }
  res.sendFile(file);
});

// ---------- errors ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  const status = err.status || 500;
  const message = status < 500 ? err.message : 'Something went wrong on the server. Please try again.';
  if (req.originalUrl.startsWith('/api')) return res.status(status).json({ error: message });
  res.status(status).send(message);
});

// ---------- start ----------
(async () => {
  try {
    await testConnection();
    console.log('MySQL connected.');
  } catch (err) {
    console.error('\nCannot connect to MySQL:', err.message);
    if (err.code === 'ER_BAD_DB_ERROR') console.error('-> The database does not exist yet. Run:  npm run setup');
    if (err.code === 'ER_ACCESS_DENIED_ERROR') console.error('-> Check DB_USER and DB_PASSWORD in your .env file.');
    if (err.code === 'ECONNREFUSED') console.error('-> MySQL is not running. Start MySQL (or XAMPP) first.');
    process.exit(1);
  }
  app.listen(PORT, () => {
    console.log(`\nRestaurant system running at  http://localhost:${PORT}\n`);
  });
})();