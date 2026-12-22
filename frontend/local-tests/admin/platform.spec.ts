import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { shiftDay } from '../../src/features/dashboard/dates';
import { resolve } from 'node:path';

const shots = resolve('../docs/platform-admin-ui');
test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === 'http://localhost:5186'
      ? route.continue()
      : route.abort(),
  );
});
async function signIn(page: Page, name = 'qa02_admin', path = '/admin') {
  const seed = readFileSync('../.env.platform-market', 'utf8').match(
    /^QA02_LOGIN_SEED=([0-9A-F]{64})\r?$/m,
  )?.[1];
  if (!seed) throw Error('Missing local QA seed');
  await page.goto(path);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill(name);
  await page
    .getByLabel('Пароль', { exact: true })
    .fill(createHmac('sha256', Buffer.from(seed, 'hex')).update(name).digest('hex').toUpperCase());
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('.pa-header')).toContainText('Тестовый режим');
}

test('Экраны, прямые ссылки и адаптивность', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.name));
  await signIn(page);
  if (process.env.SREZ_ADMIN_SCREENSHOTS === '1') mkdirSync(shots, { recursive: true });
  for (const [path, name, ready] of [
    ['/admin', 'overview', '.overview-chart'],
    ['/admin/orders', 'orders', '.pa-click'],
    ['/admin/orders/1', 'order', '.pa-expand'],
    ['/admin/brands', 'brands', '.pa-click'],
    ['/admin/brands/1', 'brand', '.pa-panel'],
  ]) {
    await page.goto(path);
    await expect(page.locator(ready).first()).toBeVisible();
    if (name === 'order') {
      for (const button of await page.locator('.pa-expand').all()) await button.click();
      await expect(page.locator('.pa-item')).toHaveCount(3);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    for (const width of [1440, 800, 720, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 940 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const result = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        header: document.querySelector('.pa-header')?.getBoundingClientRect().height,
        sidebar: document.querySelector('aside')?.getBoundingClientRect().width,
        clipped: Array.from(
          document.querySelectorAll(
            '.pa-shell h1,.pa-shell dd,.pa-shell td,.pa-header,.pa-shell .pa-row,.pa-shell .pa-item',
          ),
        )
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
          .map((el) => el.className),
      }));
      expect.soft(result.width, name + ' ' + width).toBeLessThanOrEqual(width);
      expect.soft(result.header!).toBeGreaterThanOrEqual(64);
      if (width === 1440) expect(result.header).toBe(64);
      await expect(page.locator('.pa-header .pa-mode span')).toBeVisible();
      await expect(page.locator('.pa-header .pa-mode')).toContainText('деньги не переводятся');
      if (width === 1440) expect.soft(result.sidebar).toBe(244);
      expect.soft(result.clipped, name + ' ' + width).toEqual([]);
      if (process.env.SREZ_ADMIN_SCREENSHOTS === '1') {
        await page.screenshot({
          path: resolve(shots, name + '-' + width + '.png'),
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
    await page.setViewportSize({ width: 1440, height: 940 });
  }
  expect(errors).toEqual([]);
});

test('Поиск, распределение, история переходов и фильтры', async ({ page }) => {
  await signIn(page, 'qa02_admin', '/admin/orders');
  const rows = page.locator('.pa-click');
  await expect(rows).toHaveCount(12);
  await page.getByRole('button', { name: 'Далее' }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(rows).toHaveCount(12);
  const last = rows.last().getByRole('link');
  await last.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(0);
  await last.click();
  await page.locator('.pa-back').click();
  await expect(rows).toHaveCount(12);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(y, 0);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('button', { name: /По номеру/ }).click();
  await expect(rows.first()).toContainText('№ 1');
  await page.getByLabel('№ заказа').fill('1');
  await page.getByRole('button', { name: 'Найти' }).click();
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel('№ заказа')).toHaveValue('1');
  await rows.first().getByRole('link').click();
  await expect(page.locator('tfoot')).toContainText('30 000 ₽');
  for (const [i, product] of ['Футболка', 'Джинсы', 'Куртка'].entries()) {
    const group = page.locator('tbody').nth(i);
    await expect(group.locator('tr').first().locator('td').last()).toHaveText(
      ['5 000 ₽', '10 000 ₽', '15 000 ₽'][i],
    );
    await group.getByRole('button').press('Enter');
    await expect(group.locator('.pa-item')).toContainText(product);
  }
  await page.locator('.pa-back').click();
  await page.getByLabel('Искать по').selectOption('sub');
  await page.getByLabel('№ подзаказа').fill('2');
  await page.getByRole('button', { name: 'Найти' }).click();
  await expect(page).toHaveURL(/brand_order_id=2/);
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Фильтры' }).click();
  await page.getByLabel('Статус заказа').selectOption('cancelled');
  await page.getByRole('button', { name: 'Применить' }).click();
  await expect(page.getByText('Ничего не найдено')).toBeVisible();
  await page.getByText('Сбросить фильтры').click();
  await expect(rows).toHaveCount(12);
});

async function fixturePeriod(page: Page) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });
  const start = page.waitForResponse('**/api/admin/orders/1');
  await signIn(page, 'qa02_admin', '/admin/orders/1');
  const first = await (await start).json();
  const end = page.waitForResponse('**/api/admin/orders/30');
  await page.goto('/admin/orders/30');
  const last = await (await end).json();
  return {
    from: formatter.format(
      new Date(Math.min(Date.parse(first.created_at), Date.parse(first.verified_at))),
    ),
    until: shiftDay(formatter.format(new Date(last.verified_at)), 1),
  };
}

test('Обзор, бренд, витрина и выход', async ({ page }) => {
  const period = await fixturePeriod(page);
  await page.goto('/admin?' + new URLSearchParams(period));
  await expect(page.locator('.workspace-metrics')).toContainText('417 283,98 ₽');
  await page.getByLabel('Бренд', { exact: true }).selectOption('1');
  await expect(page.locator('.workspace-metrics')).toContainText('82 801,50 ₽');
  await page.getByRole('link', { name: 'Оплаченные заказы' }).click();
  await expect(page).toHaveURL(/brand_id=1.*capture=simulation/);
  await page.locator('.dashboard-nav').getByText('Бренды').click();
  await page.getByLabel('Поиск', { exact: true }).fill('Иней');
  await page.getByRole('button', { name: 'Найти' }).click();
  await expect(page.locator('.pa-click')).toHaveCount(1);
  await page.locator('.pa-click a').click();
  await page.getByText('Все заказы бренда').click();
  await expect(page).toHaveURL(/orders\?brand_id=1$/);
  await page.goBack();
  await page.getByText('Открыть витрину').click();
  await expect(page).toHaveURL(/\/brands\/qa02-a$/);
  await page.goBack();
  await page.getByRole('button', { name: 'Меню аккаунта' }).click();
  await page.getByText('Выйти из аккаунта').click();
  await expect(page).toHaveURL('http://localhost:5186/');
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login$/);
});
test('Платёж без подтверждения, промокод, возврат, ручная проверка и ошибка сети', async ({
  page,
}) => {
  await signIn(page, 'qa02_admin', '/admin/orders/11');
  await expect(page.locator('tfoot td').last()).toHaveText('—');
  await expect(page.getByText('Подтверждения нет')).toBeVisible();
  await page.goto('/admin/orders/6');
  await expect(page.locator('tfoot')).toContainText('400 ₽');
  await page.goto('/admin/orders/10');
  await expect(page.getByText(/Распределение между брендами/)).toBeVisible();
  await page.goto('/admin/orders/12');
  await expect(page.getByRole('alert')).toContainText('ручная проверка');
  await page.route('**/api/admin/brands/1', (route) => route.abort(), { times: 1 });
  await page.goto('/admin/brands/1');
  await page.getByText('Попробовать снова').click();
  await expect(page.locator('h1')).toContainText('Иней');
});
test('Владелец бренда остаётся в Workspace', async ({ page }) => {
  await signIn(page, 'qa02_owner_a', '/admin/orders/1');
  await expect(page.getByText('Нет доступа')).toBeVisible();
  await expect(page.locator('.pa-table')).toHaveCount(0);
  await page.goto('/studio/brands/1?tab=orders');
  await expect(page.locator('.brand-order-list')).toBeVisible();
  await expect(page.locator('.pa-header')).toHaveCount(0);
});
test('Оператор, мобильное меню и ограниченный доступ', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'qa02_finance');
  await expect(page).toHaveURL(/\/admin\/orders$/);
  await expect(page.locator('.dashboard-nav a')).toHaveCount(1);
  await page.goto('/admin/brands');
  await expect(page.getByText('Нет доступа')).toBeVisible();
  await page.locator('.dashboard-nav a').click();
  await page.locator('.pa-click a').first().click();
  await expect(page.locator('.pa-expand').first()).toBeVisible();
  await page.locator('.workspace-return').click();
  await expect(page).toHaveURL(/\/catalog$/);
});

test('Клавиатура, даты и совместное применение фильтров', async ({ page }) => {
  await signIn(page, 'qa02_admin', '/admin/orders');
  const filters = page.getByRole('button', { name: 'Фильтры' });
  await filters.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(filters).toBeFocused();
  await page.getByLabel('№ заказа').fill('1');
  await page.getByLabel('Бренд', { exact: true }).selectOption('2');
  await filters.press('Enter');
  await dialog.getByLabel('Дата с').fill('2026-03-02');
  await dialog.getByLabel('Дата по').fill('2026-03-01');
  await dialog.getByText('Применить').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Дата с').fill('2000-01-01');
  await dialog.getByLabel('Дата по').fill('2099-12-31');
  await dialog.getByLabel('Подтверждённое списание').selectOption('simulation');
  await dialog.getByText('Применить').press('Enter');
  await expect(page.locator('.pa-click')).toHaveCount(1);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    order_id: '1',
    brand_id: '2',
    from: '2000-01-01',
    until: '2100-01-01',
    capture: 'simulation',
  });
  await page.locator('.pa-click a').press('Enter');
  await page.locator('.pa-expand').first().press('Enter');
  await page.locator('.pa-items:visible a').press('Enter');
  await expect(page.locator('h1')).toContainText('Иней');
});

test('Длинные названия, потеря прав и повторный вход', async ({ page }) => {
  await signIn(page, 'qa02_admin', '/admin/orders/1');
  await page.locator('.pa-expand').first().click();
  await page.locator('.pa-expand span,.pa-item b').evaluateAll((nodes) => {
    for (const el of nodes) el.textContent = 'ДлинноеНазвание'.repeat(10);
  });
  for (const width of [390, 720, 800, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.route('**/api/admin/me', (r) =>
    r.fulfill({ status: 403, json: { message: 'operation forbidden' } }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Нет доступа')).toBeVisible();
  await expect(page.locator('.pa-table')).toHaveCount(0);
  await page.unroute('**/api/admin/me');
  await page.route('**/api/admin/me', (r) =>
    r.fulfill({ status: 401, json: { message: 'invalid access token' } }),
  );
  await page.goto('/admin/orders/1');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('.pa-table')).toHaveCount(0);
});

test('Из обзора в бренд и заказы с датами и источником', async ({ page }) => {
  const period = await fixturePeriod(page);
  for (const empty of [true, false]) {
    const range = empty
      ? { from: shiftDay(period.from, -3), until: shiftDay(period.from, -2) }
      : period;
    const url = '/admin?' + new URLSearchParams({ ...range, brand_id: '1' });
    await page.goto(url);
    const metrics = page.locator('.workspace-metrics');
    await expect(metrics).toContainText(empty ? '0 ₽' : '82 801,50 ₽');
    if (empty) await metrics.getByRole('link', { name: 'Бренды' }).click();
    else await page.locator('.pa-panel a.pa-row').filter({ hasText: 'Иней' }).first().click();
    await expect(page.locator('h1')).toContainText('Иней');
    const source = empty ? 'test_capture' : 'simulation';
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
      ...range,
      source,
    });
    await expect(page.locator('.workspace-metrics dd').last()).toHaveText(empty ? '0' : '16');
    await expect(page.locator('.pa-sales .pa-panel').first()).toContainText(
      empty ? '0 ₽' : '82 801,50 ₽',
    );
    if (process.env.SREZ_ADMIN_SCREENSHOTS === '1')
      await page.screenshot({
        path: resolve(shots, empty ? 'period-empty.png' : 'period-paid.png'),
        fullPage: true,
      });
    await page.getByText('Все заказы бренда').click();
    await expect(page.locator('h1')).toContainText('Заказы');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
      ...range,
      brand_id: '1',
    });
    if (empty) await expect(page.getByText('Ничего не найдено')).toBeVisible();
    else await expect(page.locator('.pa-click')).toHaveCount(12);
    await page.goBack();
    await page.locator('.pa-sales a').first().click();
    await expect(page).toHaveURL(/capture=/);
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
      ...range,
      brand_id: '1',
      capture: source,
    });
    await page.goBack();
    await page.getByRole('link', { name: 'За всё время' }).click();
    await expect(page.locator('.workspace-metrics dd').last()).toHaveText('16');
    expect(new URL(page.url()).searchParams.has('from')).toBe(false);
  }
});
test('Переход через реестр брендов сохраняет период и выбранный источник', async ({ page }) => {
  const range = await fixturePeriod(page);
  const scope = { ...range, source: 'test_capture' };
  await page.goto('/admin?' + new URLSearchParams(scope));
  await page.locator('.workspace-metrics').getByRole('link', { name: 'Бренды' }).click();
  await page.locator('.pa-click a').filter({ hasText: 'Иней' }).click();
  await expect(page.locator('.pa-sales .pa-panel').first()).toContainText('Тестовые оплаты ЮKassa');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject(scope);
  await page.locator('.pa-sales a').first().click();
  await expect(page.getByText('Ничего не найдено')).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    ...range,
    brand_id: '1',
    capture: 'test_capture',
  });
});

test('Относительный период по московским часам независимо от фикстур', async ({ page }) => {
  await signIn(page);
  await page.clock.setFixedTime(new Date('2026-03-01T22:00:00Z'));
  await page.goto('/admin');
  await page.getByRole('button', { name: '7 дней' }).click();
  await page.getByRole('button', { name: 'Оборот', exact: true }).click();
  await expect(page.locator('.overview-bars button')).toHaveCount(7);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    from: '2026-02-24',
    until: '2026-03-03',
  });
});
test('Полная шапка при удвоенном тексте и открытое меню', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.locator('.overview-chart')).toBeVisible();
  await page.evaluate(() => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>('body,body *')).map(
      (el) => [el, parseFloat(getComputedStyle(el).fontSize)] as const,
    );
    for (const [el, size] of elements) el.style.fontSize = 2 * size + 'px';
  });
  const button = page.getByRole('button', { name: 'Меню аккаунта' });
  for (const width of [390, 320, 720, 800, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    await expect(page.locator('.pa-mode span').first()).toBeVisible();
    const nav = page.locator('.pa-shell .dashboard-nav');
    expect.soft(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const bounds = await button.boundingBox();
    expect.soft(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.SREZ_ADMIN_SCREENSHOTS === '1')
    await page.screenshot({ path: resolve(shots, 'text-200.png') });
  await button.click();
  await expect(page.getByText('Выйти из аккаунта')).toBeInViewport();
  if (process.env.SREZ_ADMIN_SCREENSHOTS === '1')
    await page.screenshot({ path: resolve(shots, 'text-menu-200.png') });
});
test('Видимая сумма возврата и полный фильтр на телефоне', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'qa02_admin', '/admin/orders?payment_state=partially_refunded');
  const rows = page.locator('.pa-click');
  await expect(rows).toHaveCount(2);
  for (const [i, sum, refund] of [
    [0, '3 600 ₽', '1 800 ₽'],
    [1, '30 000 ₽', '10 000 ₽'],
  ] as const) {
    await expect(rows.nth(i)).toContainText(sum);
    await expect(rows.nth(i)).toContainText('Возвращено ' + refund);
  }
  expect((await page.locator('[name=payment_state]').boundingBox())!.width).toBeGreaterThan(260);
  if (process.env.SREZ_ADMIN_SCREENSHOTS === '1')
    await page.screenshot({ path: resolve(shots, 'partial-390.png'), fullPage: true });
  await page.goto('/admin/orders?payment_state=refunded');
  await expect(rows.first()).toContainText('Возвращено 30 000 ₽');
  for (const state of ['refund_pending', 'manual_review']) {
    await page.route(
      '**/api/admin/orders?*',
      async (r) => {
        const response = await r.fetch(),
          data = await response.json();
        data.items = [{ ...data.items[0], payment_state: state, refunded_kopecks: '0' }];
        await r.fulfill({ response, json: data });
      },
      { times: 1 },
    );
    await page.goto('/admin/orders?order_id=1');
    await expect(rows.first()).toContainText(
      state === 'refund_pending' ? 'Возврат в обработке' : 'Нужна проверка',
    );
    await expect(rows.first()).not.toContainText('Возвращено');
  }
});
test('61 бренд, одна загрузка подсказок при перелистывании', async ({ page }) => {
  const brands = Array.from({ length: 61 }, (_, i) => ({ id: i + 1, name: 'Бренд ' + (i + 1) }));
  let queries = 0,
    heavy = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/admin/brands') heavy++;
  });
  await page.route('**/api/admin/brand-options?*', (r) => {
    queries++;
    const q = new URL(r.request().url()).searchParams;
    const part = brands.filter((b) => !q.get('q') || b.name.includes(q.get('q')!));
    return r.fulfill({
      json: { items: part.slice(0, 20), ...(part.length > 20 ? { next_cursor: '20' } : {}) },
    });
  });
  await signIn(page, 'qa02_admin', '/admin/orders');
  await expect(page.getByLabel('Название или ID бренда')).toBeVisible();
  await page.getByRole('button', { name: 'Далее' }).click();
  await expect(page.getByText('Страница 2')).toBeVisible();
  expect(queries).toBe(1);
  expect(heavy).toBe(0);
  await page.getByLabel('Название или ID бренда').fill('61');
  await page.getByLabel('Бренд', { exact: true }).selectOption('61');
  expect(queries).toBe(2);
});
