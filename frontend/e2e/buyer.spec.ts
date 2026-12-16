import { fillDelivery, syntheticDelivery } from './delivery-fixture';
import { verifyFixtureAccount } from './verification-fixture';
import { uploadInUI, qaProject } from './mvp-fixtures';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { fixturePNG, uploadFixture } from './media-fixture';

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    process.env.SREZ_BUYER_E2E_LIVE !== '1',
    'Explicit isolated buyer test environment required.',
  );
  expect(new URL(baseURL!).origin).toBe('http://localhost:5175');
});
const password = 'SREZ integration local password 123';
async function account(api: APIRequestContext, origin: string) {
  const username =
    'buyer_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const registered = await api.post('/api/auth/register', {
    headers: { Origin: origin },
    data: {
      username,
      email: username + '@example.com',
      display_name: 'Автор SREZ',
      password,
      agreement_accepted: true,
      agreement_version: '2026-12-07',
    },
  });
  expect(registered.status()).toBe(201);
  await verifyFixtureAccount(api, username + '@example.com');
  const logged = await api.post('/api/auth/login', {
    headers: { Origin: origin },
    data: { identifier: username, password },
  });
  expect(logged.status()).toBe(200);
  return { username, token: (await logged.json()).access_token as string };
}
async function seed(api: APIRequestContext, token: string, brandName = 'Городская форма') {
  const headers = { Authorization: 'Bearer ' + token };
  const write = async (path: string, data: unknown, method = 'POST') => {
    const r = await api.fetch('/api' + path, { method, headers, data });
    expect(r.ok(), method + ' ' + path + ' ' + r.status()).toBe(true);
    return r.json();
  };
  const brand = await write('/brands', {
    name: brandName,
    slug: 'city-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
  });
  await write(
    '/brands/' + brand.id,
    { description: 'Независимый бренд. Вещи для города.' },
    'PATCH',
  );
  await uploadFixture(api, token, { purpose: 'brand_logo', brand_id: brand.id });
  await write('/brands/' + brand.id + '/publish', {});
  const p = await write('/products', {
    brand_id: brand.id,
    name: 'Худи Точка',
    description: 'Свободная форма, плотный хлопок.',
    price_kopecks: 355050,
    category: 'hoodie',
    materials: ['Хлопок 100%'],
  });
  const c = await write(`/products/${p.id}/colors`, { color: 'Графит' });
  const v = await write(`/products/${p.id}/colors/${c.id}/variants`, {
    size: 'M',
    stock: 8,
    sku: 'LOCAL-' + p.id,
  });
  await write(`/products/${p.id}/colors/${c.id}/variants`, { size: 'L', stock: 0 });
  await uploadFixture(api, token, { purpose: 'product_image', product_id: p.id, color_id: c.id });
  await write(`/products/${p.id}/publish`, {});
  return { brand, product: p, color: c, variant: v, headers };
}
async function login(page: Page, username: string) {
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill(username);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
}
async function stock(api: APIRequestContext, id: number) {
  const r = await api.get('/api/products/' + id);
  expect(r.status()).toBe(200);
  return (await r.json()).colors[0].variants.find((v: { size: string }) => v.size === 'M')
    .stock as number;
}

test('buyer: real login → favorite → cart quantity/remove → unpaid reserve → cancel → restored stock/history', async ({
  page,
  playwright,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, origin);
    const data = await seed(api, user.token);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await login(page, user.username);
    await page.goto('/products/' + data.product.id);
    await page.getByRole('button', { name: 'Добавить в избранное', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Удалить из избранного', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.getByRole('button', { name: 'Добавить в корзину', exact: false }),
    ).toBeDisabled();
    await page
      .getByRole('group', { name: 'Размер', exact: true })
      .getByRole('button', { name: 'M', exact: true })
      .click();
    await page.getByRole('button', { name: 'Добавить в корзину', exact: false }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Добавлено в корзину' })).toBeVisible();
    expect(await stock(api, data.product.id)).toBe(8);
    await page.getByRole('link', { name: /^Избранное:/ }).click();
    await expect(page.locator('.product-tile h3')).toHaveText(['Худи Точка']);
    await page.getByRole('link', { name: /^Корзина:/ }).click();
    await expect(page.locator('.cart-line')).toHaveCount(1);
    const quantity = page.locator('.quantity-form input');
    await quantity.fill('2');
    const updateResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        /^\/api\/v2\/cart\/items\/\d+$/.test(new URL(response.url()).pathname),
    );
    await page.getByRole('button', { name: 'Обновить', exact: true }).click();
    const updated = await updateResponse;
    expect(updated.status()).toBe(200);
    expect((await updated.json()).items[0].quantity).toBe(2);
    await expect(page.locator('.cart-total strong')).toContainText('7 101');
    await page.getByRole('button', { name: 'Удалить позицию', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Пока ни одной вещи' })).toBeVisible();
    await page.goto('/products/' + data.product.id);
    await page
      .getByRole('group', { name: 'Размер', exact: true })
      .getByRole('button', { name: 'M', exact: true })
      .click();
    await page.getByLabel('Количество товара').fill('2');
    await page.getByRole('button', { name: 'Добавить в корзину', exact: false }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Добавлено в корзину' })).toBeVisible();
    await page.goto('/cart');
    await fillDelivery(page);
    const reserve = page.getByRole('button', { name: /Зарезервировать на 15 минут/ });
    await expect(reserve).toBeEnabled();
    let ordersPosted = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/v2/orders' && r.method() === 'POST') {
        ordersPosted++;
        expect(r.postDataJSON()).toMatchObject({ delivery: syntheticDelivery });
      }
    });
    await reserve.click({ clickCount: 2 });
    await expect(page).toHaveURL(/\/orders\/\d+$/);
    expect(ordersPosted).toBe(1);
    await expect(page.locator('.order-status')).toHaveText('Неоплаченный резерв');
    expect(await stock(api, data.product.id)).toBe(6);
    const id = new URL(page.url()).pathname.split('/').at(-1)!;
    const actual = await (await api.get('/api/orders/' + id, { headers: data.headers })).json();
    expect(actual.status).toBe('unpaid');
    expect(Date.parse(actual.cancel_before) - Date.parse(actual.created_at)).toBe(15 * 60 * 1000);
    const payment = await api.get('/api/orders/' + id + '/payment', { headers: data.headers });
    expect(payment.status()).toBe(200);
    expect(await payment.json()).toMatchObject({ enabled: false, can_pay: false });
    await page.getByRole('button', { name: 'Отменить резерв', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Отменить резерв', exact: true })
      .click();
    await expect(page.locator('.order-status')).toHaveText('Резерв отменён');
    expect(await stock(api, data.product.id)).toBe(8);
    const again = await api.post('/api/orders/' + id + '/cancel', {
      headers: data.headers,
      data: {},
    });
    expect(again.status()).toBe(200);
    expect(await stock(api, data.product.id)).toBe(8);
    await page.getByRole('link', { name: 'Все заказы', exact: true }).click();
    await expect(page.locator('.order-card')).toHaveCount(1);
    await expect(page.locator('.order-card')).toContainText('Резерв отменён');
    await page.reload();
    await expect(page.locator('.order-card')).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
    await page.screenshot({ path: 'test-results/buyer-orders-mobile.jpg', fullPage: true });
    expect(
      await page.evaluate(
        () => Object.keys(localStorage).length + Object.keys(sessionStorage).length,
      ),
    ).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await api.dispose();
  }
});

test('media/PVM: file uploads for avatar, brand logo/banner and product images preserve auth and stable image IDs', async ({
  page,
  playwright,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, origin);
    const data = await seed(api, user.token);
    await login(page, user.username);
    await page.getByRole('link', { name: 'Редактировать профиль' }).click();
    await page.getByLabel('Имя', { exact: true }).fill('Автор интеграции');
    let profileBody: unknown;
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && new URL(r.url()).pathname === '/api/profile')
        profileBody = r.postDataJSON();
    });
    await page.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
    await expect(page.locator('.account-summary h2')).toHaveText('Автор интеграции');
    expect(profileBody).toEqual({ display_name: 'Автор интеграции' });
    const file = { name: 'srez.png', mimeType: 'image/png', buffer: fixturePNG() };
    await page.getByLabel('Загрузить аватар').setInputFiles({
      ...file,
      buffer: file.buffer.subarray(0, 14),
    });
    await page.getByRole('button', { name: 'Загрузить фотографию', exact: true }).click();
    await expect(
      page.getByText('Не удалось загрузить аватар. Файл повреждён.', { exact: false }),
    ).toBeVisible();
    await uploadInUI(page, 'Загрузить аватар', 75, file);
    await expect(page.getByRole('button', { name: 'Удалить аватар', exact: true })).toBeVisible();
    await expect(page.locator('.account-summary img')).toHaveAttribute('src', /^blob:/);
    const profile = await (await api.get('/api/profile', { headers: data.headers })).json();
    expect(profile.avatar_url).toMatch(/^\/media\/assets\/\d+\/content$/);
    expect((await api.get(profile.avatar_url)).status()).toBe(404);
    await page.goto('/studio/brands/' + data.brand.id + '?tab=settings');
    await uploadInUI(page, 'Загрузить логотип', 75, file);
    await expect(page.locator('.toast')).toContainText('Фотография сохранена');
    await uploadInUI(page, 'Загрузить баннер', 75, file);
    await expect(page.getByRole('button', { name: 'Удалить баннер', exact: true })).toBeVisible();
    const readManagedBrand = async () => {
      const response = await api.get('/api/brands/' + data.brand.id + '/manage', {
        headers: data.headers,
      });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const originalBrand = await readManagedBrand();
    await uploadInUI(page, 'Загрузить баннер', 110, { ...file, buffer: fixturePNG(110) });
    const updatedBrand = await readManagedBrand();
    expect(updatedBrand.banner_url).toMatch(/^\/media\/assets\/\d+\/content$/);
    expect(updatedBrand.banner_url).not.toBe(originalBrand.banner_url);
    expect(updatedBrand.logo_url).toBe(originalBrand.logo_url);
    await page.getByLabel(/^Название бренда/).fill('Городская форма новая');
    let brandBody: Record<string, unknown> | undefined;
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && new URL(r.url()).pathname === '/api/brands/' + data.brand.id)
        brandBody = r.postDataJSON();
    });
    await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Настройки бренда сохранены');
    expect(brandBody).not.toHaveProperty('logo_url');
    expect(brandBody).not.toHaveProperty('banner_url');
    await page.goto(`/studio/brands/${data.brand.id}/products/${data.product.id}`);
    await expect(page.locator('.editor-image')).toHaveCount(1);
    await uploadInUI(page, 'Добавить фотографию', 75, file);
    await expect(page.locator('.editor-image')).toHaveCount(2);
    const first = await (
      await api.get(`/api/products/${data.product.id}/colors/${data.color.id}/images`, {
        headers: data.headers,
      })
    ).json();
    await page.getByRole('button', { name: 'Заменить фото 1', exact: true }).click();
    const replacementDone = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().includes('/media/uploads/'),
    );
    await uploadInUI(page, 'Заменить фото 1', 110, { ...file, buffer: fixturePNG(110) });
    expect((await replacementDone).status()).toBe(200);
    await expect(page.locator('.toast')).toContainText('Фотография сохранена');
    const replaced = await (
      await api.get(`/api/products/${data.product.id}/colors/${data.color.id}/images`, {
        headers: data.headers,
      })
    ).json();
    expect(replaced[0].id).toBe(first[0].id);
    expect(replaced[0].media_id).not.toBe(first[0].media_id);
    await page.getByRole('button', { name: 'Переместить фото 2 раньше', exact: true }).click();
    await expect(page.locator('.toast')).toContainText('Порядок фотографий изменён');
    await page.goto('/products/' + data.product.id);
    await expect(page.locator('.product-gallery > .media')).toHaveAttribute(
      'data-media-src',
      /^\/media\/assets\/\d+\/content$/,
    );
    const content = await api.get(replaced[0].url);
    expect(content.status()).toBe(200);
    expect(content.headers()['content-type']).toMatch(/^image\/(png|jpeg)/);
    expect(content.headers()['x-content-type-options']).toBe('nosniff');
  } finally {
    await api.dispose();
  }
});

test('buyer API: concurrent last-stock reservations, ownership, invalid quantity and price recheck', async ({
  playwright,
  baseURL,
  page,
}) => {
  const origin = new URL(baseURL!).origin;
  const a = await playwright.request.newContext({ baseURL }),
    b = await playwright.request.newContext({ baseURL });
  try {
    const first = await account(a, origin),
      second = await account(b, origin);
    const data = await seed(a, first.token);
    const secondHeaders = { Authorization: 'Bearer ' + second.token };
    await a.patch(
      `/api/products/${data.product.id}/colors/${data.color.id}/variants/${data.variant.id}`,
      { headers: data.headers, data: { stock: 1 } },
    );
    expect(
      (
        await a.post('/api/cart/items', {
          headers: data.headers,
          data: { product_variant_id: data.variant.id, quantity: 0 },
        })
      ).status(),
    ).toBe(400);
    await a.post('/api/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    await b.post('/api/cart/items', {
      headers: secondHeaders,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    const results = await Promise.all([
      a.post('/api/orders', { headers: data.headers, data: { delivery: syntheticDelivery } }),
      b.post('/api/orders', { headers: secondHeaders, data: { delivery: syntheticDelivery } }),
    ]);
    expect(results.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect(await stock(a, data.product.id)).toBe(0);
    const winner = results[0].status() === 201 ? 0 : 1;
    const order = await results[winner].json();
    const winnerAPI = winner === 0 ? a : b,
      winnerHeaders = winner === 0 ? data.headers : secondHeaders,
      loserAPI = winner === 0 ? b : a,
      loserHeaders = winner === 0 ? secondHeaders : data.headers;
    expect(
      (await loserAPI.get('/api/orders/' + order.id, { headers: loserHeaders })).status(),
    ).toBe(404);
    expect(
      (
        await loserAPI.post('/api/orders/' + order.id + '/cancel', {
          headers: loserHeaders,
          data: {},
        })
      ).status(),
    ).toBe(404);
    await winnerAPI.post('/api/orders/' + order.id + '/cancel', {
      headers: winnerHeaders,
      data: {},
    });
    expect(await stock(a, data.product.id)).toBe(1);
    const remainingCart = await (await a.get('/api/cart', { headers: data.headers })).json();
    for (const item of remainingCart.items)
      await a.delete('/api/cart/items/' + item.id, { headers: data.headers });
    await login(page, first.username);
    await page.goto('/products/' + data.product.id);
    await page
      .getByRole('group', { name: 'Размер', exact: true })
      .getByRole('button', { name: 'M', exact: true })
      .click();
    await page.getByRole('button', { name: 'Добавить в корзину', exact: false }).click();
    await expect(page.locator('.toast')).toContainText(/Добавлено|Недостаточно/);
    await page.goto('/cart');
    await expect(page.locator('.cart-line')).toHaveCount(1);
    const patch = await a.patch('/api/products/' + data.product.id, {
      headers: data.headers,
      data: { price_kopecks: 400000 },
    });
    expect(patch.status()).toBe(200);
    let posted = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v2/orders') posted++;
    });
    await fillDelivery(page);
    await page.getByRole('button', { name: /Зарезервировать на 15 минут/ }).click();
    await expect(
      page
        .locator('.cart-summary .notice--error')
        .filter({ hasText: 'Корзина или цена изменилась' }),
    ).toBeVisible();
    expect(posted).toBe(0);
    await expect(page.locator('.cart-total strong')).toContainText('4 000');
  } finally {
    await a.dispose();
    await b.dispose();
  }
});

test('ambiguous checkout: committed reserve with lost response is discovered in history without a second POST', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    await api.post('/api/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    await login(page, user.username);
    await page.goto('/cart');
    await expect(page.locator('.cart-line')).toHaveCount(1);
    let attempts = 0;
    await page.route('**/api/v2/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      attempts++;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort();
    });
    await fillDelivery(page);
    await page.getByRole('button', { name: /Зарезервировать на 15 минут/ }).click();
    await expect(
      page.locator('#main .notice--error').filter({ hasText: 'Резерв мог быть создан' }),
    ).toBeVisible();
    expect(attempts).toBe(1);
    expect(await stock(api, data.product.id)).toBe(7);
    await page.getByRole('link', { name: 'Проверьте историю заказов', exact: true }).click();
    await expect(page.locator('.order-card')).toHaveCount(1);
    await expect(page.locator('.order-status')).toHaveText('Неоплаченный резерв');
    expect(attempts).toBe(1);
    const orders = await (await api.get('/api/orders', { headers: data.headers })).json();
    await api.post('/api/orders/' + orders[0].id + '/cancel', { headers: data.headers, data: {} });
  } finally {
    await api.dispose();
  }
});

test('reservation expiry: server releases only a newly created isolated test order and UI refreshes its status', async ({
  page,
  playwright,
  baseURL,
}) => {
  test.skip(
    process.env.SREZ_EXPIRY_DB !== `${qaProject}-db-1`,
    'Requires the explicitly named isolated database.',
  );
  expect(new URL(baseURL!).origin).toBe('http://localhost:5175');
  const { execFileSync } = await import('node:child_process');
  const project = execFileSync(
    'docker',
    [
      'inspect',
      `${qaProject}-db-1`,
      '--format',
      '{{index .Config.Labels "com.docker.compose.project"}}',
    ],
    { encoding: 'utf8' },
  ).trim();
  expect(project).toBe(qaProject);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    const profile = await (await api.get('/api/profile', { headers: data.headers })).json();
    await api.post('/api/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 2 },
    });
    const created = await api.post('/api/orders', {
      headers: data.headers,
      data: { delivery: syntheticDelivery },
    });
    expect(created.status()).toBe(201);
    const order = await created.json();
    expect(Number.isSafeInteger(order.id) && Number.isSafeInteger(profile.id)).toBe(true);
    expect(await stock(api, data.product.id)).toBe(6);
    await login(page, user.username);
    await page.goto('/orders/' + order.id);
    await expect(page.locator('.order-status')).toHaveText('Неоплаченный резерв');
    // Test-only clock fixture on this exact newly created order. No status/stock is
    // set by the frontend: the existing Go expiry worker performs the transition.
    const sql = `UPDATE orders SET created_at=now()-interval '16 minutes',cancel_before=now()-interval '1 minute' WHERE id=${order.id} AND user_id=${profile.id} AND status='unpaid' RETURNING id`;
    const updated = execFileSync(
      'docker',
      [
        'exec',
        `${qaProject}-db-1`,
        'psql',
        '-U',
        'srez',
        '-d',
        'srez',
        '-v',
        'ON_ERROR_STOP=1',
        '-Atc',
        sql,
      ],
      { encoding: 'utf8' },
    );
    expect(updated).toContain(String(order.id));
    await expect(page.locator('.order-status')).toHaveText('Срок резерва истёк', {
      timeout: 25000,
    });
    expect(await stock(api, data.product.id)).toBe(8);
    const closed = await api.post('/api/orders/' + order.id + '/cancel', {
      headers: data.headers,
      data: {},
    });
    expect(closed.status()).toBe(409);
    expect(await stock(api, data.product.id)).toBe(8);
    await expect(page.getByRole('button', { name: 'Отменить резерв', exact: true })).toHaveCount(0);
  } finally {
    await api.dispose();
  }
});

test('favorites synchronize across product cards and two tabs without transferring tokens', async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({ baseURL });
  let other: Page | undefined;
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    await login(page, user.username);
    await page.goto('/products/' + data.product.id);
    other = await context.newPage();
    await other.goto('/favorites');
    await expect(other.getByRole('heading', { name: 'Здесь будет ваш выбор' })).toBeVisible();
    await page.getByRole('button', { name: 'Добавить в избранное', exact: true }).click();
    await expect(other.locator('.product-tile h3')).toHaveText(['Худи Точка']);
    await other.getByRole('button', { name: 'Удалить из избранного', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Добавить в избранное', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');
    await expect(other.getByRole('heading', { name: 'Здесь будет ваш выбор' })).toBeVisible();
  } finally {
    await other?.close();
    await api.dispose();
  }
});

test('hidden product remains removable in favorites/cart and buyer pages stay responsive', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    await api.post('/api/favorites/' + data.product.id, { headers: data.headers });
    await api.post('/api/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    await login(page, user.username);
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      for (const path of ['/favorites', '/cart', '/orders']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true);
      }
    }
    await api.post(`/api/products/${data.product.id}/hide`, { headers: data.headers, data: {} });
    await page.goto('/favorites');
    await expect(page.locator('.unavailable-favorite')).toHaveCount(1);
    await page.getByRole('button', { name: 'Удалить из избранного', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Здесь будет ваш выбор' })).toBeVisible();
    await page.goto('/cart');
    await expect(
      page.getByRole('heading', { name: 'Товар недоступен', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Зарезервировать на 15 минут/ })).toBeDisabled();
    await expect(page.locator('.cart-total strong')).toContainText('0');
    await page.getByRole('button', { name: 'Удалить позицию', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Пока ни одной вещи' })).toBeVisible();
  } finally {
    await api.dispose();
  }
});

test('promo sandbox: owner lifecycle, buyer quote, replay and locked terms', async ({
  page,
  playwright,
  baseURL,
  browserName,
}) => {
  test.skip(process.env.SREZ_PROMO_E2E_LIVE !== '1', 'Requires isolated payments sandbox');
  const api = await playwright.request.newContext({ baseURL });
  const capture = async (name: string) => {
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo(0, 0);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      if (process.env.SREZ_PROMO_SHOTS)
        await page.screenshot({
          path:
            process.env.SREZ_PROMO_SHOTS + '/' + browserName + '-' + name + '-' + width + '.png',
          fullPage: true,
        });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    const path = '/studio/brands/' + data.brand.id + '?tab=promocodes';
    const code = 'CITY-' + Date.now().toString(36).toUpperCase();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await login(page, user.username);
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Промокодов пока нет' })).toBeVisible();
    await button('Создать промокод').click();
    const form = page.locator('.promo-editor');
    await form.locator('[name=name]').fill('Городская коллекция');
    await form.locator('[name=code]').fill(code);
    await form.locator('[name=amount]').fill('15');
    await form.locator('[name=starts]').fill('2025-01-01T10:00');
    await form.locator('[name=ends]').fill('2030-01-01T10:00');
    await form.locator('[name=total]').fill('100');
    await form.locator('select').last().selectOption('selected_products');
    await form.getByLabel('Худи Точка').check();
    await form.locator('[name=minimum]').fill('3000');
    const creationKeys: string[] = [];
    await page.route('**/api/workspace/brands/*/promocodes', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      creationKeys.push(route.request().headers()['idempotency-key']);
      if (creationKeys.length > 1) return route.continue();
      const created = await route.fetch();
      expect(created.status()).toBe(201);
      await route.abort();
    });
    await button('Создать').click();
    await expect(form.getByRole('alert')).toContainText('Повторите запрос');

    await page.reload();
    await button('Открыть кампанию').click();
    expect(creationKeys).toHaveLength(1);
    expect(creationKeys[0]).toMatch(/^srez-op:/);
    await form.locator('[name=name]').fill('Новая коллекция');
    await button('Сохранить').click();
    await button('Новая коллекция').click();
    await button('Включить').click();
    await expect(page.locator('.promos article')).toContainText('Действует');
    await capture('workspace');
    await page.getByLabel('Поиск промокодов').fill(code);
    await page.locator('.promo-tools select').first().selectOption('active');
    await button('Найти').click();
    await expect(page.locator('.promos article')).toHaveCount(1);
    const add = await api.post('/api/v2/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    expect(add.ok()).toBeTruthy();
    await page.goto('/cart');
    await page.getByPlaceholder('Промокод').fill(code);
    await button('Применить').click();
    await expect(page.locator('.cart-codes strong')).toHaveText(code);
    const apply = async (value: string) => {
      await page.getByPlaceholder('Промокод').fill(value);
      await button('Применить').click();
    };
    async function reprice(price_kopecks: number) {
      const result = await api.patch('/api/products/' + data.product.id, {
        headers: data.headers,
        data: { price_kopecks },
      });
      expect(result.ok()).toBeTruthy();
      await page.reload();
    }
    await reprice(200000);
    await expect(page.locator('.cart-codes')).toContainText('Не достигнут минимум покупки');
    await expect(page.locator('.cart-codes strong')).toHaveText(code);
    await expect(button('Зарезервировать на 15 минут')).toBeDisabled();
    await reprice(355050);
    await expect(button('Зарезервировать на 15 минут')).toBeEnabled();
    const other = await seed(api, user.token, 'Линия Севера');
    async function fixed(brand: number, suffix: string) {
      const path = '/api/workspace/brands/' + brand + '/promocodes';
      const headers = { ...data.headers, 'Idempotency-Key': crypto.randomUUID() };
      const res = await api.post(path, {
        headers,
        data: {
          code: code + suffix,
          name: 'Город',
          terms: {
            kind: 'fixed',
            fixed_kopecks: '10000',
            starts_at: '2025-01-01T10:00:00Z',
            ends_at: '2030-01-01T10:00:00Z',
            scope: 'all_products',
          },
        },
      });
      expect(res.status()).toBe(201);
      const active = await api.put(path + '/' + (await res.json()).id + '/activation', {
        headers: { ...data.headers, 'If-Match': res.headers().etag },
        data: { enabled: true },
      });
      expect(active.ok()).toBeTruthy();
    }
    await fixed(data.brand.id, 'A');
    await fixed(other.brand.id, 'B');
    await apply(code + 'A');
    await button('Заменить ' + code).click();
    await expect(page.locator('.cart-codes strong')).toHaveText(code + 'A');
    await apply(code);
    await button('Заменить ' + code + 'A').click();
    await expect(page.locator('.cart-codes strong')).toHaveText(code);
    await api.post('/api/v2/cart/items', {
      headers: data.headers,
      data: { product_variant_id: other.variant.id, quantity: 1 },
    });
    await page.reload();
    await apply(code + 'B');
    await expect(page.locator('.cart-codes strong')).toHaveCount(2);
    await page
      .locator('.cart-codes div')
      .filter({ hasText: code + 'B' })
      .getByRole('button', { name: 'Убрать' })
      .click();
    await expect(page.locator('.cart-codes strong')).toHaveCount(1);
    await apply(code + 'B');
    await expect(page.locator('.cart-codes strong')).toHaveCount(2);
    await expect(page.locator('.cart-codes')).toContainText('Линия Севера');
    await capture('cart');
    await fillDelivery(page);
    await capture('checkout');
    let changed = false;
    let confirmedDelivery: unknown;
    const requests: { key: string; body: string | null }[] = [];
    await page.route('**/api/v2/orders', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const delivery: unknown = req.postDataJSON().delivery;
      expect(delivery).toMatchObject(syntheticDelivery);
      if (confirmedDelivery) expect(delivery).toEqual(confirmedDelivery);
      else confirmedDelivery = delivery;
      if (!changed) {
        changed = true;
        const update = await api.patch('/api/products/' + data.product.id, {
          headers: data.headers,
          data: { price_kopecks: 400000 },
        });
        expect(update.ok()).toBeTruthy();
        return route.continue();
      }
      requests.push({ key: req.headers()['idempotency-key'], body: req.postData() });
      if (requests.length > 1) return route.continue();
      const r = await route.fetch();
      expect(r.status()).toBe(201);
      await route.abort();
    });
    await button('Зарезервировать на 15 минут').click();
    await expect(page.locator('#main').getByText(/Расчёт обновлён/)).toBeVisible();
    expect(requests).toHaveLength(0);
    await button('Зарезервировать на 15 минут').click();
    await expect(button('Повторить запрос')).toBeVisible();
    await page.reload();
    await button('Открыть созданный заказ').click();
    await expect(page).toHaveURL(/\/orders\/\d+$/);
    expect(requests).toHaveLength(1);
    expect(requests[0].key).toMatch(/^srez-op:/);
    await expect(page.locator('.promo-totals')).toContainText(code);
    await page.goto('/orders');
    await expect(page.locator('.order-card')).toHaveCount(1);
    await expect(page.locator('.promo-totals')).toContainText(code);
    await expect(page.locator('.order-card')).toContainText(/6\s?850,50/);
    await expect(page.locator('.promo-totals')).toContainText(code + 'B');
    await capture('history');
    await page.goto(path);
    await button('Новая коллекция').click();
    await expect(form.locator('[name=amount]')).toBeDisabled();
    await expect(page.locator('.promos dl')).toContainText('В резерве сейчас1');
    const from = await page.locator('.promos input[name=from]').inputValue();
    const inclusiveEnd = await page.locator('.promos input[name=end]').inputValue();
    expect((Date.parse(inclusiveEnd) - Date.parse(from)) / 86400000 + 1).toBe(30);
    await capture('analytics');
    await button('Выключить').click();
    await expect(
      page.locator('.promos article').filter({ hasText: 'Новая коллекция' }),
    ).toContainText('Выключен');
    await page.route('**/api/workspace/brands/*/promocodes?*', (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set('limit', '1');
      return route.continue({ url: url.href });
    });
    await page.reload();
    await button('Далее').click();
    await expect(page.locator('.promos article')).toContainText('Новая коллекция');
    await button('Назад').click();
    await expect(page.locator('.promos article')).toContainText(code + 'A');
  } finally {
    await api.dispose();
  }
});

test('checkout recovery survives tabs and account changes when the request never commits', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({ baseURL });
  try {
    const origin = new URL(baseURL!).origin;
    const user = await account(api, origin);
    const other = await account(api, origin);
    const data = await seed(api, user.token);
    const operation = '/api/v2/checkout-operation';
    const attempts = await Promise.all(
      [0, 1].map(() => api.post(operation, { headers: data.headers })),
    );
    expect(attempts.map((r) => r.status()).sort()).toEqual([200, 409]);
    const initial = await attempts.find((r) => r.ok())!.json();
    await api.delete(operation, { headers: { ...data.headers, 'Idempotency-Key': initial.key } });
    await api.post('/api/v2/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    await login(page, user.username);
    await page.goto('/cart');
    await fillDelivery(page);
    await page.route('**/api/v2/orders', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    await page.getByRole('button', { name: 'Зарезервировать на 15 минут' }).click();
    await expect(page.getByRole('button', { name: 'Повторить запрос' })).toBeVisible();
    const tab = await page.context().newPage();
    await tab.goto('/cart');
    await expect(tab.getByRole('button', { name: 'Проверить и закрыть попытку' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Проверить и закрыть попытку' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Повторить запрос' })).toHaveCount(0);
    async function signOut() {
      await page.goto('/account');
      await page.getByRole('button', { name: 'Меню профиля' }).click();
      await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
    }
    await signOut();
    await login(page, other.username);
    await page.goto('/cart');
    await expect(page.getByText('Пока ни одной вещи')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Проверить и закрыть попытку' })).toHaveCount(0);
    await signOut();
    await login(page, user.username);
    await page.goto('/cart');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Проверить и закрыть попытку' }).click();
    await expect(page.getByRole('button', { name: 'Зарезервировать на 15 минут' })).toBeVisible();
    const orders = await api.get('/api/v2/orders', { headers: data.headers });
    expect(await orders.json()).toEqual([]);
  } finally {
    await api.dispose();
  }
});

test('reload after checkout acknowledgement preserves the single committed order', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({ baseURL });
  try {
    const user = await account(api, new URL(baseURL!).origin);
    const data = await seed(api, user.token);
    await api.post('/api/v2/cart/items', {
      headers: data.headers,
      data: { product_variant_id: data.variant.id, quantity: 1 },
    });
    await login(page, user.username);
    await page.goto('/cart');
    await fillDelivery(page);
    let acknowledged = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v2/checkout-operation', async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      acknowledged = true;
      await gate;
      await route.abort().catch(() => {});
    });
    await page.getByRole('button', { name: 'Зарезервировать на 15 минут' }).click();
    await expect.poll(() => acknowledged).toBe(true);
    await page.reload();
    release();
    await page.goto('/orders');
    await expect(page.locator('.order-card')).toHaveCount(1);
    const response = await api.get('/api/v2/orders', { headers: data.headers });
    expect(await response.json()).toHaveLength(1);
  } finally {
    await api.dispose();
  }
});
