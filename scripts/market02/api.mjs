import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
assert.equal(
  docker('context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}'),
  'npipe:////./pipe/dockerDesktopLinuxEngine',
);
assert.equal(
  docker('--context', 'desktop-linux', 'port', 'srez-platform-market-qa-frontend-1', '8080'),
  '127.0.0.1:5186',
);
const origin = 'http://localhost:5186';
const seed = readFileSync(new URL('../../.env.platform-market', import.meta.url), 'utf8').match(
  /^QA02_LOGIN_SEED=([0-9A-F]{64})\r?$/m,
)?.[1];
assert.ok(seed);
async function login(identifier) {
  const password = createHmac('sha256', Buffer.from(seed, 'hex'))
    .update(identifier)
    .digest('hex')
    .toUpperCase();
  const response = await fetch('http://127.0.0.1:5186/api/auth/login', {
    redirect: 'error',
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  assert.equal(response.status, 200, identifier + ' login');
  const { access_token } = await response.json();
  assert.ok(access_token);
  return access_token;
}
async function get(path, token, status = 200) {
  const response = await fetch('http://127.0.0.1:5186/api/v2/' + path, {
    redirect: 'error',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  assert.equal(response.status, status, path);
  if (status === 200) return response.json();
}
const buyer = await login('qa02_buyer_01');
const order = await get('orders/1', buyer);
assert.equal(order.net_kopecks, '3000000');
assert.equal(order.status, 'paid');
assert.equal(order.items.length, 3);
assert.deepEqual(Object.keys(order.brands), ['1', '2', '3']);
for (const id of [1, 2, 3]) assert.equal(order.brands[id].net_kopecks, String(id * 500000));
const owners = [];
for (const letter of ['a', 'b', 'c']) owners.push(await login('qa02_owner_' + letter));
const admin = await login('qa02_admin');
const finance = await login('qa02_finance');
for (let id = 1; id <= 3; id++) {
  const path = 'workspace/brands/' + id + '/orders/';
  const own = owners[id - 1];
  const detail = await get(path + id, own);
  assert.equal(detail.order.net_kopecks, String(id * 500000));
  assert.equal(detail.items.length, 1);
  assert.equal(detail.items[0].product_name, ['Футболка', 'Джинсы', 'Куртка'][id - 1]);
  assert.equal(detail.order.payment_state, 'paid');
  assert.equal(detail.order.sandbox, true);
  assert.ok(
    !/user_id|provider_id|order_id|refund_amount|buyer|@example|qa02-sim/.test(
      JSON.stringify(detail),
    ),
  );
  await get(path + id, null, 401);
  for (const other of [...owners, buyer, admin, finance]) {
    if (other !== own) await get(path + id, other, 404);
  }
  for (const foreign of [1, 2, 3]) if (foreign !== id) await get(path + foreign, own, 404);
}
const a = 'workspace/brands/1/orders/';
const promo = await get(a + '9', owners[0]);
assert.equal(promo.order.promo_code, 'QA02-400');
assert.equal(promo.order.discount_kopecks, '40000');
assert.equal(promo.order.net_kopecks, '360000');
for (const [id, state] of [
  [14, 'partially_refunded'],
  [17, 'pending'],
  [18, 'manual_review'],
  [24, 'refunded'],
]) {
  assert.equal((await get(a + id, owners[0])).order.payment_state, state);
}
console.log(
  'PASS API v2: buyer, owners, platform staff, tenant isolation, promo and payment projections',
);

async function platform(path, token = admin, status = 200) {
  const response = await fetch('http://127.0.0.1:5186/api/admin/' + path, {
    redirect: 'error',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.text();
  assert.ok(!/provider_id|return_url|redirect_url|token"\s*:|password|buyer|@example|qa02-sim|address|phone/i.test(body), path);
  if (token) assert.ok(!body.includes(token), path);
  if (status === 200) return JSON.parse(body);
}
for (const path of ['me', 'dashboard', 'orders', 'orders/1', 'brands', 'brands/1','brand-options']) {
  await platform(path, null, 401);
  for (const token of [...owners, buyer]) await platform(path, token, 403);
}
assert.equal((await platform('me')).role, 'platform_admin');
assert.equal((await platform('me', finance)).role, 'finance_operator');
await platform('dashboard', finance, 403);
await platform('brands', finance, 403);
await platform('brand-options',finance,403);
for(let n=2;n<=10;n++){
  const customer=await login('qa02_buyer_'+String(n).padStart(2,'0'));
  await platform('me',customer,403);
}
const options=await platform('brand-options?limit=2');
assert.equal(options.items.length,2);
assert.deepEqual(Object.keys(options.items[0]).sort(),['id','name']);
await platform('orders/1', finance);
const dashboard = await platform('dashboard');
assert.equal(dashboard.brands, 3);
assert.equal(dashboard.orders, 30);
assert.equal(dashboard.trend.reduce((n, d) => n + d.orders, 0), 30);
assert.equal(dashboard.cancelled_orders, 1);
assert.equal(dashboard.orders_with_refunds, 4);
assert.equal(dashboard.manual_review_orders, 1);
assert.equal(dashboard.confirmed_test_payments, 0);
assert.equal(dashboard.test_turnover_kopecks, '0');
assert.equal(dashboard.simulated_payments, 25);
assert.equal(dashboard.simulated_turnover_kopecks, '41728398');
const control = await platform('orders/1');
assert.equal(control.payment_basis, 'simulation');
assert.equal(control.total_kopecks, '3000000');
assert.equal(control.brand_count, 3);
assert.equal(control.brand_orders.length, 3);
assert.ok(control.events.some((event) => event.kind === 'order.paid'));
for (const id of [1, 2, 3]) {
  const b = control.brand_orders[id - 1];
  assert.equal(b.id, id);
  assert.equal(b.brand_id, id);
  assert.equal(b.total_kopecks, String(id * 500000));
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].unit_price_kopecks, b.total_kopecks);
  assert.equal(b.items[0].quantity, 1);
  assert.equal(b.items[0].product_name, ['Футболка', 'Джинсы', 'Куртка'][id - 1]);
}
async function search(query, expected) {
  const page = await platform('orders?' + query);
  assert.deepEqual(page.items.map((row) => row.id), expected, query);
}
await search('order_id=1', [1]);
await search('brand_order_id=2&brand_id=2&status=paid&payment_state=paid', [1]);
await search('brand_order_id=2&brand_id=1', []);
await search('order_id=1&status=cancelled', []);
await search('status=cancelled', [8]);
await search('payment_state=manual_review', [12]);
await search('payment_state=pending', [13, 11]);
await search('payment_state=partially_refunded', [14, 10]);
await search('payment_state=refunded', [15, 9]);
await search('until=2000-01-01', []);
await search('from=2000-01-01&until=2100-01-01&order_id=1', [1]);
for (const filter of ['from=2026-02-29', 'status=unknown', 'cursor=-2', 'limit=0', 'limit=51', 'limit=2&limit=1']) {
  await platform('orders?' + filter, admin, 400);
}
const discounted = (await platform('orders/6')).brand_orders[0];
assert.equal(discounted.discount_kopecks, '40000');
assert.equal(discounted.total_kopecks, '360000');
assert.equal(discounted.items[0].quantity, 2);
const partial = await platform('orders/10');
assert.equal(partial.refunded_kopecks, '1000000');
assert.equal(partial.refunds[0].confirmed, true);
assert.equal((await platform('orders/11')).capture_verified, false);
assert.equal((await platform('orders/12')).capture_verified, false);
async function traverse(path, limit, count) {
  let cursor;
  const rows = [];
  do {
    const page = await platform(path + '?limit=' + limit + (cursor ? '&cursor=' + cursor : ''));
    assert.ok(page.items.length > 0 && page.items.length <= limit);
    rows.push(...page.items);
    assert.ok(rows.length <= count);
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(rows.map((row) => row.id), Array.from({ length: count }, (_, i) => count - i));
  return rows;
}
const parents = await traverse('orders', 7, 30);
const brands = await traverse('brands', 2, 3);
assert.equal(parents.filter((o) => o.capture_verified).reduce((sum, o) => sum + BigInt(o.total_kopecks), 0n), 41728398n);
assert.equal(brands.reduce((sum, b) => sum + BigInt(b.simulated_turnover_kopecks), 0n), 41728398n);
for (const b of brands) {
  assert.equal(b.products, 5);
  assert.equal(b.test_turnover_kopecks, '0');
  assert.deepEqual(await platform('brands/' + b.id), b);
  const filtered = await platform('orders?limit=50&brand_id=' + b.id);
  assert.equal(filtered.items.length, b.orders);
}
console.log('PASS platform API: 30 parents, control #1 RUB 5000 + 10000 + 15000, filters, pagination, permissions, 25 simulations, 0 provider captures');
