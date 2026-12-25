// routes/menu.js
// Public menu information: categories, food items, reviews, restaurant info.
const express = require('express');
const { pool } = require('../config/db');
const { asyncHandler } = require('../utils/helpers');
const { getSettings, getStatus } = require('../utils/settings');

const router = express.Router();

const FOOD_IMG = '/assets/images/foods/';
const CATEGORY_IMG = '/assets/images/categories/';
const PLACEHOLDER = '/assets/images/placeholder.svg';

function imageUrl(folder, file) {
  return file ? folder + encodeURIComponent(file) : PLACEHOLDER;
}

// Turns a database row into the object the website uses
function mapItem(r) {
  const available = !!r.is_available && !r.stock_blocked;
  return {
    id: r.id,
    name: r.name,
    description: r.description || '',
    ingredients: r.ingredients_text || '',
    price: r.price,
    prep_minutes: r.prep_minutes,
    image_url: imageUrl(FOOD_IMG, r.image),
    category_id: r.category_id,
    category_name: r.category_name,
    category_slug: r.category_slug,
    is_featured: !!r.is_featured,
    available,
    unavailable_reason: available ? null : (r.stock_blocked ? 'Ingredients finished' : 'Not available right now')
  };
}

const ITEM_SELECT = `
  SELECT f.id, f.name, f.description, f.ingredients_text, f.price, f.prep_minutes, f.image,
         f.is_available, f.stock_blocked, f.is_featured,
         c.id AS category_id, c.name AS category_name, c.slug AS category_slug
  FROM food_items f
  JOIN categories c ON c.id = f.category_id
  WHERE c.is_active = 1`;

// ---------------------------------------------------------------
// GET /api/menu/info   restaurant details, open/closed, weekend discount
// ---------------------------------------------------------------
router.get('/info', asyncHandler(async (req, res) => {
  const s = await getSettings();
  const status = getStatus(s);
  res.json({
    restaurant_name: s.restaurant_name,
    phone: s.restaurant_phone,
    address: s.restaurant_address,
    open_time: s.open_time,
    close_time: s.close_time,
    is_open: status.isOpen,
    is_weekend: status.isWeekend,
    weekend_discount_percent: Number(s.weekend_discount_percent) || 0,
    discount_percent_today: status.discountPercent,
    tax_percent: Number(s.tax_percent) || 0,
    delivery_fee: Number(s.delivery_fee) || 0,
    demo_payment_mode: s.demo_payment_mode === '1',
    gateways: {
      jazzcash: s.gateway_jazzcash === '1',
      easypaisa: s.gateway_easypaisa === '1',
      sadapay: s.gateway_sadapay === '1',
      bank: s.gateway_bank === '1',
      cod: s.gateway_cod === '1'
    },
    policy_text: s.policy_text
  });
}));

// ---------------------------------------------------------------
// GET /api/menu/categories
// ---------------------------------------------------------------
router.get('/categories', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.image, COUNT(f.id) AS item_count
     FROM categories c
     LEFT JOIN food_items f ON f.category_id = c.id
     WHERE c.is_active = 1
     GROUP BY c.id
     ORDER BY c.sort_order, c.name`
  );
  res.json({
    categories: rows.map((c) => ({
      id: c.id, name: c.name, slug: c.slug, description: c.description,
      item_count: Number(c.item_count), image_url: imageUrl(CATEGORY_IMG, c.image)
    }))
  });
}));

// ---------------------------------------------------------------
// GET /api/menu/items?category=slug&search=text&featured=1
// ---------------------------------------------------------------
router.get('/items', asyncHandler(async (req, res) => {
  const params = [];
  let sql = ITEM_SELECT;

  const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 60) : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 50) : '';

  if (category) { sql += ' AND c.slug = ?'; params.push(category); }
  if (search) { sql += ' AND f.name LIKE ?'; params.push('%' + search + '%'); }
  if (req.query.featured === '1') sql += ' AND f.is_featured = 1';
  sql += ' ORDER BY c.sort_order, f.id';

  const [rows] = await pool.query(sql, params);
  res.json({ items: rows.map(mapItem) });
}));

// ---------------------------------------------------------------
// GET /api/menu/items/:id   one item with full details
// ---------------------------------------------------------------
router.get('/items/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Food item not found.' });

  const [rows] = await pool.query(ITEM_SELECT + ' AND f.id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Food item not found.' });
  res.json({ item: mapItem(rows[0]) });
}));

// ---------------------------------------------------------------
// GET /api/menu/reviews   latest customer reviews + average ratings
// ---------------------------------------------------------------
router.get('/reviews', asyncHandler(async (req, res) => {
  const [stats] = await pool.query(
    `SELECT COUNT(*) AS total, AVG(food_rating) AS food, AVG(service_rating) AS service,
            AVG(management_rating) AS management FROM feedback`
  );
  const [rows] = await pool.query(
    `SELECT f.food_rating, f.service_rating, f.management_rating, f.comment, f.created_at,
            u.first_name, u.last_name
     FROM feedback f JOIN users u ON u.id = f.customer_id
     WHERE f.comment IS NOT NULL AND f.comment <> ''
     ORDER BY f.created_at DESC LIMIT 6`
  );

  const one = (n) => (n === null || n === undefined ? 0 : Math.round(Number(n) * 10) / 10);
  const s = stats[0];
  const food = one(s.food), service = one(s.service), management = one(s.management);

  res.json({
    stats: {
      count: Number(s.total),
      food, service, management,
      overall: Math.round(((food + service + management) / 3) * 10) / 10
    },
    reviews: rows.map((r) => ({
      name: `${r.first_name} ${r.last_name.charAt(0)}.`,
      rating: Math.round((r.food_rating + r.service_rating + r.management_rating) / 3),
      comment: r.comment,
      date: String(r.created_at).slice(0, 10)
    }))
  });
}));

module.exports = router;