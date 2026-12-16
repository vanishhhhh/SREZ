import { expect, test } from '@playwright/test';
import { account, expectIdentity, login, requireMVP, suffix } from './mvp-fixtures';

test('authenticated identity in both headers and live UTC rollover', async ({
  page,
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'clock');
  const made = await request.post('/api/brands', {
    headers: owner.headers,
    data: { name: 'UTC Atelier', slug: 'clock-' + suffix() },
  });
  expect(made.status()).toBe(201);
  const brand = await made.json();
  await login(page, owner);
  await expect(page.locator('.workspace-header')).toBeVisible();
  await page.goto('/catalog');
  await expectIdentity(page, owner.username);
  await page.getByRole('button', { name: 'Меню профиля' }).click();
  await expect(page.getByRole('link', { name: 'Мой профиль' })).toHaveAttribute('href', '/account');
  await page.keyboard.press('Escape');
  const day = new Date();
  day.setUTCDate(day.getUTCDate() - 2);
  day.setUTCHours(23, 59, 59, 0);
  await page.clock.setFixedTime(day);
  await page.goto('/studio/brands/' + brand.id);
  const preset = page.getByRole('button', { name: '7 дней', exact: true });
  await expect(preset).toBeVisible();
  const tomorrow = new Date(day.getTime() + 1000);
  await page.clock.setFixedTime(tomorrow);
  await preset.click();
  await expect(page.getByLabel('Конец периода')).toHaveValue(tomorrow.toISOString().slice(0, 10));
  await expect(page).toHaveURL(
    new RegExp('until=' + new Date(tomorrow.getTime() + 86400000).toISOString().slice(0, 10)),
  );
});

test('inventory uses one group page, loads sizes on demand and recovers from stale and failed reads', async ({
  page,
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'stock');
  const headers = owner.headers;
  async function create(path: string, data: Record<string, unknown>): Promise<number> {
    const result = await request.post('/api' + path, { headers, data });
    expect(result.status()).toBe(201);
    return (await result.json()).id;
  }
  const brand = await create('/brands', { name: 'Stock Atelier', slug: 'stock-' + suffix() });
  const product = await create('/products', {
    brand_id: brand,
    name: 'Test coat',
    category: 'outerwear',
    price_kopecks: 500000,
    description: 'QA',
    materials: ['Хлопок'],
  });
  const colors = '/products/' + product + '/colors';
  const first = await create(colors, { color: 'Graphite' });
  for (let i = 1; i <= 51; i++)
    await create(colors + '/' + first + '/variants', {
      size: 'S' + i,
      sku: 'AUD-' + i,
      stock: i === 1 ? 0 : 10,
    });
  for (let i = 1; i <= 20; i++) {
    const id = await create(colors, { color: 'Shade ' + i });
    await create(colors + '/' + id + '/variants', { size: 'M', stock: 10 });
  }
  await login(page, owner);
  const paths: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (path.includes('/inventory/')) paths.push(path.split('/inventory/')[1]);
  });
  await page.goto('/studio/brands/' + brand + '?tab=inventory');
  const groups = page.locator('.stock-group');
  await expect(groups).toHaveCount(20);
  expect(paths).toEqual(['groups']);
  const summary = groups.first().locator('summary');
  await expect(summary).toContainText('500 шт.');
  await summary.press('Enter');
  await expect(groups.first().locator('.inventory-row')).toHaveCount(20);
  expect(paths).toEqual(['groups', 'groups/' + first + '/sizes']);
  await expect(
    groups.first().locator('.inventory-row').first().getByText('Неизвестно'),
  ).toHaveCount(3);
  expect(
    (
      await request.patch('/api' + colors + '/' + first, { headers, data: { color: 'Charcoal' } })
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: 'Следующие размеры' }).click();
  await expect(page.locator('.inventory-row')).toHaveCount(0);
  await page.getByRole('button', { name: 'Обновить список' }).click();
  await expect(summary).toContainText('Charcoal');
  await page.route('**/inventory/groups?cursor=*', (route) => route.abort('failed'), { times: 1 });
  await page.getByRole('link', { name: 'Следующая страница' }).click();
  await page.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect(groups).toHaveCount(1);
  await expect(summary).toContainText('Shade 20');
  await page.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect(groups).toHaveCount(20);
  await expect(summary).toContainText('Charcoal');
  expect(paths.filter((path) => path === 'groups')).toHaveLength(5);
  await page.getByLabel('Остаток', { exact: true }).selectOption('true');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(groups).toHaveCount(1);
  await expect(summary).toContainText('По фильтру 0 шт.');
  await summary.click();
  await expect(page.locator('.inventory-row')).toHaveCount(1);
  await page.locator('.inventory-row').click();
  await expect(page).toHaveURL(/variant=\d+/);
});
