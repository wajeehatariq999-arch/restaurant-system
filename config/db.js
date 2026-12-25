// config/db.js
// ---------------------------------------------------------------
// This is the ONLY file that connects to MySQL.
// All settings come from the .env file.
// Every route file imports "pool" from here to run queries.
// ---------------------------------------------------------------
require('dotenv').config();
const mysql = require('mysql2/promise');

const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'restaurant_db',
  // Needed for MySQL 8 login on your own computer (localhost)
  allowPublicKeyRetrieval: true
};

// A "pool" keeps several connections open and reuses them (fast and safe).
const pool = mysql.createPool({
  ...dbConfig,
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,      // dates come back as simple text like 2026-12-18 14:30:00
  decimalNumbers: true,   // DECIMAL columns (prices) come back as numbers, not text
  charset: 'utf8mb4_unicode_ci'
});

// Used when the server starts, to confirm MySQL is reachable.
async function testConnection() {
  const conn = await pool.getConnection();
  await conn.ping();
  conn.release();
}

// Runs several queries as ONE unit. If anything fails, everything is undone.
// Used for placing orders, payments, stock changes, etc.
async function withTransaction(work) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { pool, dbConfig, testConnection, withTransaction };