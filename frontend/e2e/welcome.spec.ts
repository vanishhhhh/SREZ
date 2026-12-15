import { orderFixture, quoteFixture } from './commerce-v2-fixture';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import type { Cart, Order } from '../src/features/buyer/types';
import type { Brand, MyBrand, ProductCard, ProductDetail } from '../src/lib/types';

const guestTitle = 'SREZ — маркетплейс российских стритвир-брендов.';
const day = 24 * 60 * 60 * 1000;
const dateFromNow = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();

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
  created_at: dateFromNow(-day),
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
const member: MyBrand = {
  brand,
  role: 'owner',
  grants: [],
  permissions: ['products.manage', 'studio.edit'],
};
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
  orders?: Order[];
  publicBrands?: Brand[];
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
    if (path === '/api/v2/cart')
      return route.fulfill({
        json: quoteFixture(identity.personal ? cart : { items: [], total_kopecks: 0 }),
      });
    if (path === '/api/v2/checkout-operation') return route.fulfill({ json: { key: '' } });
    if (path === '/api/favorites')
      return route.fulfill({
        json: identity.favorite ? [{ product_id: card.id, product: card }] : [],
      });
    if (path === '/api/favorites/42' && ['POST', 'DELETE'].includes(request.method())) {
      identity.favorite = request.method() === 'POST';
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/v2/orders')
      return route.fulfill({ json: (identity.orders || []).map(orderFixture) });
    if (path.startsWith('/api/v2/orders/')) {
      const match = identity.orders?.find(({ id }) => path === '/api/v2/orders/' + id);
      return match ? route.fulfill({ json: orderFixture(match) }) : route.fulfill({ status: 404 });
    }
    if (path === '/api/wishlists') return route.fulfill({ json: [] });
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
        json:
          identity.publicBrands ??
          Array.from({ length: count }, (_, i) => ({
            ...brand,
            id: i + 1,
            name: i ? 'Бренд с длинным русским названием ' + i : brand.name,
            slug: i ? 'brand-' + i : brand.slug,
            created_at: dateFromNow(-day * (i + 1)),
          })),
      });
    if (path === '/api/brands/kontur') return route.fulfill({ json: brand });
    if (path === '/api/products/42') return route.fulfill({ json: product });
    if (path === '/api/products') {
      const params = new URL(request.url()).searchParams;
      const rows = Array.from({ length: count }, (_, i) => ({ ...card, id: 42 + i }));
      const category = params.get('category');
      const limit = Number(params.get('limit') || '12');
      const filtered = category ? rows.filter((item) => item.category === category) : rows;
      return route.fulfill({
        json: filtered.slice(0, limit),
        headers: {
          'X-Total-Count': String(filtered.length),
          'X-Page': '1',
          'X-Limit': String(limit),
          'X-Total-Pages': String(Math.ceil(filtered.length / limit)),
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

function activeOrder(cancelBefore = dateFromNow(10 * 60 * 1000)): Order {
  return {
    ...order,
    id: 32,
    status: 'unpaid',
    created_at: dateFromNow(-day),
    cancel_before: cancelBefore,
    expired_at: null,
  };
}

for (const width of [390, 1440, 1920]) {
  test(`guest landscape, discovery and header links at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const personalReads: string[] = [];
    page.on('request', (request) => {
      if (/^\/api\/(cart|favorites|orders|wishlists|me)\b/.test(new URL(request.url()).pathname))
        personalReads.push(request.url());
    });
    await fixtures(page, { signedIn: false, userID: 1 }, 8);
    const arrivals = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === '/api/products' && url.search === '?sort=newest&limit=4';
    });
    await page.goto('/');
    await arrivals;

    const main = page.getByRole('main');
    const photo = main.locator('#welcome-intro img');
    await expect(photo).toBeVisible();
    await expect(photo).toHaveCSS('object-fit', 'cover');
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1536);
    const hero = main.locator('#welcome-intro');
    await expect(hero.getByRole('link')).toHaveCount(0);
    const heading = hero.getByRole('heading', { level: 1, name: guestTitle });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveCSS('font-family', /Manrope/);
    await expect(hero.locator('#welcome-discover')).toHaveCSS(
      'background-image',
      /linear-gradient/,
    );
    await page.evaluate(() => document.fonts.ready);
    const imageBox = (await photo.boundingBox())!;
    const titleBox = (await heading.boundingBox())!;
    expect(titleBox.y).toBeGreaterThan(imageBox.y + imageBox.height / 2);
    const fade = await hero.evaluate((el) => getComputedStyle(el, '::after').height);
    expect(titleBox.y + titleBox.height).toBeLessThan(
      imageBox.y + imageBox.height - parseFloat(fade),
    );
    if (width === 390) expect(titleBox.height).toBeGreaterThan(35);
    await expect(main.getByRole('link', { name: 'Открыть каталог', exact: true })).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Весь каталог' })).toHaveAttribute(
      'href',
      '/catalog',
    );
    await expect(main.locator('#latest .product-tile')).toHaveCount(4);
    const grid = main.locator('#latest .product-grid');
    expect(
      (await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns)).split(' '),
    ).toHaveLength(width === 390 ? 2 : 4);
    const arrivalCard = main.locator('#latest .product-tile').first();
    await expect(arrivalCard.getByRole('button', { name: 'Добавить в избранное' })).toBeVisible();
    await expect(arrivalCard.getByRole('button', { name: /Добавить .* в вишлист/ })).toBeVisible();
    const category = main
      .getByRole('navigation', { name: 'Категории каталога' })
      .getByRole('link', { name: 'Аксессуары', exact: true });
    await expect(category).toHaveAttribute('href', '/catalog?category=accessories');
    await expect(main.getByRole('region', { name: 'Новые бренды' })).toBeVisible();
    await expect(main.locator('.home-brands .brand-tile')).toHaveCount(5);
    await expect(main.locator('.home-brands .brand-tile__cover').first()).toHaveCSS(
      'aspect-ratio',
      '4 / 3',
    );
    await expect(main.locator('.welcome > *')).toHaveCount(3);
    expect(
      await main
        .locator('.welcome > *')
        .evaluateAll((nodes) => nodes.map((node) => node.id || node.getAttribute('aria-label'))),
    ).toEqual(['welcome-intro', 'welcome-things', 'welcome-brands']);
    await expect(main.getByRole('link', { name: 'Войти', exact: true })).toHaveCount(0);
    await expectNoOverflow(page);
    expect(personalReads).toEqual([]);

    const header = page.getByRole('banner');
    await expect(header.getByRole('link', { name: 'Войти', exact: true })).toHaveAttribute(
      'href',
      '/login',
    );
    const register = header.getByRole('link', { name: 'Создать аккаунт', exact: true });
    await expect(register).toHaveAttribute('href', '/register');
    await expect(header.locator('.header-counter')).toHaveCount(0);
    await openHeaderMenu(page);
    await expect(header.getByRole('link', { name: 'Каталог' })).toHaveAttribute('href', '/catalog');
    await expect(header.getByRole('link', { name: 'Бренды' })).toHaveAttribute('href', '/brands');
    if (width === 390) {
      await page.keyboard.press('Escape');
      await expect(header.getByRole('button', { name: 'Открыть меню' })).toBeFocused();
    }
    const brandLink = main
      .locator('.home-brands .brand-tiles')
      .getByRole('link', { name: /КОНТУР/ });
    await expect(brandLink).toHaveAttribute('href', '/brands/kontur');

    // Keep the responsive homepage checks at every width; replay each journey once.
    if (width === 1440) {
      await category.click();
      await expect(page).toHaveURL(/\/catalog\?category=accessories$/);
      await page.goBack();
      await brandLink.click();
      await expect(page).toHaveURL(/\/brands\/kontur$/);
      await expect(header.getByRole('link', { name: 'КОНТУР — главная' })).toBeVisible();
    }
    if (width === 390) {
      await register.click();
      await expect(main.getByRole('heading', { name: 'Регистрация' })).toBeVisible();
      await expect(header).toHaveCount(0);
      await main.getByRole('link', { name: 'Войти' }).click();
      await main.getByLabel('Email или имя пользователя', { exact: true }).fill('welcome_user_1');
      await main.getByLabel('Пароль', { exact: true }).fill('SREZ test password 123');
      await main.getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(
        main.getByRole('heading', { level: 1, name: /Участник 1, здравствуйте/ }),
      ).toBeVisible();
    }
  });

  for (const hasAccess of [false, true]) {
    test(`signed-in sections with brand access ${hasAccess} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await fixtures(
        page,
        {
          signedIn: true,
          userID: 1,
          personal: true,
          favorite: true,
          orders: hasAccess
            ? [
                order,
                activeOrder(),
                { ...activeOrder(dateFromNow(-60_000)), id: 33 },
                { ...activeOrder(), id: 34, status: 'cancelled', cancelled_at: timestamp },
              ]
            : [],
          brands: hasAccess ? [member] : [],
          invitations: hasAccess
            ? []
            : [
                {
                  ...member,
                  role: 'editor',
                  grants: ['editor'],
                  permissions: ['products.manage', 'studio.edit'],
                },
              ],
        },
        7,
      );
      await page.goto('/');

      const main = page.getByRole('main');
      await expect(
        main.getByRole('heading', { level: 1, name: 'Участник 1, здравствуйте' }),
      ).toBeVisible();
      const studio = main.getByRole('region', { name: 'Студия бренда', exact: true });
      await expect(studio).toContainText(
        'В Студии бренда можно оформить витрину и управлять товарами.',
      );
      await expect(studio).toHaveCSS('background-image', /guest-brands/);
      const orders = main.getByRole('region', { name: 'Активные заказы' });
      if (hasAccess) {
        await expect(orders.getByRole('link')).toHaveCount(1);
        await expect(
          orders.getByRole('link', { name: /Заказ №32.*Неоплаченный резерв/ }),
        ).toHaveAttribute('href', '/orders/32');
        await expect(studio.getByRole('link', { name: 'Открыть студию' })).toHaveAttribute(
          'href',
          '/studio/brands/1',
        );
      } else {
        await expect(studio.getByText(/отправить приглашение по имени пользователя/)).toBeVisible();
        await expect(studio.getByRole('link', { name: 'Открыть студию' })).toHaveAttribute(
          'href',
          '/studio',
        );
        await expect(orders).toHaveCount(0);
      }
      await expect(
        main.getByRole('heading', { name: /^(Покупка|Сохранённое|Корзина|Избранное|Вишлисты)$/ }),
      ).toHaveCount(0);
      await expect(main.locator('#latest .product-tile')).toHaveCount(4);
      await expect(main.locator('.home-greeting')).toHaveCSS('background-image', /fashion-cover/);
      await expect(main.locator('.home-studio')).toHaveCSS('background-image', /guest-brands/);
      await expect(main.locator('.home-arrivals')).toHaveCSS('border-top-width', '0px');
      const greeting = (await main.getByRole('heading', { level: 1 }).boundingBox())!;
      const arrivals = (await main
        .getByRole('heading', { name: 'Новые поступления' })
        .boundingBox())!;
      expect(greeting.x).toBeCloseTo(arrivals.x, 0);
      if (width === 1920) expect(greeting.x).toBeLessThan(240);
      await expect(main.locator('.welcome > *')).toHaveCount(4);
      expect(
        await main
          .locator('.welcome > *')
          .evaluateAll((nodes) =>
            nodes.map((node) => node.id || node.getAttribute('aria-labelledby')),
          ),
      ).toEqual(['welcome-intro', 'welcome-things', 'welcome-brands', 'home-studio-title']);
      const header = page.getByRole('banner');
      await expect(header.getByRole('link', { name: 'Мой профиль' })).toHaveAttribute(
        'href',
        '/account',
      );
      await expect(header.getByRole('link', { name: 'Избранное: 1' })).toHaveAttribute(
        'href',
        '/favorites',
      );
      await expect(header.getByRole('link', { name: 'Корзина: 2' })).toHaveAttribute(
        'href',
        '/cart',
      );
      await expectNoOverflow(page);
      await openHeaderMenu(page);
      const entry = header.getByRole('link', { name: 'Студия бренда', exact: true });
      await expect(entry).toHaveAttribute('href', '/studio');
      if (width !== 390) return;

      await entry.click();
      await expect(page).toHaveURL(/\/studio$/);
      if (hasAccess) {
        await expect(main.getByRole('link', { name: /КОНТУР.*Открыть обзор/ })).toHaveAttribute(
          'href',
          '/studio/brands/1',
        );
      } else {
        await expect(
          main.locator('.dashboard-main').getByRole('link', { name: 'Создать бренд', exact: true }),
        ).toBeVisible();
        await expect(main.getByRole('button', { name: 'Принять', exact: true })).toBeEnabled();
        await expect(main.getByRole('button', { name: 'Отклонить', exact: true })).toBeEnabled();
      }

      // Check the destination layout at desktop widths without recreating the same session.
      await expectNoOverflow(page);
      for (const desktopWidth of [1440, 1920]) {
        await page.setViewportSize({ width: desktopWidth, height: 900 });
        await expectNoOverflow(page);
      }
    });
  }
}

test('public brands are ranked by verified recent creation, capped and omitted when unavailable', async ({
  page,
}) => {
  const from = (id: number, age: number) => ({
    ...brand,
    id,
    slug: 'brand-' + id,
    name: 'Бренд ' + id,
    created_at: dateFromNow(-age * day),
  });
  const identity: SessionFixture = {
    signedIn: false,
    userID: 1,
    publicBrands: [
      from(12, 17),
      from(1, 20),
      from(31, 2),
      from(22, 10),
      from(87, 6),
      from(3, 45),
      from(60, 91),
      from(76, -1),
      { ...from(98, 1), created_at: 'invalid' },
      { ...from(90, 1), status: 'draft' },
    ],
  };
  await fixtures(page, identity, 3);
  await page.goto('/');
  const grid = page.locator('#latest .product-tile');
  await expect(grid).toHaveCount(3);
  const links = page.locator('.home-brands .brand-tile');
  await expect(links.locator('.brand-tile__name')).toHaveText([
    'Бренд 31',
    'Бренд 87',
    'Бренд 22',
    'Бренд 12',
    'Бренд 1',
  ]);
  await expect(links.first()).toHaveAttribute('href', '/brands/brand-31');
  const cardWidth = (await links.first().boundingBox())!.width;
  identity.publicBrands = [{ ...from(31, 2), banner_url: '' }];
  await page.reload();
  await expect(links).toHaveCount(1);
  await expect(links.locator('.brand-tile__cover--logo')).toBeVisible();
  expect((await links.first().boundingBox())!.width).toBeCloseTo(cardWidth, 0);
  identity.publicBrands = [{ ...from(60, 3), created_at: '' }, from(60, 120)];
  await page.reload();
  await expect(grid).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Новые бренды' })).toHaveCount(0);
  await page.route('**/api/brands', (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(grid).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Новые бренды' })).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`order moves from the homepage to paid history after authenticated payment return at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const reservation = activeOrder();
    const identity: SessionFixture = { signedIn: true, userID: 1, orders: [reservation] };
    await fixtures(page, identity);
    let verified = false;
    const unauthenticatedReads: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (!identity.signedIn && /^\/api\/(?:v2\/)?orders(?:\/|$)/.test(path))
        unauthenticatedReads.push(path);
    });
    await page.route('**/api/orders/32/payment', (route) => {
      expect(route.request().method()).toBe('GET');
      expect(route.request().headers().authorization).toBe('Bearer test-only-access');
      if (verified) identity.orders = [{ ...reservation, status: 'paid' }];
      return route.fulfill({
        json: {
          enabled: true,
          test: true,
          status: verified ? 'succeeded' : 'pending',
          can_pay: false,
          refund_pending: false,
          refund_failed: false,
          refunded_kopecks: 0,
        },
      });
    });

    const main = page.getByRole('main');
    const active = main.getByRole('region', { name: 'Активные заказы' });
    await page.goto('/');
    await active.getByRole('link', { name: /Заказ №32/ }).click();
    await expect(page).toHaveURL(/\/orders\/32$/);
    await expect(main.locator('.order-status')).toHaveText('Неоплаченный резерв');
    await expect(main.getByText('Ждём подтверждение от ЮKassa.')).toBeVisible();

    identity.signedIn = false;
    const returnPath = '/orders/32/payment?status=succeeded';
    await page.goto(returnPath);
    await expect(page).toHaveURL(/\/login$/);
    expect(unauthenticatedReads).toEqual([]);
    const identifier = main.getByLabel('Email или имя пользователя', { exact: true });
    await expect(identifier).toBeEnabled();
    await identifier.pressSequentially('welcome_user_1');
    await main.getByLabel('Пароль', { exact: true }).fill('SREZ test password 123');
    await expect(identifier).toHaveValue('welcome_user_1');
    await main.getByRole('button', { name: 'Войти', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname + url.search === returnPath);
    const payment = main.getByRole('region', { name: 'Результат оплаты' });
    await expect(payment.getByText('Ждём подтверждение от ЮKassa.')).toBeVisible();
    await expect(payment.getByText('Тестовый платёж подтверждён.')).toHaveCount(0);
    verified = true;
    await payment.getByRole('button', { name: 'Проверить оплату' }).click();
    await expect(payment.getByText('Тестовый платёж подтверждён.')).toBeVisible();
    await expect(main.locator('.order-status')).toHaveText('Оплачен в тестовом режиме');

    const header = page.getByRole('banner');
    const ordersOnHome = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v2/orders' && response.ok(),
    );
    await header.getByRole('link', { name: 'SREZ — главная' }).click();
    await ordersOnHome;
    await expect(main.getByRole('heading', { name: 'Участник 1, здравствуйте' })).toBeVisible();
    await expect(main.getByText('Загружаем заказы…')).toHaveCount(0);
    await expect(active).toHaveCount(0);

    await openHeaderMenu(page);
    await header.getByRole('link', { name: 'Мои заказы' }).click();
    await expect(main.getByRole('link', { name: 'Заказ №32', exact: true })).toHaveAttribute(
      'href',
      '/orders/32',
    );
    await expect(main.locator('.order-status')).toHaveText('Оплачен в тестовом режиме');
    await expectNoOverflow(page);
  });
}

test('order retry, countdown expiry and shopping refresh reuse the existing behavior', async ({
  page,
}) => {
  const start = new Date();
  const identity: SessionFixture = {
    signedIn: true,
    userID: 1,
    orders: [activeOrder(new Date(start.getTime() + 10_000).toISOString())],
  };
  await page.clock.install({ time: start });
  await fixtures(page, identity);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route('**/api/v2/orders', async (route) => {
    await waiting;
    return fail ? route.fulfill({ status: 503 }) : route.fallback();
  });
  await page.goto('/');
  await expect(page.getByText('Загружаем заказы…')).toBeVisible();
  release();
  const retry = page.getByRole('button', { name: 'Попробовать снова' });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  const orders = page.getByRole('region', { name: 'Активные заказы' });
  await expect(orders.getByRole('link')).toHaveCount(1);
  await page.clock.fastForward(12_000);
  await expect(orders).toHaveCount(0);
  identity.orders = [{ ...activeOrder(), id: 44 }];
  await page.evaluate(() => window.dispatchEvent(new Event('srez-shopping-updated')));
  await expect(orders.getByRole('link', { name: /Заказ №44/ })).toBeVisible();
});

test('favorite actions update the shared counter and protected links still work', async ({
  page,
}) => {
  await fixtures(page, { signedIn: true, userID: 1, personal: true, favorite: true });
  await page.goto('/');
  const header = page.getByRole('banner');
  const tile = page.locator('#latest .product-tile').first();
  await expect(header.getByRole('link', { name: 'Избранное: 1' })).toBeVisible();
  await tile.getByRole('button', { name: 'Удалить из избранного' }).click();
  await expect(header.getByRole('link', { name: 'Избранное', exact: true })).toBeVisible();
  await tile.getByRole('button', { name: 'Добавить в избранное' }).click();
  await expect(header.getByRole('link', { name: 'Избранное: 1' })).toBeVisible();
  await header.getByRole('link', { name: 'Корзина: 2' }).click();
  await expect(page).toHaveURL(/\/cart$/);
  await page.goBack();
  await header.getByRole('link', { name: 'Вишлисты' }).click();
  await expect(page).toHaveURL(/\/wishlists$/);
});

async function synchronizeSession(page: Page) {
  await page.evaluate(() => {
    const channel = new BroadcastChannel('srez-session-events');
    channel.postMessage('session-changed');
    channel.close();
  });
}

test('session retry, account changes and expiry cannot leak orders or Studio links', async ({
  page,
}) => {
  const identity: SessionFixture = {
    signedIn: true,
    userID: 1,
    brands: [member],
    orders: [activeOrder()],
  };
  await fixtures(page, identity);
  let failSession = true;
  await page.route('**/api/auth/csrf', (route) =>
    failSession ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  await page.goto('/');
  await expect(page.getByText(/Не удалось проверить сессию/)).toBeVisible();
  await expect(page.getByRole('banner').getByRole('link')).toHaveCount(1);
  await expect(page.locator('.home-studio')).toHaveCount(0);
  failSession = false;
  await page.getByRole('button', { name: 'Повторить проверку' }).click();
  const studio = page.getByRole('region', { name: 'Студия бренда' });
  const launch = studio.getByRole('link', { name: 'Открыть студию' });
  await expect(launch).toHaveAttribute('href', '/studio/brands/1');
  await expect(page.getByRole('link', { name: /Заказ №32/ })).toBeVisible();

  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/me/brands', async (route) => {
    await waiting;
    await route.fulfill({ status: 503 });
  });
  identity.userID = 2;
  identity.orders = [];
  await synchronizeSession(page);
  await expect(page.getByRole('heading', { name: 'Участник 2, здравствуйте' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Заказ №32/ })).toHaveCount(0);
  await expect(studio.getByText('Проверяем доступ к Студии…')).toBeVisible();
  await expect(launch).toHaveAttribute('href', '/studio');
  release();
  await expect(studio.getByText(/Не удалось проверить доступ/)).toBeVisible();
  await expect(studio.getByText(/отправить приглашение/)).toHaveCount(0);
  identity.signedIn = false;
  await synchronizeSession(page);
  await expect(page.getByRole('heading', { name: guestTitle })).toBeVisible();
  await expect(studio).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Мой профиль' })).toHaveCount(0);
});

test('multiple active memberships link to the Studio list', async ({ page }) => {
  await fixtures(page, {
    signedIn: true,
    userID: 1,
    brands: [
      member,
      {
        brand: { ...brand, id: 2, name: 'Линия', slug: 'line' },
        role: 'editor',
        grants: ['editor'],
        permissions: ['products.manage', 'studio.edit'],
      },
    ],
  });
  await page.goto('/');
  const launch = page.locator('.home-studio').getByRole('link', { name: 'Открыть студию' });
  await expect(launch).toHaveAttribute('href', '/studio');
  await launch.click();
  await expect(page.getByRole('link', { name: /КОНТУР.*Открыть обзор/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /КОНТУР.*Открыть обзор/ })).toHaveAttribute(
    'href',
    '/studio/brands/1',
  );
  await expect(page.getByRole('link', { name: /Линия.*Открыть обзор/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Линия.*Открыть обзор/ })).toHaveAttribute(
    'href',
    '/studio/brands/2',
  );
});

test('arrivals distinguish loading, load failure and empty results', async ({ page }) => {
  await fixtures(page, { signedIn: false, userID: 1 }, 0);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route('**/api/products?**', async (route) => {
    await waiting;
    return fail ? route.fulfill({ status: 503 }) : route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Загружаем товары' })).toBeVisible();
  release();
  const retry = page.getByRole('button', { name: 'Попробовать снова' });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await expect(page.getByText('Пока нет новых поступлений.')).toBeVisible();
  await expect(page.locator('#latest .product-tile')).toHaveCount(0);
});

for (const signedIn of [false, true]) {
  test(`fragments and Back/Forward preserve focus with reduced motion (signed in ${signedIn})`, async ({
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
    await expect(page.getByRole('heading', { name: 'Новые поступления' })).toBeInViewport();
    await expect(page.locator('#latest')).toHaveCSS('animation-name', 'none');
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollSnapType),
    ).toBe('none');
  });
}

test('reveals run once and leave contents visible and scroll position native', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 750 });
  await fixtures(page, { signedIn: false, userID: 1 }, 6);
  await page.goto('/');
  const section = page.locator('#welcome-brands');
  const heading = section.getByRole('heading', { name: 'Новые бренды' });
  await expect(heading).toBeVisible();
  await expect(section).not.toHaveClass(/home-revealed/);
  const top = (await section.boundingBox())!.y;
  await page.mouse.move(700, 600);
  await page.mouse.wheel(0, top + 20);
  await expect(section).toHaveClass(/home-revealed/);
  await expect(heading).toBeInViewport();
  await expect(heading).toHaveCSS('opacity', '1');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.mouse.wheel(0, -top - 750);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(section).toHaveClass(/home-revealed/);
});

test.describe('touch landscape browsing', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('a swipe scrolls the page and a tap opens the catalog', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Native gesture injection uses Chromium CDP.');
    await fixtures(page, { signedIn: false, userID: 1 }, 6);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: guestTitle })).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 185, y: 700 }],
    });
    for (const y of [650, 600, 550, 500, 450, 400, 350]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 185, y }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(150);
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('main').getByRole('link', { name: 'Весь каталог' }).tap();
    await expect(page).toHaveURL(/\/catalog$/);
  });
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
    page
      .getByRole('main')
      .getByRole('link', { name: 'Создать аккаунт', exact: true })
      .locator('svg'),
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
