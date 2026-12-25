// routes/inventory.js  (only the INVENTORY MANAGER can use these)
const express = require('express');
const { pool, withTransaction } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, HttpError, round2 } = require('../utils/helpers');
const { clean, isEmail } = require('../utils/validate');
const { notify, refreshStockBlocks } = require('../utils/orderService');

const router = express.Router();
router.use(authenticate, requireRole('inventory'));

const UNITS = ['kg', 'g', 'L', 'ml', 'pcs', 'dozen', 'pack'];
const STATUS_SQL = "CASE WHEN i.quantity <= 0 THEN 'out' WHEN i.quantity <= i.reorder_level THEN 'low' ELSE 'ok' END";
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

// Reads a quantity typed by the user (checks it is a sensible number)
function readQty(value, label, allowZero) {
  if (value === '' || value === null || value === undefined) throw new HttpError(400, `Please enter the ${label}.`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) throw new HttpError(400, `Please enter a valid ${label}.`);
  if (!allowZero && n <= 0) throw new HttpError(400, `The ${label} must be more than zero.`);
  return r3(n);
}

// "" -> null, "2026-12-31" -> "2026-12-31", anything else -> error
function readOptionalDate(value) {
  if (value === '' || value === null || value === undefined) return null;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  if (!d || d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    throw new HttpError(400, 'Please enter a valid expiry date.');
  }
  return s;
}

async function checkSupplier(db, value) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid supplier.');
  const [r] = await db.query('SELECT id FROM suppliers WHERE id = ?', [id]);
  if (!r.length) throw new HttpError(400, 'That supplier does not exist.');
  return id;
}

// Sends alerts when stock falls to the reorder level or to zero
async function lowAlert(conn, ing, before, after) {
  if (before > ing.reorder_level && after <= ing.reorder_level) {
    await notify(conn, { role: 'inventory', message: `Low stock: ${ing.name} is down to ${after} ${ing.unit} (reorder level ${ing.reorder_level}).` });
  }
  if (before > 0 && after <= 0) {
    await notify(conn, { role: 'admin', message: `${ing.name} is out of stock. Dishes that need it are hidden from the menu.` });
  }
}

async function lockIngredient(conn, id) {
  const [rows] = await conn.query('SELECT id, name, unit, quantity, reorder_level FROM ingredients WHERE id = ? FOR UPDATE', [id]);
  if (!rows.length) throw new HttpError(404, 'Ingredient not found.');
  return rows[0];
}

// ---------------------------------------------------------------
// GET /api/inventory/summary
// ---------------------------------------------------------------
router.get('/summary', asyncHandler(async (req, res) => {
  const [c] = await pool.query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(quantity > 0 AND quantity <= reorder_level), 0) AS low,
            COALESCE(SUM(quantity <= 0), 0) AS out_count,
            COALESCE(SUM(expiry_date IS NOT NULL AND expiry_date < CURDATE()), 0) AS expired,
            COALESCE(SUM(expiry_date IS NOT NULL AND expiry_date >= CURDATE() AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)), 0) AS expiring
     FROM ingredients`
  );
  const [alerts] = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity, i.reorder_level, ${STATUS_SQL} AS stock_status, s.name AS supplier_name
     FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.quantity <= i.reorder_level
     ORDER BY (i.quantity <= 0) DESC, i.name`
  );
  const [expiring] = await pool.query(
    `SELECT id, name, unit, quantity, expiry_date, DATEDIFF(expiry_date, CURDATE()) AS days
     FROM ingredients
     WHERE expiry_date IS NOT NULL AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)
     ORDER BY expiry_date LIMIT 10`
  );
  const [blocked] = await pool.query(
    `SELECT f.id, f.name,
            (SELECT GROUP_CONCAT(i.name SEPARATOR ', ') FROM recipe_items r JOIN ingredients i ON i.id = r.ingredient_id
               WHERE r.food_item_id = f.id AND i.quantity < r.quantity_needed) AS missing
     FROM food_items f WHERE f.stock_blocked = 1 ORDER BY f.name`
  );
  const [month] = await pool.query(
    `SELECT
       (SELECT COALESCE(SUM(quantity * unit_cost), 0) FROM stock_purchases WHERE purchased_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')) AS spend,
       (SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'wastage' AND created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')) AS waste_count`
  );
  res.json({
    total: Number(c[0].total), low: Number(c[0].low), out: Number(c[0].out_count),
    expired: Number(c[0].expired), expiring: Number(c[0].expiring),
    alerts, expiring_list: expiring, blocked_dishes: blocked,
    month_spend: round2(Number(month[0].spend)), month_waste_count: Number(month[0].waste_count)
  });
}));

// ---------------------------------------------------------------
// INGREDIENTS
// ---------------------------------------------------------------
router.get('/ingredients', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity, i.reorder_level, i.supplier_id, i.expiry_date, i.updated_at,
            s.name AS supplier_name, ${STATUS_SQL} AS stock_status,
            (SELECT COUNT(*) FROM recipe_items r WHERE r.ingredient_id = i.id) AS dishes_count,
            CASE WHEN i.expiry_date IS NULL THEN NULL ELSE DATEDIFF(i.expiry_date, CURDATE()) END AS days_to_expiry
     FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
     ORDER BY i.name`
  );
  res.json({ ingredients: rows, units: UNITS });
}));

// One ingredient with its dishes and recent history
router.get('/ingredients/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity, i.reorder_level, i.expiry_date, s.name AS supplier_name, ${STATUS_SQL} AS stock_status
     FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.id = ?`, [id]
  );
  if (!rows.length) throw new HttpError(404, 'Ingredient not found.');
  const [dishes] = await pool.query(
    `SELECT f.name, r.quantity_needed, f.is_available, f.stock_blocked
     FROM recipe_items r JOIN food_items f ON f.id = r.food_item_id WHERE r.ingredient_id = ? ORDER BY f.name`, [id]
  );
  const [moves] = await pool.query(
    `SELECT m.movement_type, m.quantity_change, m.note, m.created_at, CONCAT(u.first_name, ' ', u.last_name) AS user_name
     FROM stock_movements m LEFT JOIN users u ON u.id = m.user_id
     WHERE m.ingredient_id = ? ORDER BY m.id DESC LIMIT 25`, [id]
  );
  res.json({ ingredient: rows[0], dishes, movements: moves });
}));

router.post('/ingredients', asyncHandler(async (req, res) => {
  const name = clean(req.body.name, 100);
  const unit = clean(req.body.unit, 10);
  if (name.length < 2) throw new HttpError(400, 'Please enter the ingredient name.');
  if (!UNITS.includes(unit)) throw new HttpError(400, 'Please choose a unit.');
  const quantity = readQty(req.body.quantity, 'opening quantity', true);
  const reorder = readQty(req.body.reorder_level, 'reorder level', true);
  const supplierId = await checkSupplier(pool, req.body.supplier_id);
  const expiry = readOptionalDate(req.body.expiry_date);

  const [dup] = await pool.query('SELECT id FROM ingredients WHERE name = ?', [name]);
  if (dup.length) throw new HttpError(409, 'An ingredient with this name already exists.');

  const id = await withTransaction(async (conn) => {
    const [ins] = await conn.query(
      'INSERT INTO ingredients (name, unit, quantity, reorder_level, supplier_id, expiry_date) VALUES (?,?,?,?,?,?)',
      [name, unit, quantity, reorder, supplierId, expiry]
    );
    if (quantity > 0) {
      await conn.query(
        "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, user_id) VALUES (?, 'adjustment', ?, 'Opening stock', ?)",
        [ins.insertId, quantity, req.user.id]
      );
    }
    return ins.insertId;
  });
  res.status(201).json({ message: `${name} added.`, id });
}));

router.put('/ingredients/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const name = clean(req.body.name, 100);
  const unit = clean(req.body.unit, 10);
  if (name.length < 2) throw new HttpError(400, 'Please enter the ingredient name.');
  if (!UNITS.includes(unit)) throw new HttpError(400, 'Please choose a unit.');
  const reorder = readQty(req.body.reorder_level, 'reorder level', true);
  const supplierId = await checkSupplier(pool, req.body.supplier_id);
  const expiry = readOptionalDate(req.body.expiry_date);

  const [cur] = await pool.query(
    'SELECT unit, (SELECT COUNT(*) FROM recipe_items r WHERE r.ingredient_id = ingredients.id) AS dishes FROM ingredients WHERE id = ?', [id]
  );
  if (!cur.length) throw new HttpError(404, 'Ingredient not found.');
  if (cur[0].unit !== unit && Number(cur[0].dishes) > 0) {
    throw new HttpError(400, 'The unit cannot be changed because dish recipes use this ingredient in the current unit.');
  }
  const [dup] = await pool.query('SELECT id FROM ingredients WHERE name = ? AND id <> ?', [name, id]);
  if (dup.length) throw new HttpError(409, 'Another ingredient already has this name.');

  await pool.query(
    'UPDATE ingredients SET name = ?, unit = ?, reorder_level = ?, supplier_id = ?, expiry_date = ? WHERE id = ?',
    [name, unit, reorder, supplierId, expiry, id]
  );
  res.json({ message: 'Ingredient updated.' });
}));

router.delete('/ingredients/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [rows] = await pool.query(
    'SELECT name, (SELECT COUNT(*) FROM recipe_items r WHERE r.ingredient_id = ingredients.id) AS dishes FROM ingredients WHERE id = ?', [id]
  );
  if (!rows.length) throw new HttpError(404, 'Ingredient not found.');
  if (Number(rows[0].dishes) > 0) {
    throw new HttpError(409, `${rows[0].name} is used in ${rows[0].dishes} dish recipe(s) and cannot be deleted. Set its quantity to 0 instead.`);
  }
  await pool.query('DELETE FROM ingredients WHERE id = ?', [id]);
  res.json({ message: `${rows[0].name} deleted.` });
}));

// Stock count correction: "the real quantity on the shelf is ..."
router.post('/ingredients/:id/adjust', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const newQty = readQty(req.body.new_quantity, 'new quantity', true);
  const note = clean(req.body.note, 150) || 'Stock count correction';

  const result = await withTransaction(async (conn) => {
    const ing = await lockIngredient(conn, id);
    const diff = r3(newQty - ing.quantity);
    if (diff === 0) throw new HttpError(400, 'That is the same as the current quantity.');
    await conn.query('UPDATE ingredients SET quantity = ? WHERE id = ?', [newQty, id]);
    await conn.query(
      "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, user_id) VALUES (?, 'adjustment', ?, ?, ?)",
      [id, diff, note, req.user.id]
    );
    await refreshStockBlocks(conn, [id]);
    await lowAlert(conn, ing, ing.quantity, newQty);
    return { name: ing.name, unit: ing.unit };
  });
  res.json({ message: `${result.name} updated to ${newQty} ${result.unit}.` });
}));

// Report a shortage: stock becomes 0, so every dish that needs it is hidden automatically
router.post('/ingredients/:id/out-of-stock', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const result = await withTransaction(async (conn) => {
    const ing = await lockIngredient(conn, id);
    if (ing.quantity <= 0) throw new HttpError(400, `${ing.name} is already out of stock.`);
    await conn.query('UPDATE ingredients SET quantity = 0 WHERE id = ?', [id]);
    await conn.query(
      "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, user_id) VALUES (?, 'adjustment', ?, 'Reported out of stock', ?)",
      [id, -ing.quantity, req.user.id]
    );
    await refreshStockBlocks(conn, [id]);
    const [dishes] = await conn.query(
      'SELECT f.name FROM recipe_items r JOIN food_items f ON f.id = r.food_item_id WHERE r.ingredient_id = ? ORDER BY f.name', [id]
    );
    await notify(conn, {
      role: 'admin',
      message: `Inventory reported ${ing.name} out of stock.` + (dishes.length ? ` Hidden dishes: ${dishes.map((d) => d.name).join(', ')}.` : '')
    });
    return { name: ing.name, dishes: dishes.map((d) => d.name) };
  });
  res.json({ message: `${result.name} marked out of stock. ${result.dishes.length} dish(es) are hidden from the menu until you restock.`, dishes: result.dishes });
}));

// ---------------------------------------------------------------
// PURCHASES (restocking)
// ---------------------------------------------------------------
router.get('/purchases', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT p.id, p.quantity, p.unit_cost, ROUND(p.quantity * p.unit_cost, 2) AS total_cost, p.purchased_at,
            i.name AS ingredient_name, i.unit, s.name AS supplier_name,
            CONCAT(u.first_name, ' ', u.last_name) AS user_name
     FROM stock_purchases p
     JOIN ingredients i ON i.id = p.ingredient_id
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     LEFT JOIN users u ON u.id = p.recorded_by
     ORDER BY p.id DESC LIMIT 100`
  );
  res.json({ purchases: rows });
}));

router.post('/purchases', asyncHandler(async (req, res) => {
  const ingId = Number(req.body.ingredient_id);
  if (!Number.isInteger(ingId) || ingId < 1) throw new HttpError(400, 'Please choose an ingredient.');
  const quantity = readQty(req.body.quantity, 'quantity', false);
  const cost = Number(req.body.unit_cost === '' || req.body.unit_cost === undefined ? 0 : req.body.unit_cost);
  if (!Number.isFinite(cost) || cost < 0 || cost > 10000000) throw new HttpError(400, 'Please enter a valid cost per unit.');
  const expiry = readOptionalDate(req.body.expiry_date);
  const supplierId = await checkSupplier(pool, req.body.supplier_id);

  const result = await withTransaction(async (conn) => {
    const ing = await lockIngredient(conn, ingId);
    await conn.query(
      'INSERT INTO stock_purchases (ingredient_id, supplier_id, quantity, unit_cost, recorded_by) VALUES (?,?,?,?,?)',
      [ingId, supplierId, quantity, round2(cost), req.user.id]
    );
    await conn.query('UPDATE ingredients SET quantity = quantity + ? WHERE id = ?', [quantity, ingId]);
    if (expiry) await conn.query('UPDATE ingredients SET expiry_date = ? WHERE id = ?', [expiry, ingId]);
    if (supplierId) await conn.query('UPDATE ingredients SET supplier_id = COALESCE(supplier_id, ?) WHERE id = ?', [supplierId, ingId]);
    await conn.query(
      "INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, user_id) VALUES (?, 'purchase', ?, ?, ?)",
      [ingId, quantity, 'Purchase' + (cost > 0 ? ' at Rs. ' + round2(cost) + ' per ' + ing.unit : ''), req.user.id]
    );
    await refreshStockBlocks(conn, [ingId]);
    return { name: ing.name, unit: ing.unit, now: r3(ing.quantity + quantity) };
  });
  res.status(201).json({ message: `Added ${quantity} ${result.unit} of ${result.name}. Stock is now ${result.now} ${result.unit}.` });
}));

// ---------------------------------------------------------------
// USAGE AND WASTAGE
// ---------------------------------------------------------------
router.post('/usage', asyncHandler(async (req, res) => {
  const ingId = Number(req.body.ingredient_id);
  if (!Number.isInteger(ingId) || ingId < 1) throw new HttpError(400, 'Please choose an ingredient.');
  const type = clean(req.body.type, 10);
  if (!['usage', 'wastage'].includes(type)) throw new HttpError(400, 'Choose usage or wastage.');
  const quantity = readQty(req.body.quantity, 'quantity', false);
  const note = clean(req.body.note, 150);
  if (type === 'wastage' && note.length < 3) throw new HttpError(400, 'Please give a reason for the wastage (for example: expired, spoiled, dropped).');

  const result = await withTransaction(async (conn) => {
    const ing = await lockIngredient(conn, ingId);
    if (quantity > ing.quantity + 0.0005) throw new HttpError(400, `Only ${ing.quantity} ${ing.unit} of ${ing.name} is in stock.`);
    const after = r3(ing.quantity - quantity);
    await conn.query('UPDATE ingredients SET quantity = ? WHERE id = ?', [after, ingId]);
    await conn.query(
      'INSERT INTO stock_movements (ingredient_id, movement_type, quantity_change, note, user_id) VALUES (?,?,?,?,?)',
      [ingId, type, -quantity, note || (type === 'usage' ? 'Used in the kitchen' : null), req.user.id]
    );
    await refreshStockBlocks(conn, [ingId]);
    await lowAlert(conn, ing, ing.quantity, after);
    return { name: ing.name, unit: ing.unit, after };
  });
  res.status(201).json({ message: `${type === 'wastage' ? 'Wastage' : 'Usage'} recorded. ${result.name} left: ${result.after} ${result.unit}.` });
}));

// GET /api/inventory/movements?type=
router.get('/movements', asyncHandler(async (req, res) => {
  const type = clean(req.query.type, 12);
  const where = ['purchase', 'usage', 'wastage', 'order', 'adjustment'].includes(type) ? 'WHERE m.movement_type = ?' : '';
  const [rows] = await pool.query(
    `SELECT m.id, m.movement_type, m.quantity_change, m.note, m.created_at, i.name AS ingredient_name, i.unit,
            o.order_number, CONCAT(u.first_name, ' ', u.last_name) AS user_name
     FROM stock_movements m
     JOIN ingredients i ON i.id = m.ingredient_id
     LEFT JOIN orders o ON o.id = m.order_id
     LEFT JOIN users u ON u.id = m.user_id
     ${where}
     ORDER BY m.id DESC LIMIT 100`,
    where ? [type] : []
  );
  res.json({ movements: rows });
}));

// ---------------------------------------------------------------
// SUPPLIERS
// ---------------------------------------------------------------
function readSupplier(body) {
  const name = clean(body.name, 100);
  const contact = clean(body.contact_person, 100) || null;
  const phone = clean(body.phone, 20) || null;
  const email = clean(body.email, 120).toLowerCase() || null;
  const address = clean(body.address, 255) || null;
  if (name.length < 2) throw new HttpError(400, 'Please enter the supplier name.');
  if (phone && !/^[0-9+\-\s]{7,20}$/.test(phone)) throw new HttpError(400, 'Please enter a valid phone number.');
  if (email && !isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
  return [name, contact, phone, email, address];
}

router.get('/suppliers', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT s.id, s.name, s.contact_person, s.phone, s.email, s.address,
            (SELECT COUNT(*) FROM ingredients i WHERE i.supplier_id = s.id) AS ingredient_count
     FROM suppliers s ORDER BY s.name`
  );
  res.json({ suppliers: rows });
}));

router.post('/suppliers', asyncHandler(async (req, res) => {
  const v = readSupplier(req.body);
  await pool.query('INSERT INTO suppliers (name, contact_person, phone, email, address) VALUES (?,?,?,?,?)', v);
  res.status(201).json({ message: 'Supplier added.' });
}));

router.put('/suppliers/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const v = readSupplier(req.body);
  const [r] = await pool.query('UPDATE suppliers SET name = ?, contact_person = ?, phone = ?, email = ?, address = ? WHERE id = ?', [...v, id]);
  if (!r.affectedRows) throw new HttpError(404, 'Supplier not found.');
  res.json({ message: 'Supplier updated.' });
}));

router.delete('/suppliers/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const [r] = await pool.query('DELETE FROM suppliers WHERE id = ?', [id]);
  if (!r.affectedRows) throw new HttpError(404, 'Supplier not found.');
  res.json({ message: 'Supplier deleted. Its ingredients now have no supplier.' });
}));

// ---------------------------------------------------------------
// GET /api/inventory/reports?days=30
// ---------------------------------------------------------------
router.get('/reports', asyncHandler(async (req, res) => {
  let days = Number(req.query.days);
  if (![7, 30, 90].includes(days)) days = 30;

  const [wastage] = await pool.query(
    `SELECT i.name, i.unit, SUM(-m.quantity_change) AS total, COUNT(*) AS times
     FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id
     WHERE m.movement_type = 'wastage' AND m.created_at >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
     GROUP BY i.id, i.name, i.unit ORDER BY total DESC`
  );
  const [consumption] = await pool.query(
    `SELECT i.name, i.unit, SUM(-m.quantity_change) AS total
     FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id
     WHERE m.movement_type IN ('order','usage') AND m.created_at >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
     GROUP BY i.id, i.name, i.unit ORDER BY total DESC`
  );
  const [purchases] = await pool.query(
    `SELECT COALESCE(s.name, 'No supplier') AS supplier, COUNT(*) AS entries, ROUND(SUM(p.quantity * p.unit_cost), 2) AS total_cost
     FROM stock_purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.purchased_at >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
     GROUP BY p.supplier_id, s.name ORDER BY total_cost DESC`
  );
  res.json({
    days,
    wastage: wastage.map((w) => ({ ...w, total: r3(w.total), times: Number(w.times) })),
    consumption: consumption.map((c) => ({ ...c, total: r3(c.total) })),
    purchases: purchases.map((p) => ({ ...p, entries: Number(p.entries), total_cost: Number(p.total_cost) }))
  });
}));

module.exports = router;