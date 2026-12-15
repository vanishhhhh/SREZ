import { expect, test } from '@playwright/test';
import { syntheticDelivery } from './delivery-fixture';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';

test('workspace inventory shows legacy availability and unknown balances on desktop and mobile', async ({
  page,
  request,
  browser,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'inv');
  const staff = await account(request, 'staff');
  const buyer = await account(request, 'buy');
  const { brand, products } = await seedCatalog(request, owner, 2);
  const [first, second] = products;
  const ownerHeaders = owner.headers;
  const staffHeaders = staff.headers;
  const buyerHeaders = buyer.headers;
  const workspace = '/studio/brands/' + brand.id;
  const detail = `/api/workspace/brands/${brand.id}/inventory/variants/${first.variant.id}`;
  expect(
    (
      await request.patch(
        `/api/products/${second.id}/colors/${second.color.id}/variants/${second.variant.id}`,
        {
          headers: ownerHeaders,
          data: { stock: 12 },
        },
      )
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post(`/api/brands/${brand.id}/invitations`, {
        headers: ownerHeaders,
        data: { username: staff.username, grants: ['support'] },
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await request.post(`/api/brands/${brand.id}/invitations/accept`, {
        headers: staffHeaders,
        data: {},
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post('/api/cart/items', {
        headers: buyerHeaders,
        data: { quantity: 1, product_variant_id: first.variant.id },
      })
    ).status(),
  ).toBe(200);
  const checkout = await request.post('/api/orders', {
    headers: buyerHeaders,
    data: { delivery: syntheticDelivery },
  });
  expect(checkout.status()).toBe(201);
  const { id } = await checkout.json();
  expect(await (await request.get(detail, { headers: ownerHeaders })).json()).toMatchObject({
    available: 4,
    on_hand: null,
    held: null,
    allocated: null,
    reconciliation: 'unreconciled',
  });

  await login(page, owner);
  await page.goto(workspace);
  await page.getByRole('link', { name: 'Склад', exact: true }).click();
  const firstGroup = page.locator('.stock-group').filter({ hasText: first.name });
  const firstItem = firstGroup.getByRole('link');
  await expect(firstItem).toBeHidden();
  await firstGroup.locator('summary').click();
  await expect(firstItem).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: second.name })).toBeVisible();
  await expect(firstItem.getByText('Неизвестно')).toHaveCount(3);
  await page.getByLabel('Остаток', { exact: true }).selectOption('true');
  await page.getByLabel('Складской учёт', { exact: true }).selectOption('unreconciled');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.locator('summary').filter({ hasText: second.name })).toHaveCount(0);
  await firstGroup.locator('summary').press('Enter');
  await expect(firstItem.getByText('Низкий остаток')).toBeVisible();
  await page.screenshot({ path: info.outputPath('inventory-desktop.png'), fullPage: true });

  expect(
    (
      await request.post(`/api/orders/${id}/cancel`, {
        headers: buyerHeaders,
        data: {},
      })
    ).status(),
  ).toBe(200);
  expect(await (await request.get(detail, { headers: staffHeaders })).json()).toMatchObject({
    available: 5,
    held: null,
  });
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  try {
    const mobilePage = await mobile.newPage();
    await login(mobilePage, staff);
    await mobilePage.goto(workspace + '?tab=inventory');
    const mobileGroup = mobilePage.locator('.stock-group').filter({ hasText: first.name });
    await mobileGroup.locator('summary').click();
    await mobileGroup.getByRole('link').click();
    await expect(
      mobilePage.getByRole('heading', { name: 'Остатки по размеру и цвету' }),
    ).toBeVisible();
    await expect(mobilePage.getByText('Учёт не настроен', { exact: true })).toBeVisible();
    await expect(mobilePage.getByText('Движений пока нет')).toBeVisible();
    await expect(mobilePage.getByText('Неизвестно')).toHaveCount(3);
    await expect(mobilePage.getByRole('button', { name: /сверить|корректировка/i })).toHaveCount(0);
    expect(
      await mobilePage.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await mobilePage.evaluate(() => window.scrollTo(0, 0));
    await mobilePage.screenshot({ path: info.outputPath('inventory-mobile.png'), fullPage: true });
    await mobilePage.getByRole('link', { name: 'К списку склада' }).click();
    await expect(mobilePage.getByRole('heading', { name: 'Склад' })).toBeVisible();
  } finally {
    await mobile.close();
  }
});
