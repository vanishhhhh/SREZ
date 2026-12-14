import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { fillDelivery, syntheticDelivery } from './delivery-fixture';

test('strict checkout snapshots a manual address after suggestion timeout', async ({
  page,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'addr');
  const buyer = await account(request, 'buy');
  const { products } = await seedCatalog(request, owner, 1);
  expect(
    (
      await request.post('/api/cart/items', {
        headers: buyer.headers,
        data: { product_variant_id: products[0].variant.id, quantity: 1 },
      })
    ).status(),
  ).toBe(200);
  expect((await request.post('/api/orders', { headers: buyer.headers, data: {} })).status()).toBe(
    400,
  );
  await login(page, buyer);
  let requestData: Record<string, unknown> | undefined;
  await page.route('**/api/checkout/address-suggestions', async (route) => {
    requestData = route.request().postDataJSON();
    await route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto('/cart');
  const city = page.getByLabel('Город или населённый пункт');
  await city.fill('Тестовое село');
  await expect(page.getByText('Подсказки недоступны. Введите адрес вручную.')).toBeVisible();
  expect(requestData).toEqual({ kind: 'city', query: 'Тестовое село' });
  await fillDelivery(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('checkout-address-desktop.png'), fullPage: true });
  const placed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v2/orders' && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: /Зарезервировать на 15 минут/ }).click();
  const response = await placed;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().delivery).toMatchObject(syntheticDelivery);
  expect(await response.text()).not.toMatch(/Тестовое село|Тест Покупатель|70000000000/);
  await expect(page).toHaveURL(/\/orders\/\d+$/);
});

test('street suggestions follow the selected city on mobile and discard stale results', async ({
  page,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'loc');
  const buyer = await account(request, 'mob');
  const { products } = await seedCatalog(request, owner, 1);
  expect(
    (
      await request.post('/api/cart/items', {
        headers: buyer.headers,
        data: { product_variant_id: products[0].variant.id, quantity: 1 },
      })
    ).status(),
  ).toBe(200);
  const requests: Record<string, unknown>[] = [];
  let releaseOld = () => {};
  const old = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  await page.route('**/api/checkout/address-suggestions', async (route) => {
    const data = route.request().postDataJSON();
    requests.push(data);
    if (data.kind === 'city') {
      await route.fulfill({
        json: {
          suggestions: [
            {
              label: 'Тестгород ' + data.query,
              city: data.query,
              region: 'Область ' + data.query,
              postal_code: '987654',
              city_scope: 'scope-' + data.query,
            },
          ],
        },
      });
    } else if (data.city_scope === 'scope-Первый') {
      await old;
      await route
        .fulfill({ json: { suggestions: [{ label: 'Старая улица', street: 'Старая улица' }] } })
        .catch(() => {});
    } else {
      await route.fulfill({
        json: { suggestions: [{ label: 'Новая улица', street: 'Новая улица' }] },
      });
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, buyer);
  await page.goto('/cart');
  const city = page.getByLabel('Город или населённый пункт');
  const street = page.getByLabel('Улица', { exact: true });
  await city.fill('Первый');
  await page.getByRole('button', { name: 'Тестгород Первый' }).click();
  const oldStreet = page.waitForRequest(
    (r) => r.url().endsWith('/checkout/address-suggestions') && r.postDataJSON().kind === 'street',
  );
  await street.fill('Лесная');
  await oldStreet;
  await expect(page.getByLabel('Индекс', { exact: true })).toHaveValue('');
  const addressFields = [
    ['Дом', '7'],
    ['Индекс', '654321'],
    ['Корпус', '2'],
    ['Строение', '3'],
    ['Квартира или офис', '19'],
  ];
  for (const [label, value] of addressFields) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByLabel('Имя получателя').fill(syntheticDelivery.recipient_name);
  await page.getByLabel('Телефон получателя').fill(syntheticDelivery.phone);
  await page.getByLabel('Комментарий к доставке').fill('Синтетический комментарий');
  await city.fill('Второй');
  await expect(page.getByLabel('Регион', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Тестгород Второй' }).click();
  await expect(street).toHaveValue('');
  await expect(page.getByLabel('Регион', { exact: true })).toHaveValue('Область Второй');
  for (const [label] of addressFields) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue('');
  }
  await expect(page.getByLabel('Имя получателя')).toHaveValue(syntheticDelivery.recipient_name);
  await expect(page.getByLabel('Телефон получателя')).toHaveValue(syntheticDelivery.phone);
  await expect(page.getByLabel('Комментарий к доставке')).toHaveValue('Синтетический комментарий');
  await street.fill('Новая');
  await page.getByRole('button', { name: 'Новая улица' }).click();
  releaseOld();
  await expect(street).toHaveValue('Новая улица');
  await expect(page.getByText('Старая улица')).toHaveCount(0);
  expect(requests).toContainEqual({ kind: 'street', query: 'Новая', city_scope: 'scope-Второй' });
  await page.getByLabel('Дом', { exact: true }).fill('5');
  await page.getByLabel('Индекс', { exact: true }).fill('123456');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('checkout-address-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: /Зарезервировать на 15 минут/ }).click();
  await expect(page).toHaveURL(/\/orders\/\d+$/);
});
