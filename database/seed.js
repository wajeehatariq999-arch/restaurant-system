// database/seed.js
// Fills the database with demo data. Called by database/setup.js
const bcrypt = require('bcryptjs');

const DEMO_PASSWORD = 'Demo@1234';

const DEMO_USERS = [
  { role: 'admin',     first: 'Sara',   last: 'Khan',   email: 'admin@restaurant.com',     phone: '03001234501' },
  { role: 'chef',      first: 'Hassan', last: 'Ali',    email: 'chef@restaurant.com',      phone: '03001234502' },
  { role: 'waiter',    first: 'Bilal',  last: 'Ahmed',  email: 'waiter@restaurant.com',    phone: '03001234503' },
  { role: 'rider',     first: 'Usman',  last: 'Tariq',  email: 'rider@restaurant.com',     phone: '03001234504' },
  { role: 'rider',     first: 'Kamran', last: 'Shah',   email: 'rider2@restaurant.com',    phone: '03001234508' },
  { role: 'inventory', first: 'Sana',   last: 'Malik',  email: 'inventory@restaurant.com', phone: '03001234505' },
  { role: 'billing',   first: 'Hira',   last: 'Nadeem', email: 'billing@restaurant.com',   phone: '03001234506' },
  { role: 'customer',  first: 'Ali',    last: 'Raza',   email: 'customer@restaurant.com',  phone: '03001234507' }
];

// [name, slug, image file, description]
const CATEGORIES = [
  ['Fast Food', 'fast-food', 'fast-food.jpg', 'Burgers, pizza, sandwiches and crispy snacks.'],
  ['Traditional Food', 'traditional', 'traditional.jpg', 'Desi favourites cooked the traditional way.'],
  ['Desserts', 'desserts', 'desserts.jpg', 'Sweet treats to end your meal.'],
  ['Shakes', 'shakes', 'shakes.jpg', 'Thick, cold and creamy milkshakes.'],
  ['Ice Creams', 'ice-creams', 'ice-creams.jpg', 'Classic scoops and kulfi.'],
  ['Sundaes', 'sundaes', 'sundaes.jpg', 'Loaded ice-cream sundaes with toppings.']
];

// [category slug, name, description, ingredients, price, minutes, image file, featured]
const FOODS = [
  ['fast-food', 'Zinger Burger', 'Crispy fried chicken fillet with lettuce, mayo and a soft bun.', 'Chicken, burger bun, flour, lettuce, mayo, spices', 550, 25, 'zinger-burger.jpg', 1],
  ['fast-food', 'Beef Cheese Burger', 'Juicy beef patty topped with melted cheese and fresh vegetables.', 'Beef, cheese, burger bun, vegetables', 650, 25, 'beef-burger.jpg', 0],
  ['fast-food', 'Chicken Fajita Pizza', 'Medium pizza with fajita chicken, capsicum, onion and mozzarella.', 'Flour, chicken, cheese, vegetables, spices', 1200, 35, 'chicken-pizza.jpg', 1],
  ['fast-food', 'Club Sandwich', 'Triple-layer sandwich with chicken, cheese and fries on the side.', 'Bread, chicken, cheese, potatoes', 450, 20, 'club-sandwich.jpg', 0],
  ['fast-food', 'Crispy Fries', 'Golden, salted French fries.', 'Potatoes, cooking oil, salt', 250, 15, 'french-fries.jpg', 0],
  ['fast-food', 'Hot Chicken Wings', 'Six spicy wings served with garlic dip.', 'Chicken, spices, cooking oil, flour', 500, 25, 'chicken-wings.jpg', 0],

  ['traditional', 'Chicken Biryani', 'Fragrant basmati rice layered with spiced chicken.', 'Rice, chicken, spices, cooking oil', 400, 35, 'chicken-biryani.jpg', 1],
  ['traditional', 'Chicken Karahi', 'Wok-cooked chicken with tomatoes, ginger and green chilies (serves 2-3).', 'Chicken, tomatoes, spices, cooking oil', 1400, 40, 'chicken-karahi.jpg', 1],
  ['traditional', 'Seekh Kabab', 'Four charcoal-grilled minced beef kababs with chutney.', 'Beef, spices, onion', 600, 30, 'seekh-kabab.jpg', 0],
  ['traditional', 'Beef Nihari', 'Slow-cooked beef stew served with naan.', 'Beef, flour, spices, cooking oil', 750, 45, 'nihari.jpg', 0],

  ['desserts', 'Chocolate Brownie', 'Warm fudgy brownie with chocolate drizzle.', 'Flour, chocolate, sugar', 350, 10, 'brownie.jpg', 0],
  ['desserts', 'Gulab Jamun', 'Soft milk dumplings soaked in sugar syrup (3 pieces).', 'Milk, flour, sugar', 250, 10, 'gulab-jamun.jpg', 0],
  ['desserts', 'Rice Kheer', 'Creamy rice pudding with cardamom and nuts.', 'Rice, milk, sugar', 200, 10, 'kheer.jpg', 0],
  ['desserts', 'Chocolate Cake Slice', 'Rich chocolate cake with ganache.', 'Flour, chocolate, sugar, milk', 400, 10, 'chocolate-cake.jpg', 1],

  ['shakes', 'Mango Shake', 'Fresh mango blended with milk and ice cream.', 'Mango pulp, milk, ice cream', 300, 10, 'mango-shake.jpg', 1],
  ['shakes', 'Chocolate Shake', 'Thick chocolate milkshake.', 'Chocolate, milk, ice cream', 320, 10, 'chocolate-shake.jpg', 0],
  ['shakes', 'Strawberry Shake', 'Sweet strawberry milkshake.', 'Strawberry syrup, milk, ice cream', 320, 10, 'strawberry-shake.jpg', 0],
  ['shakes', 'Oreo Shake', 'Cookies and cream shake topped with crushed biscuits.', 'Chocolate, biscuits, milk, ice cream', 350, 10, 'oreo-shake.jpg', 0],

  ['ice-creams', 'Vanilla Ice Cream', 'Two scoops of classic vanilla.', 'Milk, cream, sugar, vanilla', 200, 5, 'vanilla-icecream.jpg', 0],
  ['ice-creams', 'Chocolate Ice Cream', 'Two scoops of rich chocolate.', 'Milk, cream, chocolate', 220, 5, 'chocolate-icecream.jpg', 0],
  ['ice-creams', 'Malai Kulfi', 'Traditional frozen dessert with pistachios.', 'Milk, sugar, pistachio', 180, 5, 'kulfi.jpg', 0],

  ['sundaes', 'Hot Fudge Sundae', 'Vanilla ice cream, hot fudge sauce and nuts.', 'Ice cream, chocolate, nuts', 400, 10, 'hot-fudge-sundae.jpg', 1],
  ['sundaes', 'Strawberry Sundae', 'Ice cream with strawberry sauce and cream.', 'Ice cream, strawberry syrup, cream', 380, 10, 'strawberry-sundae.jpg', 0],
  ['sundaes', 'Brownie Sundae', 'Warm brownie topped with ice cream and chocolate sauce.', 'Brownie, ice cream, chocolate', 450, 10, 'brownie-sundae.jpg', 0]
];

// [name, contact, phone, email, address]
const SUPPLIERS = [
  ['Fresh Farms Poultry', 'Imran Butt', '03211000001', 'sales@freshfarms.pk', 'Poultry Market, Lahore'],
  ['Lahore Grain Traders', 'Asif Mehmood', '03211000002', 'info@lahoregrain.pk', 'Shah Alam Market, Lahore'],
  ['Dairy Pure', 'Nadia Hussain', '03211000003', 'orders@dairypure.pk', 'Ferozepur Road, Lahore'],
  ['Sweet Supplies Co', 'Zubair Iqbal', '03211000004', 'hello@sweetsupplies.pk', 'Gulberg, Lahore'],
  ['Green Valley Vegetables', 'Rashid Khan', '03211000005', 'rashid@greenvalley.pk', 'Sabzi Mandi, Lahore'],
  ['Bakery Wholesale', 'Farah Aslam', '03211000006', 'bakery@wholesale.pk', 'Model Town, Lahore']
];

// [name, unit, quantity, reorder level, supplier name, expiry in days (null = none)]
const INGREDIENTS = [
  ['Chicken', 'kg', 40, 10, 'Fresh Farms Poultry', 3],
  ['Beef', 'kg', 30, 8, 'Fresh Farms Poultry', 3],
  ['Rice', 'kg', 50, 10, 'Lahore Grain Traders', null],
  ['Flour', 'kg', 40, 10, 'Lahore Grain Traders', null],
  ['Cheese', 'kg', 15, 4, 'Dairy Pure', 20],
  ['Cooking Oil', 'L', 30, 8, 'Lahore Grain Traders', null],
  ['Potatoes', 'kg', 40, 10, 'Green Valley Vegetables', 10],
  ['Burger Buns', 'pcs', 100, 25, 'Bakery Wholesale', 4],
  ['Sandwich Bread', 'pcs', 120, 30, 'Bakery Wholesale', 4],
  ['Milk', 'L', 50, 12, 'Dairy Pure', 5],
  ['Sugar', 'kg', 25, 5, 'Lahore Grain Traders', null],
  ['Chocolate', 'kg', 12, 3, 'Sweet Supplies Co', null],
  ['Mango Pulp', 'kg', 2.8, 3, 'Sweet Supplies Co', 60],   // deliberately LOW so you can see a low-stock alert
  ['Strawberry Syrup', 'L', 8, 2, 'Sweet Supplies Co', 90],
  ['Ice Cream Base', 'L', 30, 8, 'Dairy Pure', 30],
  ['Spices Mix', 'kg', 10, 2, 'Lahore Grain Traders', null],
  ['Vegetables', 'kg', 25, 6, 'Green Valley Vegetables', 5]
];

// food name -> [[ingredient, quantity needed for ONE portion], ...]
const RECIPES = {
  'Zinger Burger': [['Chicken', 0.15], ['Burger Buns', 1], ['Cooking Oil', 0.05], ['Vegetables', 0.03], ['Flour', 0.03]],
  'Beef Cheese Burger': [['Beef', 0.15], ['Cheese', 0.03], ['Burger Buns', 1], ['Vegetables', 0.03]],
  'Chicken Fajita Pizza': [['Flour', 0.25], ['Chicken', 0.15], ['Cheese', 0.1], ['Vegetables', 0.08]],
  'Club Sandwich': [['Sandwich Bread', 3], ['Chicken', 0.1], ['Cheese', 0.03], ['Potatoes', 0.1]],
  'Crispy Fries': [['Potatoes', 0.3], ['Cooking Oil', 0.08]],
  'Hot Chicken Wings': [['Chicken', 0.3], ['Cooking Oil', 0.1], ['Spices Mix', 0.02], ['Flour', 0.05]],
  'Chicken Biryani': [['Rice', 0.25], ['Chicken', 0.2], ['Spices Mix', 0.03], ['Cooking Oil', 0.05]],
  'Chicken Karahi': [['Chicken', 0.6], ['Spices Mix', 0.05], ['Cooking Oil', 0.1], ['Vegetables', 0.15]],
  'Seekh Kabab': [['Beef', 0.3], ['Spices Mix', 0.03]],
  'Beef Nihari': [['Beef', 0.35], ['Flour', 0.1], ['Spices Mix', 0.04], ['Cooking Oil', 0.05]],
  'Chocolate Brownie': [['Flour', 0.08], ['Chocolate', 0.06], ['Sugar', 0.05]],
  'Gulab Jamun': [['Milk', 0.2], ['Flour', 0.05], ['Sugar', 0.1]],
  'Rice Kheer': [['Rice', 0.08], ['Milk', 0.3], ['Sugar', 0.05]],
  'Chocolate Cake Slice': [['Flour', 0.1], ['Chocolate', 0.05], ['Sugar', 0.06], ['Milk', 0.05]],
  'Mango Shake': [['Mango Pulp', 0.15], ['Milk', 0.3], ['Ice Cream Base', 0.1]],
  'Chocolate Shake': [['Chocolate', 0.04], ['Milk', 0.3], ['Ice Cream Base', 0.1]],
  'Strawberry Shake': [['Strawberry Syrup', 0.06], ['Milk', 0.3], ['Ice Cream Base', 0.1]],
  'Oreo Shake': [['Chocolate', 0.03], ['Milk', 0.3], ['Ice Cream Base', 0.15]],
  'Vanilla Ice Cream': [['Ice Cream Base', 0.15]],
  'Chocolate Ice Cream': [['Ice Cream Base', 0.15], ['Chocolate', 0.02]],
  'Malai Kulfi': [['Milk', 0.25], ['Sugar', 0.05]],
  'Hot Fudge Sundae': [['Ice Cream Base', 0.2], ['Chocolate', 0.05]],
  'Strawberry Sundae': [['Ice Cream Base', 0.2], ['Strawberry Syrup', 0.05]],
  'Brownie Sundae': [['Ice Cream Base', 0.2], ['Chocolate', 0.05], ['Flour', 0.05]]
};

// [table number, capacity]
const TABLES = [['T1', 2], ['T2', 2], ['T3', 4], ['T4', 4], ['T5', 4], ['T6', 6], ['T7', 6], ['T8', 8]];

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const fmtDateTime = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

async function seed(conn) {
  // ---- roles lookup ----
  const [roleRows] = await conn.query('SELECT id, name FROM roles');
  const roleId = {};
  roleRows.forEach((r) => { roleId[r.name] = r.id; });

  // ---- users (all demo accounts share one password) ----
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const userRows = DEMO_USERS.map((u) => [roleId[u.role], u.first, u.last, u.email, u.phone, hash, 1]);
  await conn.query(
    'INSERT INTO users (role_id, first_name, last_name, email, phone, password_hash, accepted_terms) VALUES ?',
    [userRows]
  );
  await conn.query(
    "UPDATE users SET address = 'House 12, Street 4, Model Town, Lahore' WHERE email = 'customer@restaurant.com'"
  );

  // ---- categories ----
  await conn.query(
    'INSERT INTO categories (name, slug, image, description, sort_order) VALUES ?',
    [CATEGORIES.map((c, i) => [c[0], c[1], c[2], c[3], i + 1])]
  );
  const [catRows] = await conn.query('SELECT id, slug FROM categories');
  const catId = {};
  catRows.forEach((c) => { catId[c.slug] = c.id; });

  // ---- food items ----
  await conn.query(
    `INSERT INTO food_items
     (category_id, name, description, ingredients_text, price, prep_minutes, image, is_featured) VALUES ?`,
    [FOODS.map((f) => [catId[f[0]], f[1], f[2], f[3], f[4], f[5], f[6], f[7]])]
  );
  const [foodRows] = await conn.query('SELECT id, name, price FROM food_items ORDER BY id');
  const foodId = {};
  foodRows.forEach((f) => { foodId[f.name] = f.id; });

  // ---- suppliers ----
  await conn.query('INSERT INTO suppliers (name, contact_person, phone, email, address) VALUES ?', [SUPPLIERS]);
  const [supRows] = await conn.query('SELECT id, name FROM suppliers');
  const supId = {};
  supRows.forEach((s) => { supId[s.name] = s.id; });

  // ---- ingredients ----
  const today = new Date();
  const ingRows = INGREDIENTS.map((i) => {
    let expiry = null;
    if (i[5] !== null) {
      const d = new Date(today);
      d.setDate(d.getDate() + i[5]);
      expiry = fmtDate(d);
    }
    return [i[0], i[1], i[2], i[3], supId[i[4]], expiry];
  });
  await conn.query(
    'INSERT INTO ingredients (name, unit, quantity, reorder_level, supplier_id, expiry_date) VALUES ?',
    [ingRows]
  );
  const [ingList] = await conn.query('SELECT id, name FROM ingredients');
  const ingId = {};
  ingList.forEach((i) => { ingId[i.name] = i.id; });

  // ---- recipes ----
  const recipeRows = [];
  Object.keys(RECIPES).forEach((foodName) => {
    if (!foodId[foodName]) throw new Error('Recipe refers to unknown food: ' + foodName);
    RECIPES[foodName].forEach(([ingName, qty]) => {
      if (!ingId[ingName]) throw new Error('Recipe refers to unknown ingredient: ' + ingName);
      recipeRows.push([foodId[foodName], ingId[ingName], qty]);
    });
  });
  await conn.query('INSERT INTO recipe_items (food_item_id, ingredient_id, quantity_needed) VALUES ?', [recipeRows]);

  // ---- dining tables ----
  await conn.query('INSERT INTO dining_tables (table_number, capacity) VALUES ?', [TABLES]);

  // ---- sample past orders (so reports and feedback are not empty) ----
  await seedHistory(conn, foodRows);
}

async function seedHistory(conn, foodRows) {
  const one = async (sql) => (await conn.query(sql))[0][0];
  const customer = await one("SELECT id, first_name, last_name, phone, address FROM users WHERE email = 'customer@restaurant.com'");
  const chef = await one("SELECT id FROM users WHERE email = 'chef@restaurant.com'");
  const waiter = await one("SELECT id FROM users WHERE email = 'waiter@restaurant.com'");
  const rider = await one("SELECT id FROM users WHERE email = 'rider@restaurant.com'");
  const billing = await one("SELECT id FROM users WHERE email = 'billing@restaurant.com'");
  const [tables] = await conn.query('SELECT id FROM dining_tables ORDER BY id');

  // simple repeatable "random" numbers so everybody gets the same demo data
  let seedNum = 7;
  const rnd = () => { seedNum = (seedNum * 9301 + 49297) % 233280; return seedNum / 233280; };

  const types = ['dine_in', 'takeaway', 'delivery'];
  const comments = [
    'Food was fresh and delicious!',
    'Service was quick and polite.',
    'Delivery arrived on time. Will order again.',
    'Good taste but a little delay.',
    'Loved the biryani!'
  ];

  for (let i = 0; i < 24; i++) {
    const placed = new Date();
    placed.setDate(placed.getDate() - (1 + (i % 7)));
    placed.setHours(12 + (i % 9), (i * 7) % 60, 0, 0);

    const type = types[i % 3];
    const lineCount = 1 + Math.floor(rnd() * 3);
    const lines = [];
    for (let k = 0; k < lineCount; k++) {
      const item = foodRows[Math.floor(rnd() * foodRows.length)];
      lines.push({ item, qty: 1 + Math.floor(rnd() * 2) });
    }

    const subtotal = round2(lines.reduce((s, l) => s + l.item.price * l.qty, 0));
    const weekend = placed.getDay() === 0 || placed.getDay() === 6;
    const discountPercent = weekend ? 40 : 0;
    const discount = round2((subtotal * discountPercent) / 100);
    const tax = round2((subtotal - discount) * 0.05);
    const fee = type === 'delivery' ? 150 : 0;
    const total = round2(subtotal - discount + tax + fee);

    const accepted = addMinutes(placed, 5);
    const ready = addMinutes(placed, 25);
    const completed = addMinutes(placed, type === 'delivery' ? 50 : 40);
    const status = type === 'delivery' ? 'delivered' : 'served';
    const tableId = type === 'dine_in' ? tables[i % tables.length].id : null;
    const address = type === 'delivery' ? customer.address : null;

    const [ins] = await conn.query(
      `INSERT INTO orders (order_number, customer_id, order_type, table_id, status, subtotal,
         discount_percent, discount_amount, tax_amount, delivery_fee, total, customer_name,
         customer_phone, delivery_address, estimated_minutes, chef_id, waiter_id,
         placed_at, accepted_at, ready_at, completed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        'SEED-' + i, customer.id, type, tableId, status, subtotal,
        discountPercent, discount, tax, fee, total,
        customer.first_name + ' ' + customer.last_name, customer.phone, address, 30,
        chef.id, waiter.id,
        fmtDateTime(placed), fmtDateTime(accepted), fmtDateTime(ready), fmtDateTime(completed)
      ]
    );
    const orderId = ins.insertId;
    await conn.query('UPDATE orders SET order_number = ? WHERE id = ?', ['ORD-' + String(orderId).padStart(5, '0'), orderId]);

    await conn.query(
      'INSERT INTO order_items (order_id, food_item_id, item_name, quantity, unit_price, subtotal) VALUES ?',
      [lines.map((l) => [orderId, l.item.id, l.item.name, l.qty, l.item.price, round2(l.item.price * l.qty)])]
    );

    const isCod = type === 'delivery' && i % 2 === 1;
    const method = isCod ? 'cod' : (type === 'delivery' ? 'jazzcash' : (i % 2 ? 'cash' : 'easypaisa'));
    await conn.query(
      `INSERT INTO payments (order_id, method, amount, status, transaction_ref, is_demo, verified_by, verified_at, paid_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [orderId, method, total, 'paid', 'DEMO-' + (100000 + orderId), 1, billing.id,
       fmtDateTime(completed), fmtDateTime(isCod ? completed : placed)]
    );
    await conn.query(
      'INSERT INTO invoices (order_id, invoice_number, generated_by) VALUES (?,?,?)',
      [orderId, 'INV-' + String(orderId).padStart(5, '0'), billing.id]
    );

    if (type === 'delivery') {
      await conn.query(
        `INSERT INTO deliveries (order_id, rider_id, status, allowed_minutes, assigned_at, picked_at,
           delivered_at, cash_collected, cash_handed_over, handed_over_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [orderId, rider.id, 'delivered', 45, fmtDateTime(ready), fmtDateTime(addMinutes(placed, 30)),
         fmtDateTime(completed), isCod ? total : 0, 1, fmtDateTime(completed)]
      );
    }

    if (i % 2 === 0) {
      await conn.query(
        `INSERT INTO feedback (order_id, customer_id, food_rating, service_rating, management_rating, comment, created_at)
         VALUES (?,?,?,?,?,?,?)`,
        [orderId, customer.id, 3 + (i % 3), 3 + ((i + 1) % 3), 4 + (i % 2), comments[i % comments.length], fmtDateTime(completed)]
      );
    }
  }
}

module.exports = { seed, DEMO_PASSWORD, DEMO_USERS };