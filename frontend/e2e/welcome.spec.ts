import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import type { Brand, ProductCard, ProductDetail } from '../src/lib/types';

// Controlled public responses only: no database writes or uploaded media.
const timestamp = '2026-11-29T12:00:00Z';
const brand: Brand = {
  id: 1,
  name: 'КОНТУР',
  slug: 'kontur',
  description: 'Форма для города.',
  logo_url: '/media/assets/1/content',
  banner_url: '/media/assets/2/content',
  contacts: { email: 'hello@example.test', telegram_url: '', website_url: 'https://example.test' },
  appearance: defaultBrandPage().appearance,
  page: defaultBrandPage(),
  status: 'active',
  created_at: timestamp,
  updated_at: timestamp,
};
const product: ProductDetail = {
  id: 42,
  brand_id: 1,
  name: 'Куртка «Ритм»',
  description: 'Свободный силуэт.',
  price_kopecks: 850000,
  category: 'outerwear',
  materials: ['Хлопок'],
  status: 'published',
  created_at: timestamp,
  updated_at: timestamp,
  colors: [
    {
      id: 1,
      color: 'Графит',
      images: ['/media/assets/3/content', '/media/assets/4/content'],
      variants: [{ id: 1, size: 'M', stock: 2, sku: 'rhythm-m' }],
    },
  ],
};
const card: ProductCard = {
  ...product,
  brand_name: brand.name,
  brand_slug: brand.slug,
  preview_image_url: '/media/assets/3/content',
  is_available: true,
  available_colors: ['Графит'],
  available_sizes: ['M'],
  colors: [],
};
async function fixtures(page: Page) {
  const writes: string[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      writes.push(path);
      return route.fulfill({ status: 405 });
    }
    if (path === '/api/auth/csrf')
      return route.fulfill({ status: 401, json: { error: 'invalid credentials' } });
    if (path === '/api/brands') return route.fulfill({ json: [brand] });
    if (path === '/api/brands/kontur') return route.fulfill({ json: brand });
    if (path === '/api/products/42') return route.fulfill({ json: product });
    if (path === '/api/products')
      return route.fulfill({
        json: [card],
        headers: {
          'X-Total-Count': '1',
          'X-Page': '1',
          'X-Limit': new URL(request.url()).searchParams.get('limit') || '12',
          'X-Total-Pages': '1',
        },
      });
    return route.fulfill({ status: 404, json: { error: 'resource not found' } });
  });
  await page.route('**/media/assets/*/content*', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#bcb9ae"/><circle cx="300" cy="300" r="150" fill="#292a26"/></svg>',
    }),
  );
  return writes;
}
const sceneNames = ['Начало', 'Характер', 'Бренды', 'Вещи'];
const sceneIds = ['welcome-intro', 'welcome-character', 'welcome-brands', 'welcome-things'];
async function aligned(page: Page, id: string) {
  await expect
    .poll(async () =>
      page.locator('#' + id).evaluate((section) => {
        const nav = document.querySelector('.welcome-nav')!.getBoundingClientRect();
        const top = section.getBoundingClientRect().top;
        return Math.abs(top - nav.bottom) <= 2;
      }),
    )
    .toBe(true);
}
for (const width of [1440, 390, 320]) {
  test('welcome scenes, links and scroll at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 960 });
    const writes = await fixtures(page);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('heading', { level: 1, name: /СВОЯ/ })).toBeVisible();
    await expect(page.locator('[data-welcome-scene]')).toHaveCount(4);
    await expect(page.locator('#latest .product-tile')).toHaveCount(1);
    await expect(page.locator('.brand-tile')).toHaveCount(1);
    await expect(page.locator('.welcome-intro img')).toHaveJSProperty('complete', true);
    await page.screenshot({ path: testInfo.outputPath('welcome-intro-' + width + '.png') });
    const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
    for (let i = 1; i < sceneNames.length; i++) {
      await nav.getByRole('link', { name: sceneNames[i], exact: true }).click();
      await expect(page).toHaveURL(new RegExp('#' + sceneIds[i] + '$'));
      await aligned(page, sceneIds[i]);
      await expect(nav.getByRole('link', { name: sceneNames[i], exact: true })).toHaveAttribute(
        'aria-current',
        'location',
      );
      await page.screenshot({ path: testInfo.outputPath(sceneIds[i] + '-' + width + '.png') });
    }
    const before = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, 250);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before);
    await expect(page).toHaveURL(/#welcome-things$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(page.getByRole('link', { name: 'Перейти к вещам', exact: true })).toHaveAttribute(
      'href',
      '/catalog',
    );
    await expect(
      page.getByRole('link', { name: 'Знакомиться с брендами', exact: true }),
    ).toHaveAttribute('href', '/brands');
    await page
      .locator('.category-links')
      .getByRole('link', { name: 'Футболки', exact: true })
      .click();
    await expect(page).toHaveURL(/\/catalog\?category=tshirt$/);
    await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
  });
}

test('scene history, direct links, keyboard focus and regular/brand headers', async ({ page }) => {
  await fixtures(page);
  await page.goto('/#welcome-character');
  await aligned(page, 'welcome-character');
  const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
  await nav.getByRole('link', { name: 'Бренды', exact: true }).focus();
  await page.keyboard.press('Enter');
  await aligned(page, 'welcome-brands');
  await expect(page.locator('#welcome-brands')).toBeFocused();
  await page.goBack();
  await aligned(page, 'welcome-character');
  await page.goForward();
  await aligned(page, 'welcome-brands');
  await page.reload();
  await aligned(page, 'welcome-brands');
  await page.locator('.brand-tile').click();
  await expect(page.locator('.header .brand-wordmark')).toBeVisible();
  await expect(page.locator('.welcome-nav')).toHaveCount(0);
  await page.goBack();
  await aligned(page, 'welcome-brands');
  await expect(page.locator('.header .wordmark')).toHaveText('SREZ®');
  await nav.getByRole('link', { name: 'Характер', exact: true }).click();
  await aligned(page, 'welcome-character');
  await page.locator('.welcome-character__text').click();
  await expect(page).toHaveURL(/#welcome-character$/);
});

test('reduced motion keeps every scene readable and navigation usable', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 800 });
  await fixtures(page);
  await page.goto('/');
  await expect(page.locator('.welcome-character__type')).toHaveCSS('animation-name', 'none');
  await page
    .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
    .getByRole('link', { name: 'Характер', exact: true })
    .click();
  await aligned(page, 'welcome-character');
  await expect(page.getByRole('heading', { level: 2, name: /НЕ ПО/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Найти своё', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/catalog$/);
});

test('native scrolling updates the scene and its scroll-driven artwork', async ({ page }) => {
  await fixtures(page);
  await page.goto('/#welcome-character');
  await aligned(page, 'welcome-character');
  const artwork = page.locator('.welcome-mark__sheet--front').first();
  const before = await artwork.evaluate((element) => getComputedStyle(element).transform);
  const timeline = await page.evaluate(() => CSS.supports('animation-timeline', 'view()'));
  await page.mouse.wheel(0, 250);
  if (timeline)
    await expect
      .poll(() => artwork.evaluate((element) => getComputedStyle(element).transform))
      .not.toBe(before);
  await page.locator('#welcome-things').scrollIntoViewIfNeeded();
  await expect(
    page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' }).getByRole('link', {
      name: 'Вещи',
      exact: true,
    }),
  ).toHaveAttribute('aria-current', 'location');
  // Scrolling changes the active indicator, without appending history entries.
  await expect(page).toHaveURL(/#welcome-character$/);
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('scene links respond to taps without changing ordinary content clicks', async ({ page }) => {
    await fixtures(page);
    await page.goto('/');
    const link = page
      .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
      .getByRole('link', { name: 'Характер', exact: true });
    await link.tap();
    await aligned(page, 'welcome-character');
    await page.locator('.welcome-character__text').tap();
    await expect(page).toHaveURL(/#welcome-character$/);
    await page.getByRole('link', { name: 'Найти своё', exact: true }).tap();
    await expect(page).toHaveURL(/\/catalog$/);
  });
});

test('independent loading, error/retry and empty data preserve the introduction', async ({
  page,
}) => {
  const writes = await fixtures(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/products?**', async (route) => {
    await pending;
    await route.fulfill({
      json: [],
      headers: { 'X-Total-Count': '0', 'X-Page': '1', 'X-Limit': '4', 'X-Total-Pages': '0' },
    });
  });
  let failBrands = true;
  await page.route('**/api/brands', (route) =>
    failBrands
      ? route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } })
      : route.fulfill({ json: [] }),
  );
  await page.goto('/');
  try {
    await expect(page.getByRole('heading', { level: 1, name: /СВОЯ/ })).toBeVisible();
    await expect(page.getByRole('status', { name: 'Загружаем товары' })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
      .getByRole('link', { name: 'Бренды', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Попробовать снова', exact: true }),
    ).toBeVisible();
    failBrands = false;
    await page.getByRole('button', { name: 'Попробовать снова', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Новый почерк скоро появится', exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    page.getByRole('heading', { name: 'Здесь начинается твой выбор', exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

test('decorative action arrows are absent while gallery and back controls keep their icons', async ({
  page,
}) => {
  await fixtures(page);
  await page.goto('/register');
  await expect(
    page.getByRole('button', { name: 'Создать аккаунт', exact: true }).locator('svg'),
  ).toHaveCount(0);
  await page.goto('/studio');
  await expect(
    page.getByRole('link', { name: 'Начать работу со SREZ', exact: true }).locator('svg'),
  ).toHaveCount(0);
  await page.goto('/products/42');
  const next = page.getByRole('button', { name: 'Следующее фото', exact: true });
  await expect(next.locator('svg')).toHaveCount(1);
  await next.click();
  await expect(
    page.getByRole('group', { name: 'Галерея товара' }).getByRole('img').first(),
  ).toHaveAttribute('alt', /ракурс 2/);
  await page.goto('/brands/kontur');
  await expect(
    page.getByRole('link', { name: 'Все бренды', exact: true }).locator('svg'),
  ).toHaveCount(1);
  await expect(
    page.getByRole('link', { name: 'Сайт бренда', exact: true }).locator('svg'),
  ).toHaveCount(0);
});
