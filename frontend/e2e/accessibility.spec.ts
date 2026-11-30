import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/auth/csrf':
        return route.fulfill({ status: 401, json: { error: 'invalid credentials' } });
      case '/api/brands':
        return route.fulfill({ json: [] });
      case '/api/products':
        return route.fulfill({
          json: [],
          headers: { 'X-Total-Count': '0', 'X-Page': '1', 'X-Limit': '12', 'X-Total-Pages': '0' },
        });
      default:
        return route.fulfill({ status: 404 });
    }
  });
});

test('keyboard navigation moves focus on route changes and preserves it on query changes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const menu = page.getByRole('button', { name: /^(Открыть|Закрыть) меню$/ });
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  const catalog = nav.getByRole('link', { name: 'Каталог' });
  const brands = nav.getByRole('link', { name: 'Бренды' });
  const main = page.getByRole('main');
  await expect(main).not.toBeFocused();
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(brands).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();

  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/catalog$/);
  await expect(main).toBeFocused();
  await expect(nav).toBeHidden();

  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeFocused();
  await expect(nav).toBeHidden();

  const sort = main.getByRole('combobox', { name: 'Сортировка' });
  await sort.focus();
  await sort.selectOption('price_asc');
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(sort).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/catalog$/);
  await expect(sort).toBeFocused();
  await page.goForward();
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(sort).toBeFocused();

  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/brands$/);
  await expect(main).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(main).toBeFocused();
  await page.goForward();
  await expect(page).toHaveURL(/\/brands$/);
  await expect(main).toBeFocused();
});

test('skip link focuses main and the next Tab starts inside it', async ({ page }) => {
  await page.goto('/');
  const initialHistoryLength = await page.evaluate(() => history.length);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'К содержимому' })).toBeFocused();
  await page.keyboard.press('Enter');

  const main = page.getByRole('main');
  await expect(main).toBeFocused();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => history.length)).toBe(initialHistoryLength);
  await page.keyboard.press('Tab');
  await expect(
    main.getByRole('navigation', { name: 'Сцены знакомства с SREZ' }).getByRole('link', {
      name: 'Что такое SREZ',
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#welcome-intro')).toBeFocused();
  const catalog = page
    .locator('#welcome-intro')
    .getByRole('link', { name: 'Смотреть каталог', exact: true });
  await page.keyboard.press('Tab');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    main.getByRole('link', { name: 'Создать аккаунт', exact: true }).first(),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(main.getByRole('link', { name: 'Войти', exact: true }).first()).toBeFocused();
  await catalog.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/catalog$/);
  await expect(main).toBeFocused();

  await page.getByRole('banner').getByRole('link', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(main).toBeFocused();
  await main.getByRole('link', { name: 'Забыли пароль?' }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(main).toBeFocused();
});

async function expectReadableText(text: Locator, pseudo?: '::placeholder') {
  await expect(text).toBeVisible();
  const ratio = await text.evaluate((element, pseudo) => {
    const style = getComputedStyle(element, pseudo);
    function luminance(color: string) {
      const channels = color
        .match(/\d+(?:\.\d+)?/g)
        ?.slice(0, 3)
        .map(Number);
      if (channels?.length !== 3) throw new Error('Expected RGB color: ' + color);
      return channels.reduce((total, value, index) => {
        const channel = value / 255;
        const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        return total + linear * [0.2126, 0.7152, 0.0722][index];
      }, 0);
    }
    let surface: Element | null = element;
    while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
      surface = surface.parentElement;
    }
    if (!surface || style.opacity !== '1') throw new Error('Expected opaque text and surface');
    const foreground = luminance(style.color);
    const background = luminance(getComputedStyle(surface).backgroundColor);
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  }, pseudo);
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

for (const width of [320, 390]) {
  test(`catalog filters fit at ${width}px and meet touch size and contrast targets`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/catalog?size=M');
    const filters = page.getByRole('button', { name: 'Фильтры (1)' });
    await expect(filters).toBeVisible();
    const target = await filters.boundingBox();
    expect(target?.height).toBeGreaterThanOrEqual(44);
    expect(target?.width).toBeGreaterThanOrEqual(44);
    const count = page.locator('.catalog-toolbar > span');
    await expect(count).toHaveText('0 вещей');
    for (const label of [count, filters]) {
      const lines = await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
      });
      expect(lines).toBe(1);
    }
    await expectReadableText(count);
    await expectReadableText(page.getByRole('button', { name: 'M Убрать фильтр' }));

    await filters.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('combobox', { name: 'Категория' })).toBeFocused();
    await expectReadableText(page.getByText('Например: M, One Size, 44 EU'));
    await expectReadableText(page.getByText('Размер и цвет учитывают только варианты в наличии.'));
    await expectReadableText(page.getByRole('button', { name: 'Сбросить', exact: true }));
    await expectReadableText(page.getByRole('textbox', { name: 'Цена от' }), '::placeholder');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.keyboard.press('Escape');
    await expect(filters).toBeFocused();
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
  });
}
