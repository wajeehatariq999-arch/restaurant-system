// database/setup.js
// Run with:  npm run setup
// 1) creates the database  2) creates all tables (schema.sql)  3) adds demo data (seed.js)
// WARNING: running it again deletes everything and starts fresh.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { seed, DEMO_PASSWORD, DEMO_USERS } = require('./seed');

async function main() {
  const dbName = process.env.DB_NAME || 'restaurant_db';
  if (!/^[A-Za-z0-9_]+$/.test(dbName)) {
    throw new Error('DB_NAME in .env may only contain letters, numbers and underscores.');
  }

  console.log('Connecting to MySQL...');
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
    dateStrings: true,
    decimalNumbers: true,
    allowPublicKeyRetrieval: true     // needed for MySQL 8 on localhost
  });

  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await conn.query(`USE \`${dbName}\``);
  console.log(`Database "${dbName}" is ready.`);

  // Read schema.sql, but remove its CREATE DATABASE / USE lines (we already did that with your DB_NAME)
  let sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  sql = sql.replace(/^\s*(CREATE DATABASE|USE)\b[^;\n]*;/gim, '');
  await conn.query(sql);
  console.log('Tables created.');

  await seed(conn);
  console.log('Demo data added.');

  const count = async (table) => (await conn.query(`SELECT COUNT(*) AS n FROM ${table}`))[0][0].n;
  console.log('\n---------------- SUMMARY ----------------');
  for (const t of ['users', 'categories', 'food_items', 'ingredients', 'recipe_items', 'dining_tables', 'orders', 'feedback']) {
    console.log(`${t.padEnd(15)} : ${await count(t)} rows`);
  }
  console.log('\nDemo accounts (password for all: ' + DEMO_PASSWORD + ')');
  DEMO_USERS.forEach((u) => console.log(`  ${u.role.padEnd(10)} ${u.email}`));
  console.log('\nSetup finished. Now run:  npm start');

  await conn.end();
}

main().catch((err) => {
  console.error('\nSETUP FAILED:', err.message);
  if (err.code === 'ER_ACCESS_DENIED_ERROR') console.error('-> Wrong DB_USER or DB_PASSWORD in your .env file.');
  if (err.code === 'ECONNREFUSED') console.error('-> MySQL is not running. Start MySQL (or XAMPP) first.');
  process.exit(1);
});