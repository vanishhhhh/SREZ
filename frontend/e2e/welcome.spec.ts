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
interface SessionFixture {
  signedIn: boolean;
  userID: number;
}
async function fixtures(
  page: Page,
  identity: SessionFixture = { signedIn: true, userID: 1 },
  count = 1,
) {
  const writes: string[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === '/api/auth/csrf')
      return identity.signedIn
        ? route.fulfill({ json: { csrf_token: 'test-only-csrf' } })
        : route.fulfill({ status: 401, json: { error: 'invalid credentials' } });
    if (path === '/api/auth/refresh' || path === '/api/auth/login') {
      if (path.endsWith('/login')) identity.signedIn = true;
      return identity.signedIn
        ? route.fulfill({
            json: { access_token: 'test-only-access', csrf_token: 'test-only-csrf' },
          })
        : route.fulfill({ status: 401, json: { error: 'session expired' } });
    }
    if (path === '/api/profile')
      return route.fulfill({
        json: {
          id: identity.userID,
          username: 'welcome_user_' + identity.userID,
          display_name: 'Участник ' + identity.userID,
          avatar_url: '',
          email: 'welcome@example.test',
          email_verification_required: true,
          email_verified_at: timestamp,
        },
      });
    if (path === '/api/cart') return route.fulfill({ json: { items: [], total_kopecks: 0 } });
    if (
      ['/api/favorites', '/api/wishlists', '/api/me/brands', '/api/me/brand-invitations'].includes(
        path,
      ) &&
      request.method() === 'GET'
    )
      return route.fulfill({ json: [] });
    if (request.method() !== 'GET') {
      writes.push(path);
      return route.fulfill({
        status: identity.signedIn ? 405 : 401,
        json: { error: 'session expired' },
      });
    }
    if (path === '/api/brands')
      return route.fulfill({
        json: Array.from({ length: count }, (_, i) => ({
          ...brand,
          id: i + 1,
          name: i ? 'Бренд с длинным русским названием ' + i : brand.name,
          slug: i ? 'brand-' + i : brand.slug,
        })),
      });
    if (path === '/api/brands/kontur') return route.fulfill({ json: brand });
    if (path === '/api/products/42') return route.fulfill({ json: product });
    if (path === '/api/products')
      return route.fulfill({
        json: Array.from({ length: count }, (_, i) => ({ ...card, id: 42 + i })),
        headers: {
          'X-Total-Count': String(count),
          'X-Page': '1',
          'X-Limit': new URL(request.url()).searchParams.get('limit') || '12',
          'X-Total-Pages': count ? '1' : '0',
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
const sceneNames = ['Начало', 'Бренды', 'Вещи'];
const sceneIds = ['welcome-intro', 'welcome-brands', 'welcome-things'];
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
for (const width of [1440, 1024, 768, 390, 320]) {
  test('welcome scenes, links and scroll at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width <= 620 ? 844 : 900 });
    const writes = await fixtures(page);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('heading', { level: 1, name: /Своя/ })).toBeVisible();
    await expect(page.locator('[data-welcome-scene]')).toHaveCount(3);
    await expect(page.locator('#latest .product-tile')).toHaveCount(1);
    await expect(page.locator('.brand-tile')).toHaveCount(1);
    const hero = page.locator('.welcome-intro img');
    await expect
      .poll(() => hero.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await expect
      .poll(() =>
        hero.evaluate((image: HTMLImageElement) =>
          image.currentSrc.includes('fashion-cover-mobile'),
        ),
      )
      .toBe(width <= 620);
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
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Создать аккаунт', exact: true }),
    ).toHaveCount(0);
    const actions = page.getByRole('navigation', { name: 'Разделы витрины' });
    await expect(actions.getByRole('link', { name: 'Смотреть каталог' })).toHaveAttribute(
      'href',
      '/catalog',
    );
    await expect(actions.getByRole('link', { name: 'Смотреть бренды' })).toHaveAttribute(
      'href',
      '/brands',
    );
    const boxes = await actions
      .locator('a')
      .evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().toJSON()),
      );
    expect(boxes.every((box) => box.height >= 52)).toBe(true);
    if (width > 620) {
      expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(1);
      expect(boxes[1].x - boxes[0].right).toBe(16);
    } else {
      expect(boxes[1].y - boxes[0].bottom).toBe(12);
      expect(boxes[0].x).toBe(boxes[1].x);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page
      .locator('.category-links')
      .getByRole('link', { name: 'Футболки', exact: true })
      .click();
    await expect(page).toHaveURL(/\/catalog\?category=tshirt$/);
    await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
  });
}

test('legacy fragments, scene history, keyboard focus and regular/brand headers', async ({
  page,
}) => {
  await fixtures(page);
  await page.goto('/#welcome-character');
  await aligned(page, 'welcome-brands');
  await expect(page).toHaveURL(/#welcome-character$/);
  const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
  await nav.getByRole('link', { name: 'Вещи', exact: true }).focus();
  await page.keyboard.press('Enter');
  await aligned(page, 'welcome-things');
  await expect(page.locator('#welcome-things')).toBeFocused();
  await page.goBack();
  await aligned(page, 'welcome-brands');
  await expect(page.locator('#welcome-brands')).toBeFocused();
  await page.goForward();
  await aligned(page, 'welcome-things');
  await expect(page.locator('#welcome-things')).toBeFocused();
  await page.reload();
  await aligned(page, 'welcome-things');
  await nav.getByRole('link', { name: 'Бренды', exact: true }).click();
  await aligned(page, 'welcome-brands');
  await page.locator('.brand-tile').click();
  await expect(page.locator('.header .brand-wordmark')).toBeVisible();
  await expect(page.locator('.welcome-nav')).toHaveCount(0);
  await page.goBack();
  await aligned(page, 'welcome-brands');
  await expect(page.locator('.header .wordmark')).toHaveText('SREZ®');
});

test('native scrolling updates the active scene without adding history', async ({ page }) => {
  await fixtures(page);
  await page.goto('/#welcome-brands');
  await aligned(page, 'welcome-brands');
  await expect(page.locator('.brand-tile')).toBeVisible();
  await page.mouse.wheel(0, 650);
  await expect(
    page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' }).getByRole('link', {
      name: 'Вещи',
      exact: true,
    }),
  ).toHaveAttribute('aria-current', 'location');
  await expect(page).toHaveURL(/#welcome-brands$/);
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('scene links respond to taps without changing ordinary content clicks', async ({ page }) => {
    await fixtures(page);
    await page.goto('/');
    const link = page
      .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
      .getByRole('link', { name: 'Вещи', exact: true });
    await link.tap();
    await aligned(page, 'welcome-things');
    await page.getByRole('heading', { name: 'Новые поступления', exact: true }).tap();
    await expect(page).toHaveURL(/#welcome-things$/);
    await page
      .locator('#welcome-things')
      .getByRole('link', { name: 'Смотреть каталог', exact: true })
      .tap();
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
    await expect(page.getByRole('heading', { level: 1, name: /Своя/ })).toBeVisible();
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
      page.getByRole('heading', { name: 'Пока нет опубликованных брендов', exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    page.getByRole('heading', { name: 'Пока нет опубликованных товаров', exact: true }),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

test('decorative action arrows are absent while gallery and back controls keep their icons', async ({
  page,
}) => {
  await fixtures(page, { signedIn: false, userID: 1 });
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

for (const width of [1440, 1024, 768, 390, 320]) {
  test(
    'guest preview, public discovery and auth return at ' + width + 'px',
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width <= 620 ? 844 : 900 });
      const identity = { signedIn: false, userID: 1 };
      const calls: string[] = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.startsWith('/api/'))
          calls.push(new URL(request.url()).pathname);
      });
      await fixtures(page, identity);
      await page.goto('/');
      const main = page.getByRole('main');
      await expect(
        main.getByRole('heading', { level: 1, name: /Маркетплейс независимых брендов/ }),
      ).toBeVisible();
      await expect(page.locator('[data-welcome-scene]')).toHaveCount(2);
      await expect(page.locator('.product-tile,.brand-tile')).toHaveCount(0);
      expect(
        calls.filter((path) =>
          [
            '/api/brands',
            '/api/products',
            '/api/favorites',
            '/api/cart',
            '/api/wishlists',
          ].includes(path),
        ),
      ).toEqual([]);
      await page.evaluate(() => document.fonts.ready);
      const hero = page.locator('.guest-intro img');
      await expect
        .poll(() => hero.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(0);
      await expect
        .poll(() =>
          hero.evaluate((image: HTMLImageElement) =>
            image.currentSrc.includes('guest-cover-mobile'),
          ),
        )
        .toBe(width <= 620);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect(main.getByRole('link', { name: 'Смотреть каталог', exact: true })).toHaveCount(
        2,
      );
      await page.screenshot({ path: testInfo.outputPath('guest-intro-' + width + '.png') });
      await main
        .getByRole('navigation')
        .getByRole('link', { name: 'Возможности', exact: true })
        .click();
      await aligned(page, 'welcome-discover');
      await page.screenshot({ path: testInfo.outputPath('guest-discover-' + width + '.png') });
      await page
        .locator('#welcome-discover')
        .getByRole('link', { name: 'Смотреть каталог', exact: true })
        .click();
      await expect(page).toHaveURL(/\/catalog$/);
      await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
      await page.locator('.product-tile').first().getByRole('link').first().click();
      await expect(page).toHaveURL(/\/products\/42$/);
      await expect(page.getByRole('heading', { name: product.name, exact: true })).toBeVisible();
      await page.goto('/brands/kontur');
      await expect(page.locator('.header .brand-wordmark')).toBeVisible();
      await page.locator('.header .brand-wordmark').click();
      await expect(
        main.getByRole('heading', { name: /Маркетплейс независимых брендов/ }),
      ).toBeVisible();
      await expect(page.locator('.header .wordmark')).toHaveText('SREZ®');
      await main.getByRole('link', { name: 'Создать аккаунт', exact: true }).first().click();
      await expect(page).toHaveURL(/\/register$/);
      await expect(page.getByRole('heading', { name: 'Регистрация', exact: true })).toBeVisible();
      await page.locator('.auth-panel').getByRole('link', { name: 'Войти', exact: true }).click();
      await page.getByLabel('Email или имя пользователя', { exact: true }).fill('welcome_user_1');
      await page.getByLabel('Пароль', { exact: true }).fill('SREZ preview test password 123');
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(main.getByRole('heading', { name: /Своя/ })).toBeVisible();
      await expect(main.getByRole('link', { name: 'Создать аккаунт', exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    },
  );
}

test('session restoration never flashes registration or fetches discovery prematurely', async ({
  page,
}, testInfo) => {
  await fixtures(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/profile', async (route) => {
    await pending;
    await route.fallback();
  });
  const discovery: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/(brands|products)(\?|$)/.test(request.url())) discovery.push(request.url());
  });
  await page.goto('/');
  try {
    await expect(
      page.getByRole('status').filter({ hasText: 'Восстанавливаем сессию' }),
    ).toBeVisible();
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Создать аккаунт', exact: true }),
    ).toHaveCount(0);
    await expect(page.locator('.welcome-guest,.welcome-intro')).toHaveCount(0);
    expect(discovery).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('session-loading.png') });
  } finally {
    release();
  }
  await expect(page.getByRole('heading', { name: /Своя/ })).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Создать аккаунт', exact: true }),
  ).toHaveCount(0);
});

async function sessionEvent(page: Page, event: 'logout' | 'session-changed') {
  await page.evaluate((event) => {
    const channel = new BroadcastChannel('srez-session-events');
    channel.postMessage(event);
    channel.close();
  }, event);
}

test('logout and account changes replace the root experience through the existing session provider', async ({
  page,
}) => {
  const identity = { signedIn: true, userID: 1 };
  await fixtures(page, identity);
  let reads = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/brands') reads++;
  });
  await page.goto('/#welcome-brands');
  await expect(page.locator('.brand-tile')).toHaveCount(1);
  const before = reads;
  identity.userID = 2;
  await sessionEvent(page, 'session-changed');
  await expect(page.getByRole('link', { name: 'Мой профиль', exact: true })).toContainText(
    'welcome_user_2',
  );
  await expect.poll(() => reads).toBeGreaterThan(before);
  await aligned(page, 'welcome-brands');
  identity.signedIn = false;
  await sessionEvent(page, 'logout');
  await expect(page.locator('.welcome-guest')).toBeVisible();
  await aligned(page, 'welcome-discover');
  await expect(page).toHaveURL(/\/#welcome-brands$/);
  await expect(page.locator('.brand-tile,.product-tile')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Мой профиль', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.welcome-guest')).toBeVisible();
  await aligned(page, 'welcome-discover');
  await page
    .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
    .getByRole('link', { name: 'Возможности', exact: true })
    .click();
  identity.signedIn = true;
  await sessionEvent(page, 'session-changed');
  await expect(page.locator('.welcome-guest')).toHaveCount(0);
  await aligned(page, 'welcome-brands');
  await expect(page).toHaveURL(/#welcome-discover$/);
  await page.goBack();
  await aligned(page, 'welcome-brands');
});

test('an expired session replaces discovery with the guest preview without redirecting', async ({
  page,
}) => {
  const identity = { signedIn: true, userID: 1 };
  await fixtures(page, identity);
  await page.goto('/#welcome-things');
  const favorite = page
    .locator('.product-tile')
    .getByRole('button', { name: 'Добавить в избранное', exact: true });
  await expect(favorite).toBeEnabled();
  identity.signedIn = false;
  await favorite.click();
  await expect(page.locator('.welcome-guest')).toBeVisible();
  await expect(page).toHaveURL(/\/#welcome-things$/);
  await aligned(page, 'welcome-discover');
});

test('session changes on a public catalog route preserve its filters and location', async ({
  page,
}) => {
  const identity = { signedIn: true, userID: 1 };
  await fixtures(page, identity);
  await page.goto('/catalog?category=tshirt&sort=price_desc');
  await expect(page.getByRole('link', { name: 'Мой профиль', exact: true })).toBeVisible();
  identity.signedIn = false;
  await sessionEvent(page, 'logout');
  await expect(page.getByRole('link', { name: 'Мой профиль', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/catalog\?category=tshirt&sort=price_desc$/);
  await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
  await expect(page.locator('.product-tile')).toHaveCount(1);
});

test('uncertain restoration keeps auth prompts hidden and allows public browsing and retry', async ({
  page,
}) => {
  await fixtures(page);
  let unavailable = true;
  await page.route('**/api/auth/csrf', (route) => (unavailable ? route.abort() : route.fallback()));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Повторить проверку', exact: true })).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Создать аккаунт', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('link', { name: 'Смотреть каталог', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
  await page.locator('.header .wordmark').click();
  unavailable = false;
  await page.getByRole('button', { name: 'Повторить проверку', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Своя/ })).toBeVisible();
});

for (const width of [1440, 390])
  for (const count of [0, 4]) {
    test(
      'discovery stays balanced with ' + count + ' available items at ' + width + 'px',
      async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: width <= 620 ? 844 : 900 });
        await fixtures(page, { signedIn: true, userID: 1 }, count);
        await page.goto('/#welcome-brands');
        await aligned(page, 'welcome-brands');
        if (count) await expect(page.locator('.brand-tile')).toHaveCount(count);
        else
          await expect(
            page.getByRole('heading', { name: 'Пока нет опубликованных брендов', exact: true }),
          ).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('brands-count-' + count + '.png') });
        await page
          .getByRole('navigation', { name: 'Сцены знакомства с SREZ' })
          .getByRole('link', { name: 'Вещи', exact: true })
          .click();
        await aligned(page, 'welcome-things');
        if (count) await expect(page.locator('.product-tile')).toHaveCount(count);
        else
          await expect(
            page.getByRole('heading', { name: 'Пока нет опубликованных товаров', exact: true }),
          ).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('products-count-' + count + '.png') });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      },
    );
  }

for (const signedIn of [true, false]) {
  test(`drag selection keeps multiline heading highlights separate for ${signedIn ? 'members' : 'guests'}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fixtures(page, { signedIn, userID: 1 });
    await page.goto('/');
    const heading = page.locator(signedIn ? '#welcome-title' : '#guest-title');
    await expect(heading).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const lines = await heading.evaluate((element) => {
      const range = document.createRange();
      return [...element.children].flatMap((line) => {
        range.selectNodeContents(line);
        return [...range.getClientRects()]
          .filter(({ width }) => width > 0)
          .map((rect) => rect.toJSON());
      });
    });
    expect(lines.length).toBeGreaterThan(1);
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i].top).toBeGreaterThanOrEqual(lines[i - 1].bottom - 1);
    }
    const first = lines[0];
    const last = lines.at(-1)!;
    await page.mouse.move(first.left + 1, first.top + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.right + 1, last.top + last.height / 2, { steps: 20 });
    await page.mouse.up();
    const expected = signedIn ? 'Свояформа.' : 'Маркетплейснезависимыхбрендоводежды';
    expect(await page.evaluate(() => getSelection()!.toString().replace(/\s/g, ''))).toBe(expected);
    await page.screenshot({ path: testInfo.outputPath('multiline-selection.png') });
  });
}

test('button hover and keyboard focus keep their geometry', async ({ page }, testInfo) => {
  await fixtures(page);
  await page.goto('/');
  const primary = page
    .locator('#welcome-intro')
    .getByRole('link', { name: 'Смотреть каталог', exact: true });
  await primary.scrollIntoViewIfNeeded();
  const geometry = await primary.boundingBox();
  await primary.hover();
  expect(await primary.boundingBox()).toEqual(geometry);
  await primary.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(primary).toBeFocused();
  await expect(primary).toHaveCSS('outline-style', 'solid');
  await expect(primary).toHaveCSS('outline-color', 'rgb(23, 23, 22)');
  expect(await primary.boundingBox()).toEqual(geometry);
  await page.screenshot({ path: testInfo.outputPath('button-focus.png') });
});

test.describe('guest touch and reduced motion', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('guest scenes remain usable with touch, keyboard and reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await fixtures(page, { signedIn: false, userID: 1 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
    await nav.getByRole('link', { name: 'Возможности', exact: true }).tap();
    await aligned(page, 'welcome-discover');
    await page.locator('#guest-discover-title').tap();
    await expect(page).toHaveURL(/#welcome-discover$/);
    await nav.getByRole('link', { name: 'Что такое SREZ', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#welcome-intro')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      page.locator('#welcome-intro').getByRole('link', { name: 'Смотреть каталог', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Создать аккаунт', exact: true }).first(),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/register$/);
  });
});

test('guest Back to a hashless URL returns Tab to the intro in reduced motion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtures(page, { signedIn: false, userID: 1 });
  const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
  const intro = page.locator('#welcome-intro');
  const discover = page.locator('#welcome-discover');
  await page.goto('/?source=history');
  await nav.getByRole('link', { name: 'Возможности', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\?source=history#welcome-discover$/);
  await expect(discover).toBeFocused();
  await aligned(page, 'welcome-discover');
  await page.keyboard.press('Tab');
  await expect(discover.getByRole('link', { name: 'Открывай Бренды', exact: true })).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(/\?source=history$/);
  await expect(intro).toBeFocused();
  await aligned(page, 'welcome-intro');
  await page.keyboard.press('Tab');
  await expect(intro.getByRole('link', { name: 'Смотреть каталог' })).toBeFocused();
  await aligned(page, 'welcome-intro');

  await page.goForward();
  await expect(discover).toBeFocused();
  await aligned(page, 'welcome-discover');
  await page.keyboard.press('Tab');
  await expect(discover.getByRole('link', { name: 'Открывай Бренды', exact: true })).toBeFocused();
});

test('guest scene switching settles on the last requested section', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await fixtures(page, { signedIn: false, userID: 1 });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
  const first = nav.getByRole('link', { name: 'Что такое SREZ', exact: true });
  const second = nav.getByRole('link', { name: 'Возможности', exact: true });
  for (const link of [second, first, second, first, second]) await link.click();
  await expect(page).toHaveURL(/#welcome-discover$/);
  await aligned(page, 'welcome-discover');
  await expect(page.locator('#welcome-discover')).toBeFocused();
  await expect(second).toHaveAttribute('aria-current', 'location');
});

test('guest capabilities link to public brands and catalog and return to favorites after login', async ({
  page,
}) => {
  await fixtures(page, { signedIn: false, userID: 1 });
  await page.goto('/#welcome-discover');
  const benefits = page.locator('.guest-benefits');
  await expect(
    benefits.getByRole('link', { name: 'Открывай Бренды', exact: true }),
  ).toHaveAttribute('href', '/brands');
  await expect(
    benefits.getByRole('link', { name: 'Выбирай Каталог', exact: true }),
  ).toHaveAttribute('href', '/catalog');
  const favorites = benefits.getByRole('link', { name: 'Сохраняй Избранное', exact: true });
  await expect(favorites).toHaveAttribute('href', '/favorites');
  await benefits.getByRole('link', { name: 'Выбирай Каталог', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(favorites).toBeFocused();
  await expect(favorites).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login$/);
  const form = page.getByRole('form', { name: 'Вход', exact: true });
  await form.getByLabel('Email или имя пользователя', { exact: true }).fill('welcome_user_1');
  await form.getByLabel('Пароль', { exact: true }).fill('SREZ preview test password 123');
  await form.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/favorites$/);
  await expect(page.getByRole('heading', { name: 'Избранное', exact: true })).toBeVisible();
});

test('guest closing cards swap with pointer and keyboard in a stable layout', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtures(page, { signedIn: false, userID: 1 });
  await page.goto('/#welcome-discover');
  const closing = page.getByRole('region', { name: 'Место для твоего почерка' });
  const controls = closing.getByRole('group', { name: 'Выбери карточку' });
  const storefront = controls.getByRole('button', { name: 'Витрина', exact: true });
  const account = controls.getByRole('button', { name: 'Аккаунт', exact: true });
  const face = closing.locator('.guest-deck__stage');
  await controls.scrollIntoViewIfNeeded();
  await expect(storefront).toHaveAttribute('aria-pressed', 'true');
  await expect(closing.getByRole('heading', { name: 'Открытая витрина' })).toBeVisible();
  await expect(
    closing.getByText('Сохраняй избранное, собирай вишлисты и следи за заказами.'),
  ).toBeHidden();
  await expect(closing.getByRole('link', { name: 'Создать аккаунт' })).toHaveClass(/button--solid/);
  await expect(closing.getByRole('link', { name: 'Смотреть каталог' })).toHaveClass(
    /button--outline/,
  );
  const initial = await face.boundingBox();
  const initialScroll = await page.evaluate(() => scrollY);
  await account.click();
  await expect(account).toHaveAttribute('aria-pressed', 'true');
  await expect(closing.getByRole('heading', { name: 'Личный аккаунт' })).toBeVisible();
  await expect(closing.getByText('Коллекции и бренды доступны без входа.')).toBeHidden();
  await expect(closing.locator('.guest-card--account')).toHaveCSS('transition-property', 'none');
  expect(await face.boundingBox()).toEqual(initial);
  expect(await page.evaluate(() => scrollY)).toBe(initialScroll);
  await page.screenshot({ path: testInfo.outputPath('guest-card-account.png') });
  await account.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(storefront).toBeFocused();
  await page.keyboard.press('Space');
  await expect(storefront).toHaveAttribute('aria-pressed', 'true');
  await expect(closing.getByRole('heading', { name: 'Открытая витрина' })).toBeVisible();
  await expect(closing.getByRole('heading', { name: 'Личный аккаунт' })).toHaveCount(0);
  expect(await face.boundingBox()).toEqual(initial);
  await expect(page).toHaveURL(/#welcome-discover$/);
  await page.screenshot({ path: testInfo.outputPath('guest-card-storefront.png') });
});

test.describe('guest panels and closing on touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 790 } });
  test('feature panels and both cards work on a narrow touch screen', async ({ page }) => {
    await fixtures(page, { signedIn: false, userID: 1 });
    await page.goto('/#welcome-discover');
    const discover = page.locator('#welcome-discover');
    await discover.getByRole('link', { name: 'Открывай Бренды' }).tap();
    await expect(page).toHaveURL(/\/brands$/);
    await page.goBack();
    await aligned(page, 'welcome-discover');
    await discover.getByRole('link', { name: 'Выбирай Каталог' }).tap();
    await expect(page).toHaveURL(/\/catalog$/);
    await page.goBack();
    await aligned(page, 'welcome-discover');
    const controls = discover.getByRole('group', { name: 'Выбери карточку' });
    await controls.getByRole('button', { name: 'Аккаунт' }).tap();
    await expect(discover.getByRole('heading', { name: 'Личный аккаунт' })).toBeVisible();
    await expect(discover.getByText('Коллекции и бренды доступны без входа.')).toBeHidden();
    await controls.getByRole('button', { name: 'Витрина' }).tap();
    await expect(discover.getByRole('heading', { name: 'Открытая витрина' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect(page).toHaveURL(/#welcome-discover$/);
  });
});
