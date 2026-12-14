import { syntheticDelivery } from './delivery-fixture';
import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';

test('two-brand checkout is isolated in each brand workspace', async ({
  page,
  browser,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const firstOwner = await account(request, 'first');
  const secondOwner = await account(request, 'second');
  const support = await account(request, 'staff');
  const buyer = await account(request, 'buyer');
  const a = await seedCatalog(request, firstOwner, 1);
  const b = await seedCatalog(request, secondOwner, 1);
  const createOrder = async (variants: number[]) => {
    for (const id of variants) {
      const response = await request.post('/api/cart/items', {
        headers: buyer.headers,
        data: { product_variant_id: id, quantity: 1 },
      });
      expect(response.ok()).toBe(true);
    }
    const response = await request.post('/api/orders', {
      headers: buyer.headers,
      data: { delivery: syntheticDelivery },
    });
    expect(response.status()).toBe(201);
  };
  await createOrder([a.products[0].variant.id, b.products[0].variant.id]);
  await createOrder([a.products[0].variant.id]);
  const invite = await request.post(`/api/brands/${b.brand.id}/invitations`, {
    headers: secondOwner.headers,
    data: { username: support.username, grants: ['support'] },
  });
  expect(invite.status()).toBe(201);
  expect(
    (
      await request.post(`/api/brands/${b.brand.id}/invitations/accept`, {
        headers: support.headers,
        data: {},
      })
    ).status(),
  ).toBe(200);
  const endpoint = (id: number) => `/api/workspace/brands/${id}/orders`;
  expect((await request.get(endpoint(a.brand.id))).status()).toBe(401);
  expect((await request.get(endpoint(a.brand.id), { headers: support.headers })).status()).toBe(
    404,
  );
  const pageA = await (
    await request.get(endpoint(a.brand.id) + '?limit=1', { headers: firstOwner.headers })
  ).json();
  const pageB = await (
    await request.get(endpoint(b.brand.id), { headers: support.headers })
  ).json();
  expect(pageA.orders).toHaveLength(1);
  expect(pageA.next_cursor).toBeTruthy();
  const next = await (
    await request.get(endpoint(a.brand.id) + '?limit=1&cursor=' + pageA.next_cursor, {
      headers: firstOwner.headers,
    })
  ).json();
  expect(next.orders).toHaveLength(1);
  expect(next.orders[0].id).not.toBe(pageA.orders[0].id);
  expect(
    (
      await request.get(endpoint(b.brand.id) + '?cursor=' + pageA.next_cursor, {
        headers: support.headers,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.get(endpoint(a.brand.id) + '/' + pageB.orders[0].id, {
        headers: firstOwner.headers,
      })
    ).status(),
  ).toBe(404);
  const exact = await (
    await request.get(endpoint(a.brand.id) + '?number=' + next.orders[0].id, {
      headers: firstOwner.headers,
    })
  ).json();
  expect(exact.orders.map((order: { id: number }) => order.id)).toEqual([next.orders[0].id]);
  const future = await (
    await request.get(endpoint(a.brand.id) + '?from=2100-01-01', { headers: firstOwner.headers })
  ).json();
  expect(future.orders).toEqual([]);
  const detail = await (
    await request.get(endpoint(b.brand.id) + '/' + pageB.orders[0].id, { headers: support.headers })
  ).json();
  expect(detail.items.map((item: { product_name: string }) => item.product_name)).toEqual([
    b.products[0].name,
  ]);
  expect(detail.order.total_kopecks).toBe(b.products[0].price_kopecks);
  expect(JSON.stringify(detail)).not.toMatch(
    /user_id|provider_id|refund_amount|buyer|@example|order_id/,
  );
  const searched = await (
    await request.get(endpoint(a.brand.id) + '?' + new URLSearchParams({ q: b.products[0].name }), {
      headers: firstOwner.headers,
    })
  ).json();
  expect(searched.orders).toEqual([]);

  await login(page, firstOwner);
  await page.goto(`/studio/brands/${a.brand.id}?tab=orders`);
  await page.getByLabel('Название товара').fill(a.products[0].name);
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.getByRole('link', { name: /Заказ №/ })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('brand-orders-desktop.png'), fullPage: true });
  await page
    .getByRole('link', { name: /Заказ №/ })
    .first()
    .click();
  await expect(page.getByText(a.products[0].name, { exact: true })).toBeVisible();
  await expect(page.getByText(b.products[0].name, { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'К списку заказов' }).click();
  await expect(page.getByLabel('Название товара')).toHaveValue(a.products[0].name);

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  try {
    const mobilePage = await mobile.newPage();
    await login(mobilePage, support);
    await mobilePage.goto(`/studio/brands/${b.brand.id}?tab=orders`);
    await mobilePage.getByRole('link', { name: /Заказ №/ }).click();
    await expect(mobilePage.getByText(b.products[0].name, { exact: true })).toBeVisible();
    await expect(mobilePage.locator('.brand-order-item img')).toBeVisible();
    expect(
      await mobilePage.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await mobilePage.screenshot({
      path: info.outputPath('brand-orders-mobile.png'),
      fullPage: true,
    });
    expect(
      (
        await request.post('/api/products/' + b.products[0].id + '/hide', {
          headers: secondOwner.headers,
          data: {},
        })
      ).status(),
    ).toBe(200);
    await mobilePage.reload();
    await expect(mobilePage.getByText(b.products[0].name, { exact: true })).toBeVisible();
    await expect(mobilePage.locator('.brand-order-item img')).toHaveCount(0);
  } finally {
    await mobile.close();
  }
});
