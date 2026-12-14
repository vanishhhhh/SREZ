import { expect, test } from '@playwright/test';

const pagination = {
  'X-Total-Count': '0',
  'X-Page': '1',
  'X-Limit': '12',
  'X-Total-Pages': '0',
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/products/suggestions') {
      const q = url.searchParams.get('q');
      if (q === 'старый') await new Promise((resolve) => setTimeout(resolve, 900));
      await route
        .fulfill({
          json:
            q === 'старый'
              ? [{ id: 1, name: 'Старый товар' }]
              : q === 'бренд'
                ? [
                    { id: 2, name: 'Худи', brand_name: 'Первый бренд' },
                    { id: 3, name: 'Худи', brand_name: 'Второй бренд' },
                  ]
                : [{ id: 2, name: 'Новый товар' }],
        })
        .catch(() => {});
    } else if (url.pathname === '/api/products') {
      if (url.searchParams.get('q') === 'x') {
        await route.fulfill({ status: 400, json: { error: 'invalid resource data' } });
      } else {
        await route.fulfill({ json: [], headers: pagination });
      }
    } else if (url.pathname === '/api/brands') {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ status: 401, json: { error: 'invalid credentials' } });
    }
  });
});

test('suggestions show brand and separate rows', async ({ page }) => {
  await page.goto('/catalog');
  await page.getByRole('searchbox', { name: 'Поиск товаров' }).fill('бренд');
  const list = page.getByRole('list', { name: 'Подсказки поиска' });
  const rows = list.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByText('Первый бренд')).toBeVisible();
  await expect(rows.nth(1).getByText('Второй бренд')).toBeVisible();
  await expect(rows.nth(0).getByRole('link')).toHaveAttribute('href', '/products/2');
  await expect(rows.nth(1).getByRole('link')).toHaveAttribute('href', '/products/3');
  await expect(rows.nth(0).getByRole('link')).toHaveAccessibleName('Худи Первый бренд');
  await expect(rows.nth(1).getByRole('link')).toHaveAccessibleName('Худи Второй бренд');
  const style = await rows.nth(1).evaluate((row) => {
    const css = getComputedStyle(row);
    return { width: css.borderTopWidth, style: css.borderTopStyle };
  });
  expect(style).toEqual({ width: '1px', style: 'solid' });
});

test('search preserves filters, updates URL, ignores stale suggestions and handles empty results', async ({
  page,
}) => {
  await page.goto('/catalog?category=hoodie');
  const search = page.getByRole('searchbox', { name: 'Поиск товаров' });
  await search.fill('старый');
  await page.waitForRequest(
    (request) =>
      request.url().includes('/products/suggestions?') &&
      new URL(request.url()).searchParams.get('q') === 'старый',
  );
  await search.fill('новый');
  await expect(page).toHaveURL(/q=%D0%BD%D0%BE%D0%B2%D1%8B%D0%B9/);
  await expect(page.getByRole('link', { name: 'Новый товар' })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(page.getByRole('link', { name: 'Старый товар' })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('category')).toBe('hoodie');
  await expect(page.getByText('Пока ничего не нашлось')).toBeVisible();
  await page.getByLabel('Сортировка').selectOption('price_asc');
  await expect(page).toHaveURL(/sort=price_asc/);
  expect(new URL(page.url()).searchParams.get('q')).toBe('новый');
});

test('invalid search URL can be reset', async ({ page }) => {
  await page.goto('/catalog?q=x');
  await page.getByRole('button', { name: 'Сбросить параметры запроса' }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.getByRole('searchbox', { name: 'Поиск товаров' })).toHaveValue('');
  await expect(page.getByText('Пока ничего не нашлось')).toBeVisible();
});

test('invalid input and IME composition do not request stale results', async ({ page }) => {
  let requests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/products') requests++;
  });
  await page.goto('/catalog?q=hoodie');
  await expect(page.getByText('Пока ничего не нашлось')).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Поиск товаров' });
  const before = requests;
  await search.fill('x');
  await expect(page.getByText('Пока ничего не нашлось')).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Введите не менее двух символов.');
  await page.waitForTimeout(500);
  expect(requests).toBe(before);
  await search.dispatchEvent('compositionstart');
  await search.fill('новый');
  await page.waitForTimeout(500);
  expect(requests).toBe(before);
  await search.dispatchEvent('compositionend');
  await expect.poll(() => requests).toBe(before + 1);
});

test('more than eight words is explained without sending search requests', async ({ page }) => {
  let requests = 0;
  page.on('request', (request) => {
    if (/^\/api\/products(?:\/suggestions)?$/.test(new URL(request.url()).pathname)) requests++;
  });
  await page.goto('/catalog');
  await expect(page.getByText('Пока ничего не нашлось')).toBeVisible();
  const before = requests;
  const search = page.getByRole('searchbox', { name: 'Поиск товаров' });
  await search.fill('one two three four five six seven eight nine');
  await expect(page.getByRole('status')).toContainText('Введите не более восьми слов.');
  await page.getByRole('button', { name: 'Найти' }).click();
  await page.waitForTimeout(600);
  expect(requests).toBe(before);
  expect(new URL(page.url()).searchParams.has('q')).toBe(false);
});
