import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import type { Brand, ProductCard, ProductDetail } from '../src/lib/types';

const guestTitle = 'Маркетплейс независимых брендов одежды';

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
    if (path === '/api/auth/logout') {
      identity.signedIn = false;
      return route.fulfill({ status: 204 });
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
async function aligned(page: Page, id: string) {
  await expect
    .poll(async () =>
      page.locator('#' + id).evaluate((section) => {
        const top = section.getBoundingClientRect().top;
        const nav = document.querySelector('.welcome-nav')!;
        return Math.abs(top - nav.getBoundingClientRect().bottom);
      }),
    )
    .toBeLessThanOrEqual(2);
}

function sceneNavigation(page: Page) {
  return page.getByRole('navigation', { name: 'Сцены знакомства с SREZ' });
}

async function expectAppHeader(page: Page, signedIn: boolean) {
  const banner = page.getByRole('banner');
  await expect(banner).toHaveCSS('background-color', 'rgb(246, 245, 241)');
  await expect(banner.getByRole('link', { name: 'SREZ — главная' })).toHaveAttribute('href', '/');
  await expect(banner.locator('#main-navigation a')).toHaveText([
    'Каталог',
    'Бренды',
    'Вишлисты',
    'Мои заказы',
    'Студия бренда',
  ]);
  await expect(banner.getByRole('link', { name: 'Избранное' })).toHaveAttribute(
    'href',
    '/favorites',
  );
  await expect(banner.getByRole('link', { name: 'Корзина' })).toHaveAttribute('href', '/cart');
  await expect(
    banner.getByRole('link', { name: signedIn ? 'Мой профиль' : 'Войти', exact: true }),
  ).toHaveAttribute('href', signedIn ? '/account' : '/login');
}

async function expectAuthFrame(page: Page) {
  await expect(page.getByRole('banner')).toHaveCount(0);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'SREZ — главная' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Продолжить без входа' })).toHaveAttribute(
    'href',
    '/',
  );
}

for (const width of [1440, 1024, 768, 390, 320]) {
  test('welcome scenes, links and scroll at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width <= 620 ? 844 : 900 });
    const writes = await fixtures(page);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('heading', { level: 1, name: /Своя/ })).toBeVisible();
    await expectAppHeader(page, true);
    await expect(sceneNavigation(page).getByRole('link', { name: 'Начало' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    await expect(page.locator('#welcome-brands')).toHaveCSS(
      'background-color',
      'rgb(231, 229, 220)',
    );
    await expect(page.locator('.welcome-dark')).toHaveCount(0);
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
    await sceneNavigation(page).getByRole('link', { name: 'Вещи', exact: true }).click();
    await expect(page).toHaveURL(/#welcome-things$/);
    await aligned(page, 'welcome-things');
    await expect(sceneNavigation(page).getByRole('link', { name: 'Вещи' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    await page.screenshot({ path: testInfo.outputPath('welcome-things-' + width + '.png') });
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
      .locator('.button')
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

test('the signed-in desktop header opens all destinations and supports logout', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtures(page);
  await page.goto('/');
  const header = page.getByRole('banner');
  for (const [label, path] of [
    ['Каталог', '/catalog'],
    ['Бренды', '/brands'],
    ['Вишлисты', '/wishlists'],
    ['Мои заказы', '/orders'],
    ['Студия бренда', '/studio'],
    ['Избранное', '/favorites'],
    ['Корзина', '/cart'],
    ['Мой профиль', '/account'],
  ]) {
    await header.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(new URL(path, page.url()).href);
    await expect(page.getByRole('main')).toBeFocused();
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: /Своя/ })).toBeVisible();
  }

  await header.getByRole('link', { name: 'Мой профиль' }).click();
  await page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: guestTitle })).toBeVisible();
  await expectAppHeader(page, false);
  await page.reload();
  await expectAppHeader(page, false);
});

test('the signed-in mobile home menu opens, closes and restores focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  await page.goto('/');
  await expectAppHeader(page, true);
  const menu = page.getByRole('button', { name: /^(Открыть|Закрыть) меню$/ });
  const nav = page.getByRole('navigation', { name: 'Основная навигация' });
  const catalog = nav.getByRole('link', { name: 'Каталог' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(nav).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(catalog).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/catalog$/);
  await expect(page.getByRole('main')).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: /Своя/ })).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  await page.reload();
  await expectAppHeader(page, true);
});

test('legacy fragments, scene history, keyboard focus and regular/brand headers', async ({
  page,
}) => {
  await fixtures(page);
  await page.goto('/#welcome-character');
  await aligned(page, 'welcome-brands');
  await expect(page).toHaveURL(/#welcome-character$/);
  await sceneNavigation(page).getByRole('link', { name: 'Вещи', exact: true }).focus();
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
  await page.goBack();
  await aligned(page, 'welcome-brands');
  await page.locator('.brand-tile').click();
  await expect(page.locator('.header .brand-wordmark')).toBeVisible();
  await expect(page.getByRole('banner').getByRole('navigation')).toHaveCount(1);
  await page.goBack();
  await aligned(page, 'welcome-brands');
  await expectAppHeader(page, true);
});

test('native scrolling reaches new arrivals without adding history', async ({ page }) => {
  await fixtures(page);
  await page.goto('/#welcome-brands');
  await aligned(page, 'welcome-brands');
  await expect(page.locator('.brand-tile')).toBeVisible();
  const initialScroll = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 650);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(initialScroll);
  await expect(page.locator('#welcome-things')).toBeInViewport();
  await expect(page).toHaveURL(/#welcome-brands$/);
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('scene links respond to taps without changing ordinary content clicks', async ({ page }) => {
    await fixtures(page);
    await page.goto('/');
    const link = sceneNavigation(page).getByRole('link', { name: 'Вещи', exact: true });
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
    await page.locator('#welcome-brands').scrollIntoViewIfNeeded();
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
      await expect(main.getByRole('heading', { level: 1, name: guestTitle })).toBeVisible();
      await expectAppHeader(page, false);
      const intro = page.locator('#welcome-intro');
      const closing = page.locator('.guest-closing');
      await expect(intro.locator('.welcome-actions a')).toHaveText([
        'Смотреть каталог',
        'Создать аккаунт',
        'Войти',
      ]);
      await expect(closing.locator('.welcome-actions a')).toHaveText([
        'Создать аккаунт',
        'Смотреть каталог',
        'Войти',
      ]);
      await expect(intro.getByRole('link', { name: 'Смотреть каталог' })).toHaveClass(
        /button--solid/,
      );
      const register = closing.getByRole('link', { name: 'Создать аккаунт' });
      await expect(register).toHaveAttribute('href', '/register');
      await expect(register).toHaveClass(/button--solid/);
      await expect(closing.getByRole('link', { name: 'Войти', exact: true })).toHaveAttribute(
        'href',
        '/login',
      );
      await expect(closing).toHaveCSS('background-color', 'rgb(234, 231, 223)');
      await expect(page.locator('#welcome-discover')).toHaveCSS(
        'background-color',
        'rgb(28, 27, 25)',
      );
      const guestNavigation = sceneNavigation(page);
      await expect(guestNavigation.getByRole('link', { name: 'Что такое SREZ' })).toHaveAttribute(
        'aria-current',
        'location',
      );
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
      await page.screenshot({ path: testInfo.outputPath('guest-intro-' + width + '.png') });
      const discoverLink = guestNavigation.getByRole('link', { name: 'Возможности', exact: true });
      await discoverLink.click();
      await expect(page).toHaveURL(/#welcome-discover$/);
      await aligned(page, 'welcome-discover');
      await expect(discoverLink).toHaveAttribute('aria-current', 'location');
      const catalog = page
        .locator('.guest-benefits')
        .getByRole('link', { name: 'Выбирай Каталог' });
      await page.screenshot({ path: testInfo.outputPath('guest-discover-' + width + '.png') });
      await catalog.click();
      await expect(page).toHaveURL(/\/catalog$/);
      await expect(page.getByRole('heading', { name: 'Каталог', exact: true })).toBeVisible();
      await expect(page.getByRole('banner').locator('#main-navigation')).toHaveCount(1);
      await page.locator('.product-tile').first().getByRole('link').first().click();
      await expect(page).toHaveURL(/\/products\/42$/);
      await expect(page.getByRole('heading', { name: product.name, exact: true })).toBeVisible();
      await page.goto('/brands/kontur');
      await expect(page.locator('.header .brand-wordmark')).toBeVisible();
      await page.locator('.header .brand-wordmark').click();
      await expect(main.getByRole('heading', { name: guestTitle })).toBeVisible();
      await expect(page.locator('.header .wordmark')).toHaveText('SREZ®');
      await register.click();
      await expect(page).toHaveURL(/\/register$/);
      await expect(page.getByRole('heading', { name: 'Регистрация', exact: true })).toBeVisible();
      await expectAuthFrame(page);
      await expect(main).toBeFocused();
      await main.getByRole('link', { name: 'Войти', exact: true }).click();
      await expect(page).toHaveURL(/\/login$/);
      await expectAuthFrame(page);
      await page.goBack();
      await expect(page).toHaveURL(/\/register$/);
      await page.goBack();
      await closing.getByRole('link', { name: 'Войти', exact: true }).click();
      await expect(page).toHaveURL(/\/login$/);
      await page.getByLabel('Email или имя пользователя', { exact: true }).fill('welcome_user_1');
      await page.getByLabel('Пароль', { exact: true }).fill('SREZ preview test password 123');
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(main.getByRole('heading', { name: /Своя/ })).toBeVisible();
      await expectAppHeader(page, true);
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
    const banner = page.getByRole('banner');
    await expect(banner).toHaveCSS('background-color', 'rgb(246, 245, 241)');
    await expect(banner.getByRole('link')).toHaveCount(1);
    await expect(banner.getByRole('navigation')).toHaveCount(0);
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
  const profile = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/profile',
  );
  await sessionEvent(page, 'session-changed');
  expect(await (await profile).json()).toMatchObject({ username: 'welcome_user_2' });
  await expect(page.getByRole('link', { name: 'Мой профиль' })).toHaveText(/welcome_user_2/);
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
  await page.evaluate(() => {
    location.hash = 'welcome-discover';
  });
  await expect(page).toHaveURL(/#welcome-discover$/);
  identity.signedIn = true;
  await sessionEvent(page, 'session-changed');
  await expect(page.locator('.welcome-guest')).toHaveCount(0);
  await aligned(page, 'welcome-brands');
  await expect(page).toHaveURL(/#welcome-discover$/);
  await page.goBack();
  await expect(page).toHaveURL(/#welcome-brands$/);
  await expect(page.locator('#welcome-brands')).toBeFocused();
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
        await sceneNavigation(page).getByRole('link', { name: 'Вещи', exact: true }).click();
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

for (const [width, signedIn] of [
  [1440, true],
  [1440, false],
  [390, true],
  [390, false],
] as const) {
  test(`drag selection keeps multiline heading highlights separate for ${signedIn ? 'members' : 'guests'} at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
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
    expect(lines).toHaveLength(signedIn ? 2 : 3);
    for (const [index, line] of lines.entries()) {
      expect(line.left).toBeGreaterThanOrEqual(0);
      expect(line.right).toBeLessThanOrEqual(width);
      if (index === 0) continue;
      const previous = lines[index - 1];
      expect(line.top).toBeGreaterThan(previous.bottom);
      expect(line.top - previous.top).toBeLessThan(previous.height * 1.12);
    }
    const first = lines[0];
    const last = lines.at(-1)!;
    await page.mouse.move(first.left + 1, first.top + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.right + 1, last.top + last.height / 2, { steps: 20 });
    await page.mouse.up();
    const expected = (signedIn ? 'Своя форма.' : guestTitle).replace(/\s/g, '');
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
    const navigation = sceneNavigation(page);
    await navigation.getByRole('link', { name: 'Возможности', exact: true }).tap();
    await expect(page).toHaveURL(/#welcome-discover$/);
    await aligned(page, 'welcome-discover');
    await page.locator('#guest-discover-title').tap();
    await expect(page).toHaveURL(/#welcome-discover$/);
    await navigation.getByRole('link', { name: 'Что такое SREZ' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#welcome-intro$/);
    await aligned(page, 'welcome-intro');
    await page.keyboard.press('Tab');
    await expect(
      page.locator('#welcome-intro').getByRole('link', { name: 'Смотреть каталог' }),
    ).toBeFocused();
    await page
      .locator('.guest-closing')
      .getByRole('link', { name: 'Создать аккаунт', exact: true })
      .tap();
    await expect(page).toHaveURL(/\/register$/);
  });
});

test('guest Back to a hashless URL restores the intro and its first action', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtures(page, { signedIn: false, userID: 1 });
  const intro = page.locator('#welcome-intro');
  const discover = page.locator('#welcome-discover');
  await page.goto('/?source=history');
  await expectAppHeader(page, false);
  await sceneNavigation(page).getByRole('link', { name: 'Возможности', exact: true }).focus();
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
  await expect(intro.getByRole('link', { name: 'Смотреть каталог', exact: true })).toBeFocused();

  await page.goForward();
  await expect(discover).toBeFocused();
  await aligned(page, 'welcome-discover');
  await page.keyboard.press('Tab');
  await expect(discover.getByRole('link', { name: 'Открывай Бренды', exact: true })).toBeFocused();
});

test('member scene switching settles on the last requested section', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await fixtures(page);
  await page.goto('/');
  const first = sceneNavigation(page).getByRole('link', { name: 'Начало' });
  const second = sceneNavigation(page).getByRole('link', { name: 'Бренды' });
  for (const link of [second, first, second, first, second]) await link.click();
  await expect(page).toHaveURL(/#welcome-brands$/);
  await aligned(page, 'welcome-brands');
  await expect(page.locator('#welcome-brands')).toBeFocused();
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
  await expect(closing.getByRole('link', { name: 'Войти', exact: true })).toHaveClass('text-link');
  const initial = await face.boundingBox();
  const initialScroll = await page.evaluate(() => scrollY);
  await storefront.focus();
  await page.keyboard.press('Tab');
  await expect(account).toBeFocused();
  await page.keyboard.press('Space');
  await expect(account).toHaveAttribute('aria-pressed', 'true');
  await expect(closing.getByRole('heading', { name: 'Личный аккаунт' })).toBeVisible();
  await expect(closing.getByText('Коллекции и бренды доступны без входа.')).toBeHidden();
  await expect(closing.locator('.guest-card--account')).toHaveCSS('transition-property', 'none');
  expect(await face.boundingBox()).toEqual(initial);
  expect(await page.evaluate(() => scrollY)).toBe(initialScroll);
  await page.screenshot({ path: testInfo.outputPath('guest-card-account.png') });
  await storefront.click();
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
