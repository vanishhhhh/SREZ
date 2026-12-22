// Copied next to the QA fixtures by platform-admin-e2e.mjs --order.
import { test, expect } from '@playwright/test';
import { account, requireMVP, seedCatalog } from './mvp-fixtures';
import { syntheticDelivery } from './delivery-fixture';

test('one unpaid order splits into three independent brand orders', async ({
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const buyer = await account(request, 'buyer');
  const sellers = [];
  for (const [index, title] of ['Футболка', 'Джинсы', 'Куртка'].entries()) {
    const owner = await account(request, 'brand' + index);
    const { brand, products } = await seedCatalog(request, owner, 1);
    const price = (index + 1) * 500000;
    const updated = await request.patch('/api/products/' + products[0].id, {
      headers: owner.headers,
      data: { name: title, price_kopecks: price },
    });
    expect(updated.ok()).toBe(true);
    const cart = await request.post('/api/cart/items', {
      headers: buyer.headers,
      data: { product_variant_id: products[0].variant.id, quantity: 1 },
    });
    expect(cart.status()).toBe(200);
    sellers.push({ brand, owner, price });
  }
  const created = await request.post('/api/orders', {
    headers: buyer.headers,
    data: { delivery: syntheticDelivery },
  });
  expect(created.status()).toBe(201);
  const order = await created.json();
  expect(order.status).toBe('unpaid');
  expect(order.total_kopecks).toBe(3000000);
  const ids = new Set<number>();
  for (const [index, { brand, owner, price }] of sellers.entries()) {
    const url = '/api/workspace/brands/' + brand.id + '/orders';
    const feed = await (await request.get(url, { headers: owner.headers })).json();
    expect(feed.orders).toHaveLength(1);
    const id = feed.orders[0].id;
    ids.add(id);
    const detail = await (await request.get(url + '/' + id, { headers: owner.headers })).json();
    expect(detail.order.total_kopecks).toBe(price);
    expect(detail.items).toHaveLength(1);
    const foreign = sellers[(index + 1) % sellers.length].owner;
    expect((await request.get(url + '/' + id, { headers: foreign.headers })).status()).toBe(404);
    console.log({ order: order.id, brand: brand.id, suborder: id, kopecks: price });
  }
  expect(ids.size).toBe(3);
});
