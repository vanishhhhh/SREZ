import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import type { Cart, Order } from '../src/features/buyer/types';
import type { Brand, MyBrand, ProductCard, ProductDetail } from '../src/lib/types';

const guestTitle = 'Одежда независимых брендов';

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
const member: MyBrand = { brand, role: 'owner' };
const cart: Cart = {
  items: [
    {
      id: 1,
      product_variant_id: 1,
      quantity: 2,
      product: {
        product_id: card.id,
        brand_id: brand.id,
        name: card.name,
        preview_image_url: card.preview_image_url,
        color: 'Графит',
        size: 'M',
        unit_price_kopecks: card.price_kopecks,
      },
      availability: 'available',
      subtotal_kopecks: card.price_kopecks * 2,
    },
  ],
  total_kopecks: card.price_kopecks * 2,
};
const order: Order = {
  id: 31,
  status: 'expired',
  created_at: timestamp,
  cancel_before: '2026-11-29T12:15:00Z',
  cancelled_at: null,
  expired_at: '2026-11-29T12:15:00Z',
  total_kopecks: card.price_kopecks,
  items: [
    {
      product_variant_id: 1,
      product_id: card.id,
      brand_id: brand.id,
      product_name: card.name,
      color: 'Графит',
      size: 'M',
      quantity: 1,
      unit_price_kopecks: card.price_kopecks,
      subtotal_kopecks: card.price_kopecks,
    },
  ],
};

interface SessionFixture {
  signedIn: boolean;
  userID: number;
  brands?: MyBrand[];
  invitations?: MyBrand[];
  personal?: boolean;
  favorite?: boolean;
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
    if (path === '/api/cart')
      return route.fulfill({ json: identity.personal ? cart : { items: [], total_kopecks: 0 } });
    if (path === '/api/favorites')
      return route.fulfill({
        json: identity.favorite ? [{ product_id: card.id, product: card }] : [],
      });
    if (path === '/api/favorites/42' && ['POST', 'DELETE'].includes(request.method())) {
      identity.favorite = request.method() === 'POST';
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/orders') return route.fulfill({ json: identity.personal ? [order] : [] });
    if (path === '/api/orders/31') return route.fulfill({ json: order });
    if (path === '/api/wishlists')
      return route.fulfill({
        json: identity.personal
          ? [
              {
                id: 9,
                title: 'На зиму',
                description: '',
                visibility: 'private',
                item_count: 0,
                created_at: timestamp,
                updated_at: timestamp,
              },
            ]
          : [],
      });
    if (path === '/api/me/brands') return route.fulfill({ json: identity.brands || [] });
    if (path === '/api/me/brand-invitations')
      return route.fulfill({ json: identity.invitations || [] });
    if (path === '/api/brands/1/manage') return route.fulfill({ json: brand });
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
    if (path === '/api/products') {
      const params = new URL(request.url()).searchParams;
      const rows = Array.from({ length: count }, (_, i) => ({ ...card, id: 42 + i }));
      const category = params.get('category');
      const filtered = category ? rows.filter((item) => item.category === category) : rows;
      return route.fulfill({
        json: filtered,
        headers: {
          'X-Total-Count': String(filtered.length),
          'X-Page': '1',
          'X-Limit': params.get('limit') || '12',
          'X-Total-Pages': filtered.length ? '1' : '0',
        },
      });
    }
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
async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    page.viewportSize()!.width,
  );
}

async function openHeaderMenu(page: Page) {
  const toggle = page.getByRole('banner').getByRole('button', { name: 'Открыть меню' });
  if (await toggle.isVisible()) {
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Каталог', exact: true }),
    ).toBeFocused();
  }
}

for (const width of [1440, 390]) {
  test(`guest homepage, category history, public links and auth at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const privateReads: string[] = [];
    page.on('request', (request) => {
      if (/^\/api\/(cart|favorites|orders|wishlists|me)\b/.test(new URL(request.url()).pathname))
        privateReads.push(request.url());
    });
    await fixtures(page, { signedIn: false, userID: 1 }, 4);
    await page.goto('/');
    const header = page.getByRole('banner');
    const main = page.getByRole('main');
    const catalog = main.locator('#welcome-intro').getByRole('link', { name: 'Открыть каталог' });
    await expect(main.getByRole('heading', { level: 1, name: guestTitle })).toBeVisible();
    await expect(main.getByRole('heading', { name: 'Без аккаунта' })).toBeVisible();
    await expect(main.getByRole('heading', { name: 'С аккаунтом' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login');
    await expect(header.getByRole('link', { name: 'Создать аккаунт' })).toHaveAttribute(
      'href',
      '/register',
    );
    await expect(header.locator('.header-counter')).toHaveCount(0);
    await openHeaderMenu(page);
    await expect(header.getByRole('link', { name: 'Каталог' })).toHaveAttribute('href', '/catalog');
    await expect(header.getByRole('link', { name: 'Бренды' })).toHaveAttribute('href', '/brands');
    if (width < 850) {
      await page.keyboard.press('Escape');
      await expect(header.getByRole('button', { name: 'Открыть меню' })).toBeFocused();
    }
    await expect(catalog).toHaveAttribute('href', '/catalog');
    await expect(page.locator('#latest .product-tile')).toHaveCount(4);
    await expectNoOverflow(page);
    expect(privateReads).toEqual([]);

    const categories = page.getByRole('navigation', { name: 'Категории новых вещей' });
    if (width < 850)
      expect(await categories.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const outerwear = categories.getByRole('link', { name: 'Верхняя одежда' });
    await Promise.all([
      page.waitForRequest((request) => request.url().includes('limit=6&category=outerwear')),
      outerwear.click(),
    ]);
    await expect(outerwear).toHaveAttribute('aria-current', 'true');
    await expect(outerwear).toBeFocused();
    await expect(page.locator('#latest .product-tile')).toHaveCount(4);
    await categories.getByRole('link', { name: 'Брюки' }).click();
    await expect(
      main.getByRole('heading', { name: 'В этой категории пока нет вещей' }),
    ).toBeVisible();
    await page.goBack();
    await expect(outerwear).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#latest .product-tile')).toHaveCount(4);
    await page.goForward();
    await expect(
      main.getByRole('heading', { name: 'В этой категории пока нет вещей' }),
    ).toBeVisible();
    await main.getByRole('link', { name: 'Весь каталог' }).click();
    await expect(page).toHaveURL(/\/catalog\?category=pants$/);
    await expect(header.locator('.header-counter')).toHaveCount(2);

    await page.goto('/#welcome-brands');
    const row = page.locator('.home-brand-list').getByRole('link', { name: /КОНТУР/ });
    await expect(row).toContainText(brand.description);
    await row.click();
    await expect(page).toHaveURL(/\/brands\/kontur$/);
    await expect(header.getByRole('link', { name: 'КОНТУР — главная' })).toBeVisible();
    await page.goto('/');
    await header.getByRole('link', { name: 'Создать аккаунт' }).click();
    await expect(page.getByRole('heading', { name: 'Регистрация' })).toBeVisible();
    await expect(header).toHaveCount(0);
    await main.getByRole('link', { name: 'Войти' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(header).toHaveCount(0);
    await main.getByLabel('Email или имя пользователя', { exact: true }).fill('welcome_user_1');
    await main.getByLabel('Пароль', { exact: true }).fill('SREZ test password 123');
    await main.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      main.getByRole('heading', { level: 1, name: 'Участник 1, здравствуйте' }),
    ).toBeVisible();
  });

  for (const access of ['none', 'invited', 'active'] as const) {
    test(`home and Studio for a signed-in user with ${access} access at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await fixtures(page, {
        signedIn: true,
        userID: 1,
        personal: access === 'active',
        favorite: access === 'active',
        brands: access === 'active' ? [member] : [],
        invitations: access === 'invited' ? [{ ...member, role: 'editor' }] : [],
      });
      const main = page.getByRole('main');
      const header = page.getByRole('banner');
      await page.goto('/');
      await expect(
        main.getByRole('heading', { level: 1, name: 'Участник 1, здравствуйте' }),
      ).toBeVisible();
      await expect(main.getByRole('heading', { name: 'Покупка', exact: true })).toBeVisible();
      await expect(main.getByRole('heading', { name: 'Сохранённое', exact: true })).toBeVisible();
      await expect(main.getByRole('heading', { name: 'Новые вещи' })).toBeVisible();
      await expect(main.getByRole('region', { name: 'Корзина', exact: true })).toBeVisible();
      await expect(main.getByRole('region', { name: 'Избранное', exact: true })).toBeVisible();
      await expect(header.getByRole('link', { name: 'Мой профиль' })).toHaveAttribute(
        'href',
        '/account',
      );

      const studio = main.getByRole('region', { name: 'Студия бренда', exact: true });
      if (access === 'active') {
        await expect(studio).toContainText(brand.name);
        await expect(studio.getByRole('link', { name: 'Открыть студию' })).toHaveAttribute(
          'href',
          '/studio/brands/1',
        );
        await expect(main.getByText('Размер M · 2 шт.')).toBeVisible();
        await expect(
          main.getByRole('link', { name: /Заказ №31.*Срок резерва истёк/ }),
        ).toHaveAttribute('href', '/orders/31');
        await expect(main.getByRole('link', { name: /На зиму/ })).toHaveAttribute(
          'href',
          '/wishlists/9',
        );
      } else {
        await expect(main.getByText('Корзина пуста.')).toBeVisible();
        await expect(studio).toHaveCount(0);
      }
      await expectNoOverflow(page);
      await openHeaderMenu(page);
      const entry = header.getByRole('link', { name: 'Студия бренда', exact: true });
      await expect(entry).toHaveAttribute('href', '/studio');
      await entry.click();
      await expect(page).toHaveURL(/\/studio$/);

      if (access === 'active') {
        await expect(main.getByRole('link', { name: /КОНТУР.*Открыть студию/ })).toHaveAttribute(
          'href',
          '/studio/brands/1',
        );
      } else {
        await expect(
          main.getByText(/попросите владельца существующего бренда пригласить вас/),
        ).toBeVisible();
        const dashboard = page.locator('.dashboard-main');
        await expect(
          dashboard.getByRole('link', { name: 'Создать бренд', exact: true }),
        ).toHaveAttribute('href', '/studio/brands/new');
        await expect(
          dashboard.getByRole('link', { name: 'Приглашения в команду', exact: true }),
        ).toHaveAttribute('href', '/studio/invitations');
        if (access === 'invited') {
          await expect(main.getByRole('button', { name: 'Принять', exact: true })).toBeEnabled();
          await expect(main.getByRole('button', { name: 'Отклонить', exact: true })).toBeEnabled();
        }
      }
      await expectNoOverflow(page);
    });
  }
}

test('a saved product and the header counter update together through the buyer provider', async ({
  page,
}) => {
  await fixtures(page, { signedIn: true, userID: 1, personal: true, favorite: true });
  await page.goto('/');
  const header = page.getByRole('banner');
  const favorites = page.getByRole('region', { name: 'Избранное', exact: true });
  const tile = page.locator('#latest .product-tile').first();
  await expect(header.getByRole('link', { name: 'Избранное: 1' })).toBeVisible();
  await expect(favorites.getByRole('link', { name: card.name })).toBeVisible();
  await tile.getByRole('button', { name: 'Удалить из избранного' }).click();
  await expect(header.getByRole('link', { name: 'Избранное', exact: true })).toBeVisible();
  await expect(favorites.getByText('У вас пока нет избранных вещей.')).toBeVisible();
  await tile.getByRole('button', { name: 'Добавить в избранное' }).click();
  await expect(header.getByRole('link', { name: 'Избранное: 1' })).toBeVisible();
  await expect(favorites.getByRole('link', { name: card.name })).toBeVisible();
  await page.getByRole('link', { name: 'Перейти в корзину' }).click();
  await expect(page).toHaveURL(/\/cart$/);
  await page.goBack();
  await expect(favorites.getByRole('link', { name: card.name })).toBeVisible();
  await page.getByRole('link', { name: 'Открыть вишлисты' }).click();
  await expect(page).toHaveURL(/\/wishlists$/);
});

test('session and brand access wait for their own responses, including on identity change', async ({
  page,
}) => {
  const identity = { signedIn: true, userID: 1, brands: [member] };
  await fixtures(page, identity);
  let releaseProfile!: () => void;
  const profile = new Promise<void>((resolve) => {
    releaseProfile = resolve;
  });
  await page.route('**/api/profile', async (route) => {
    await profile;
    await route.fallback();
  });
  await page.goto('/');
  await expect(page.getByText('Восстанавливаем сессию…')).toBeVisible();
  await expect(page.getByRole('banner').getByRole('link')).toHaveCount(1);
  await expect(page.locator('.home-studio')).toHaveCount(0);
  releaseProfile();
  await expect(page.locator('.home-studio')).toContainText(brand.name);

  let releaseAccess!: () => void;
  const access = new Promise<void>((resolve) => {
    releaseAccess = resolve;
  });
  await page.route('**/api/me/brands', async (route) => {
    await access;
    await route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } });
  });
  identity.userID = 2;
  await page.evaluate(() => {
    const channel = new BroadcastChannel('srez-session-events');
    channel.postMessage('session-changed');
    channel.close();
  });
  await expect(page.getByRole('heading', { name: 'Участник 2, здравствуйте' })).toBeVisible();
  await expect(page.locator('.home-studio')).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Студия бренда' })).toBeVisible();
  const response = page.waitForResponse(
    (res) => res.url().endsWith('/api/me/brands') && res.status() === 503,
  );
  releaseAccess();
  await response;
  await expect(page.locator('.home-studio')).toHaveCount(0);
  await expect(page.getByText('У вас пока нет бренда')).toHaveCount(0);
});

test('multiple active memberships link to the Studio list', async ({ page }) => {
  await fixtures(page, {
    signedIn: true,
    userID: 1,
    brands: [member, { brand: { ...brand, id: 2, name: 'Линия', slug: 'line' }, role: 'editor' }],
  });
  await page.goto('/');
  await expect(
    page.locator('.home-studio').getByRole('link', { name: 'Открыть студию' }),
  ).toHaveAttribute('href', '/studio');
  await page.locator('.home-studio').getByRole('link', { name: 'Открыть студию' }).click();
  await expect(page.getByRole('link', { name: /КОНТУР.*Открыть студию/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Линия.*Открыть студию/ })).toBeVisible();
});

test('catalog previews keep independent loading, retry and empty states', async ({ page }) => {
  await fixtures(page, { signedIn: false, userID: 1 }, 0);
  let finish!: () => void;
  const awaiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/api/products?**', async (route) => {
    await awaiting;
    await route.fallback();
  });
  let failBrands = true;
  await page.route('**/api/brands', (route) =>
    failBrands
      ? route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } })
      : route.fallback(),
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: guestTitle })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Загружаем товары' })).toBeVisible();
  const retry = page
    .getByRole('region', { name: 'Бренды', exact: true })
    .getByRole('button', { name: 'Попробовать снова' });
  await expect(retry).toBeVisible();
  failBrands = false;
  await retry.click();
  await expect(
    page.getByRole('heading', { name: 'Пока нет опубликованных брендов' }),
  ).toBeVisible();
  finish();
  await expect(page.getByRole('heading', { name: 'Пока нет новых вещей' })).toBeVisible();
});

for (const signedIn of [false, true]) {
  test(`saved fragments and Back preserve focus with reduced motion (signed in ${signedIn})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await fixtures(page, { signedIn, userID: 1 });
    const oldTarget = signedIn ? '#welcome-brands' : '#welcome-discover';
    await page.goto('/');
    await page
      .getByRole('heading', { level: 1, name: signedIn ? /здравствуйте/ : guestTitle })
      .waitFor();
    await page.evaluate(() => {
      location.hash = 'welcome-character';
    });
    await expect(page.locator(oldTarget)).toBeFocused();
    await page.goBack();
    await expect(page.locator('#welcome-intro')).toBeFocused();
    await page.goForward();
    await expect(page.locator(oldTarget)).toBeFocused();
    await page.goto('/#latest');
    await expect(page.getByRole('heading', { name: 'Новые вещи' })).toBeInViewport();
  });
}

test('the guest editorial title fits and remains selectable at a narrow width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fixtures(page, { signedIn: false, userID: 1 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: guestTitle, exact: true });
  await heading.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const lines = await heading.locator('span').evaluateAll((nodes) =>
    nodes.map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().toJSON();
    }),
  );
  expect(lines).toHaveLength(3);
  for (const [i, line] of lines.entries()) {
    expect(line.left).toBeGreaterThanOrEqual(0);
    expect(line.right).toBeLessThanOrEqual(320);
    if (i) expect(line.top).toBeGreaterThan(lines[i - 1].bottom);
  }
  const [first, , last] = lines;
  await page.mouse.move(first.left + 1, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.right + 2, last.y + last.height / 2, { steps: 8 });
  await page.mouse.up();
  expect((await page.evaluate(() => getSelection()?.toString()))?.replace(/\s/g, '')).toBe(
    guestTitle.replace(/\s/g, ''),
  );
  await expectNoOverflow(page);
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
