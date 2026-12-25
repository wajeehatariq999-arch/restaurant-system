// tests/smoke-test.js
// Run with:  npm test      (the server must be running in another terminal)
// It checks logins, role protection and form validation. It does NOT place orders.
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = 'Demo@1234';

const ROLES = {
  customer:  { email: 'customer@restaurant.com',  own: '/api/customer/summary',  dash: '/dashboard/customer' },
  chef:      { email: 'chef@restaurant.com',      own: '/api/chef/orders',       dash: '/dashboard/chef' },
  waiter:    { email: 'waiter@restaurant.com',    own: '/api/waiter/orders',     dash: '/dashboard/waiter' },
  rider:     { email: 'rider@restaurant.com',     own: '/api/rider/orders',      dash: '/dashboard/rider' },
  inventory: { email: 'inventory@restaurant.com', own: '/api/inventory/summary', dash: '/dashboard/inventory' },
  billing:   { email: 'billing@restaurant.com',   own: '/api/billing/summary',   dash: '/dashboard/billing' },
  admin:     { email: 'admin@restaurant.com',     own: '/api/admin/summary',     dash: '/dashboard/admin' }
};

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

function cookieFrom(res) {
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  return list.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
}

async function request(method, path, { cookie = '', body, redirect = 'follow' } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect });
  let data = null;
  try { data = await res.json(); } catch (e) { /* not JSON */ }
  return { status: res.status, data, cookie: cookieFrom(res), location: res.headers.get('location') };
}

async function main() {
  console.log('Testing ' + BASE + '\n');

  // ---------- 1. server and database ----------
  console.log('1. Server and database');
  const health = await request('GET', '/api/health');
  check('Health check says database is connected', health.status === 200 && health.data && health.data.database === 'connected');
  const cats = await request('GET', '/api/menu/categories');
  check('Public menu categories load (6 expected)', cats.status === 200 && cats.data.categories.length >= 6);
  const items = await request('GET', '/api/menu/items');
  check('Public menu items load', items.status === 200 && items.data.items.length >= 20);

  // ---------- 2. login for every role ----------
  console.log('\n2. Login');
  const sessions = {};
  for (const [role, info] of Object.entries(ROLES)) {
    const r = await request('POST', '/api/auth/login', { body: { email: info.email, password: PASSWORD } });
    const ok = r.status === 200 && r.data && r.data.redirect === info.dash && !!r.cookie;
    check(role + ' logs in and is sent to ' + info.dash, ok, 'status ' + r.status);
    sessions[role] = r.cookie;
  }
  const bad = await request('POST', '/api/auth/login', { body: { email: 'admin@restaurant.com', password: 'WrongPass1' } });
  check('Wrong password is refused (401)', bad.status === 401);
  const wrongPortal = await request('POST', '/api/auth/login', { body: { email: 'admin@restaurant.com', password: PASSWORD, portal: 'customer' } });
  check('Admin cannot log in through the Customer tab (403)', wrongPortal.status === 403);

  // ---------- 3. role protection of the API ----------
  console.log('\n3. Role protection (every role against every API area)');
  for (const [area, areaInfo] of Object.entries(ROLES)) {
    const anon = await request('GET', areaInfo.own);
    check('No login -> ' + area + ' API gives 401', anon.status === 401, 'got ' + anon.status);
    for (const role of Object.keys(ROLES)) {
      const r = await request('GET', areaInfo.own, { cookie: sessions[role] });
      const expected = role === area ? 200 : 403;
      check(role + ' -> ' + area + ' API gives ' + expected, r.status === expected, 'got ' + r.status);
    }
  }

  // ---------- 4. dashboard pages ----------
  console.log('\n4. Dashboard pages');
  const noLogin = await request('GET', '/dashboard/admin', { redirect: 'manual' });
  check('Admin page without login redirects to the login page', noLogin.status === 302 && String(noLogin.location).startsWith('/login.html'));
  const wrongDash = await request('GET', '/dashboard/admin', { cookie: sessions.customer, redirect: 'manual' });
  check('Admin page as customer redirects to the customer dashboard', wrongDash.status === 302 && wrongDash.location === '/dashboard/customer');
  const rightDash = await request('GET', '/dashboard/chef', { cookie: sessions.chef, redirect: 'manual' });
  check('Chef page as chef opens (200)', rightDash.status === 200);

  // ---------- 5. registration rules ----------
  console.log('\n5. Registration');
  const email = 'test' + Date.now() + '@example.com';
  const weak = await request('POST', '/api/auth/register', {
    body: { first_name: 'Test', last_name: 'User', email, phone: '03001234567', password: 'abc', accept_terms: true }
  });
  check('Weak password is refused (400)', weak.status === 400);
  const noTerms = await request('POST', '/api/auth/register', {
    body: { first_name: 'Test', last_name: 'User', email, phone: '03001234567', password: 'Test@1234', accept_terms: false }
  });
  check('Registration without accepting policies is refused (400)', noTerms.status === 400);
  const hack = await request('POST', '/api/auth/register', {
    body: { first_name: 'Evil', last_name: 'Admin', email, phone: '03001234567', password: 'Test@1234', accept_terms: true, role: 'admin', role_id: 2 }
  });
  check('Public registration works', hack.status === 200, 'status ' + hack.status);
  const me = await request('GET', '/api/auth/me', { cookie: hack.cookie });
  check('Sending role=admin while registering still creates a CUSTOMER', me.data && me.data.user && me.data.user.role === 'customer');
  const adminTry = await request('GET', '/api/admin/summary', { cookie: hack.cookie });
  check('That new account cannot use the admin API (403)', adminTry.status === 403);
  const dup = await request('POST', '/api/auth/register', {
    body: { first_name: 'Test', last_name: 'User', email, phone: '03001234567', password: 'Test@1234', accept_terms: true }
  });
  check('Registering the same email twice is refused (409)', dup.status === 409);

  // ---------- 6. orders and input checks (nothing is saved) ----------
  console.log('\n6. Input checks');
  const emptyCart = await request('POST', '/api/customer/orders', { cookie: sessions.customer, body: { items: [] } });
  check('Empty cart is refused (400)', emptyCart.status === 400);
  const badItem = await request('POST', '/api/customer/orders', {
    cookie: sessions.customer,
    body: { items: [{ id: 999999, qty: 1 }], order_type: 'takeaway', name: 'Test', phone: '03001234567', payment: { method: 'cod' } }
  });
  check('Unknown dish is refused (400)', badItem.status === 400 || badItem.status === 409, 'got ' + badItem.status);
  const badQty = await request('POST', '/api/customer/orders', {
    cookie: sessions.customer,
    body: { items: [{ id: 1, qty: 0 }], order_type: 'takeaway', name: 'Test', phone: '03001234567', payment: { method: 'cod' } }
  });
  check('Quantity 0 is refused (400)', badQty.status === 400);
  const staffCreate = await request('POST', '/api/admin/staff', {
    cookie: sessions.customer,
    body: { first_name: 'Bad', last_name: 'Guy', email: 'bad@example.com', phone: '03001234567', role: 'admin', password: 'Test@1234' }
  });
  check('A customer cannot create staff accounts (403)', staffCreate.status === 403);

  console.log('\n----------------------------------------');
  console.log('Passed: ' + passed + '   Failed: ' + failed);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error('\nThe test could not run. Is the server running (npm start)?\n', err.message);
  process.exit(1);
});