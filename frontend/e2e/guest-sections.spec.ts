import { devices, expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

const buyerSections = [
  {
    path: '/wishlists',
    title: 'Вишлисты',
    artwork: /guest-cover/,
    message: 'Собирайте вещи в отдельные списки и делитесь подборками.',
    memberTitle: 'Мои вишлисты',
    memberContent: 'Подборка участника',
  },
  {
    path: '/orders',
    title: 'Мои заказы',
    artwork: /repeating-linear-gradient/,
    message: 'Смотрите историю заказов, статусы и сроки резервов.',
    memberTitle: 'Мои заказы',
    memberContent: 'Заказ №23',
  },
  {
    path: '/favorites',
    title: 'Избранное',
    artwork: /fashion-cover/,
    message: 'Сохраняйте понравившиеся вещи, чтобы быстро к ним вернуться.',
    memberTitle: 'Избранное',
    memberContent: 'Вещь в избранном',
  },
  {
    path: '/cart',
    title: 'Корзина',
    artwork: /guest-catalog/,
    message: 'Проверяйте выбранные размеры и количество вещей перед оформлением заказа.',
    memberTitle: 'Корзина',
    memberContent: 'Вещь в корзине',
  },
];
const studioSection = {
  path: '/studio',
  title: 'Студия бренда',
  message:
    'Оформляйте витрину и управляйте товарами. Можно создать свой бренд или получить приглашение от владельца.',
};
const credentials = { access_token: 'test-only-access', csrf_token: 'test-only-csrf' };
const listTitle = 'Подборка участника';
const timestamp = '2026-11-25T10:00:00Z';
const member = { id: 1, username: 'member', display_name: 'Участник SREZ', avatar_url: '' };

async function mockAPI(context: BrowserContext, signedIn = false) {
  const requests: string[] = [];
  await context.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname.slice(4);
    requests.push(path);
    switch (path) {
      case '/auth/csrf':
        return signedIn
          ? route.fulfill({ json: { csrf_token: credentials.csrf_token } })
          : route.fulfill({ status: 401, json: { error: 'invalid credentials' } });
      case '/auth/login':
        signedIn = true;
        return route.fulfill({ json: credentials });
      case '/auth/register':
        return route.fulfill({
          status: 201,
          json: {
            ...member,
            email_verification_required: true,
            email_delivery_status: 'sent',
            resend_after_seconds: 60,
          },
        });
      case '/auth/refresh':
        return route.fulfill({ json: credentials });
      case '/auth/logout':
        signedIn = false;
        return route.fulfill({ status: 204 });
      case '/profile':
        return route.fulfill({
          json: {
            ...member,
            email: 'member@example.com',
            email_verified_at: timestamp,
            email_verification_required: false,
          },
        });
      case '/v2/checkout-operation':
        return route.fulfill({ json: { key: '' } });
      case '/v2/cart':
        return route.fulfill({
          json: {
            gross_kopecks: '2000',
            discount_kopecks: '0',
            net_kopecks: '2000',
            brands: { 1: { gross_kopecks: '2000', discount_kopecks: '0', net_kopecks: '2000' } },
            promocodes: [],
            quote_token: 'fixture',
            block: '',
            currency: 'RUB',
            items: [
              {
                id: 1,
                product_variant_id: 1,
                quantity: 2,
                availability: 'available',
                gross_kopecks: '2000',
                discount_kopecks: '0',
                net_kopecks: '2000',
                product: {
                  product_id: 1,
                  brand_id: 1,
                  name: 'Вещь в корзине',
                  preview_image_url: '',
                  color: 'Зелёный',
                  size: 'M',
                  unit_price_kopecks: '1000',
                },
              },
            ],
          },
        });
      case '/favorites':
        return route.fulfill({
          json: [
            {
              product_id: 2,
              product: {
                id: 2,
                brand_id: 1,
                name: 'Вещь в избранном',
                description: '',
                materials: [],
                category: 'tshirt',
                price_kopecks: 1000,
                brand_name: 'Бренд',
                brand_slug: 'brand',
                preview_image_url: '',
                is_available: true,
                available_colors: [],
                available_sizes: [],
                colors: [],
              },
            },
          ],
        });
      case '/v2/orders':
        return route.fulfill({
          json: [
            {
              id: 23,
              status: 'expired',
              gross_kopecks: '1000',
              discount_kopecks: '0',
              net_kopecks: '1000',
              currency: 'RUB',
              brands: { 1: { gross_kopecks: '1000', discount_kopecks: '0', net_kopecks: '1000' } },
              created_at: timestamp,
              cancel_before: '2026-11-25T10:15:00Z',
              expired_at: '2026-11-25T10:15:00Z',
              cancelled_at: null,
              items: [
                {
                  product_variant_id: 1,
                  product_id: 1,
                  brand_id: 1,
                  product_name: 'Вещь в заказе',
                  size: 'M',
                  color: 'Зелёный',
                  quantity: 1,
                  unit_price_kopecks: '1000',
                  gross_kopecks: '1000',
                  discount_kopecks: '0',
                  net_kopecks: '1000',
                },
              ],
            },
          ],
        });
      case '/products':
        return route.fulfill({
          json: [],
          headers: { 'X-Total-Count': '0', 'X-Page': '1', 'X-Limit': '6', 'X-Total-Pages': '0' },
        });
      case '/brands':
      case '/me/brands':
      case '/me/brand-invitations':
        return route.fulfill({ json: [] });
      case '/wishlists':
        return route.fulfill({
          json: [
            {
              id: 1,
              title: listTitle,
              description: '',
              visibility: 'private',
              item_count: 0,
              created_at: timestamp,
              updated_at: timestamp,
            },
          ],
        });
      default:
        return route.fulfill({ status: 404, json: { error: 'Ресурс недоступен' } });
    }
  });
  return requests;
}

async function login(page: Page) {
  // The verification prompt has the same identifier label during the route transition.
  const form = page.getByRole('form', { name: 'Вход', exact: true });
  await expect(form).toBeVisible();
  await form.getByLabel('Email или имя пользователя', { exact: true }).fill('member');
  await form.getByLabel('Пароль', { exact: true }).fill('test password 123');
  await form.getByRole('button', { name: 'Войти', exact: true }).click();
}

function privateRequests(requests: string[]) {
  return requests.filter((path) =>
    /^\/(?:v2\/)?(?:wishlists|orders|favorites|cart|checkout-operation|me|profile)(?:\/|$)/.test(
      path,
    ),
  );
}

test.describe('iPhone menu', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
  test.use({
    viewport,
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    reducedMotion: 'reduce',
  });

  for (const signedIn of [false, true]) {
    const session = signedIn ? 'signed-in' : 'guest';

    test(`${session} can open Catalog and Wishlists with one tap after a focus transfer`, async ({
      page,
      context,
    }) => {
      await mockAPI(context, signedIn);
      await page.goto('/');
      const header = page.getByRole('banner');
      const navigation = header.getByRole('navigation', { name: 'Основная навигация' });
      const openMenu = header.getByRole('button', { name: 'Открыть меню' });
      await expect(
        header.getByRole('link', { name: signedIn ? 'Мой профиль' : 'Войти', exact: true }),
      ).toBeVisible();

      for (const [path, label] of [
        ['/catalog', 'Каталог'],
        ['/wishlists', 'Вишлисты'],
      ]) {
        await openMenu.tap();
        const link = navigation.getByRole('link', { name: label, exact: true });
        await expect(link).toHaveAttribute('href', path);
        // Exercise a focus transfer before click even on WebKit ports that focus tapped links.
        await link.evaluate((anchor) => {
          anchor.addEventListener(
            'mousedown',
            () => document.getElementById('main')?.focus({ preventScroll: true }),
            { once: true },
          );
        });
        await link.tap();
        await expect(page).toHaveURL((url) => url.pathname === path);
        await expect(openMenu).toHaveAttribute('aria-expanded', 'false');
        await expect(navigation).toBeHidden();
      }
      await expect(
        page.getByRole('heading', { level: 1, name: signedIn ? 'Мои вишлисты' : 'Вишлисты' }),
      ).toBeVisible();
    });

    test(`${session} can scroll the open menu and use Escape to return focus`, async ({
      page,
      context,
    }) => {
      await mockAPI(context, signedIn);
      await page.setViewportSize({ width: 640, height: 230 });
      await page.goto('/');
      const header = page.getByRole('banner');
      const navigation = header.getByRole('navigation', { name: 'Основная навигация' });
      const openMenu = header.getByRole('button', { name: 'Открыть меню' });
      await openMenu.press('Enter');
      await expect(navigation.getByRole('link', { name: 'Каталог', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(openMenu).toBeFocused();
      await expect(navigation).toBeHidden();

      await openMenu.press('Enter');
      await expect(navigation.getByRole('link', { name: 'Каталог', exact: true })).toBeFocused();
      await page.getByRole('main').focus();
      await expect(navigation).toBeHidden();

      await openMenu.tap();
      const studio = navigation.getByRole('link', { name: 'Студия бренда', exact: true });
      await expect(studio).not.toBeInViewport();
      const pageScroll = await page.evaluate(() => window.scrollY);
      await expect(navigation).toHaveCSS('overflow-y', 'auto');
      await studio.scrollIntoViewIfNeeded();
      await expect
        .poll(() => navigation.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(0);
      await expect(studio).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
      await studio.tap();
      await expect(page).toHaveURL(/\/studio$/);
      if (signedIn) {
        const workspace = page.locator('.workspace-header');
        await expect(workspace.getByRole('link', { name: 'SREZ Brand Workspace' })).toHaveAttribute(
          'href',
          '/studio',
        );
        await expect(openMenu).toHaveCount(0);
        await expect(navigation).toHaveCount(0);
        await workspace.getByRole('link', { name: 'Назад к маркетплейсу' }).tap();
        await expect(page).toHaveURL(/\/catalog$/);
      }
      await expect(openMenu).toHaveAttribute('aria-expanded', 'false');
      await expect(navigation).toBeHidden();
    });
  }
});

const guestNavWidths = [390, 850, 851, 1440, 1920];
for (const width of guestNavWidths) {
  const compact = width <= 850;
  const followLinks = width === 390 || width === 1440;
  test(`all five guest destinations are visible in the navigation at ${width}px`, async ({
    page,
    context,
  }) => {
    const requests = await mockAPI(context);
    await page.setViewportSize({ width, height: width === 390 ? 360 : 844 });
    await page.goto('/');
    const header = page.getByRole('banner');
    const navigation = header.getByRole('navigation', { name: 'Основная навигация' });
    const menu = header.getByRole('button', { name: 'Открыть меню', exact: true });
    const destinations = [...buyerSections, studioSection];
    const destinationLink = (title: string) =>
      navigation.getByRole('link', { name: title, exact: true });

    if (compact) await menu.click();
    else await expect(menu).toBeHidden();
    await expect(navigation).toBeVisible();
    for (const { path, title } of destinations) {
      const link = destinationLink(title);
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', path);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(header.locator('.header-counter')).toHaveCount(0);

    // Check layout around the breakpoint without replaying the same routes at every width.
    if (followLinks) {
      for (const [index, { path, title, message }] of destinations.entries()) {
        if (compact && index > 0) await menu.click();
        await destinationLink(title).click();
        await expect(page).toHaveURL((url) => url.pathname === path);
        await expect(
          page.getByRole('main').getByRole('heading', { level: 1, name: title }),
        ).toBeVisible();
        await expect(page.getByRole('main')).toContainText(message);
        await expect(header.locator('.header-counter')).toHaveCount(0);
        await page.goBack();
        await expect(page).toHaveURL((url) => url.pathname === '/');
      }
    }
    expect(privateRequests(requests)).toEqual([]);
  });
}

test('desktop navigation keeps its alignment across public routes and sign-in', async ({
  page,
  context,
}) => {
  await mockAPI(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const header = page.getByRole('banner');
  const nav = header.getByRole('navigation', { name: 'Основная навигация' });
  const catalog = nav.getByRole('link', { name: 'Каталог', exact: true });
  await expect(catalog).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const x = (await catalog.boundingBox())!.x;
  const logo = (await header.getByRole('link', { name: 'SREZ — главная' }).boundingBox())!;
  expect(x - logo.x - logo.width).toBeLessThan(65);
  for (const { title, path } of [
    { title: 'Каталог', path: '/catalog' },
    { title: 'Бренды', path: '/brands' },
    ...buyerSections,
    studioSection,
  ]) {
    const link = nav.getByRole('link', { name: title, exact: true });
    await link.click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(link).toHaveAttribute('aria-current', 'page');
    expect((await catalog.boundingBox())!.x).toBeCloseTo(x, 0);
    await expect(header.getByRole('link', { name: 'Создать аккаунт' })).toHaveClass(
      /button--outline/,
    );
  }
  await header.getByRole('link', { name: 'Войти', exact: true }).click();
  await login(page);
  await expect(page).toHaveURL(/\/studio$/);
  const workspace = page.locator('.workspace-header');
  await workspace.getByLabel('Меню аккаунта').press('Enter');
  const home = workspace.getByRole('link', { name: 'Главная SREZ', exact: true });
  await expect(home).toHaveAttribute('href', '/');
  await home.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(header.getByRole('link', { name: 'SREZ — главная' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /здравствуйте/ })).toBeVisible();
  expect((await catalog.boundingBox())!.x).toBeCloseTo(x, 0);
  await expect(header.getByRole('link', { name: 'Избранное: 1' })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Корзина: 2' })).toBeVisible();
});

for (const section of buyerSections) {
  test(`direct guest access, reload and auth return on ${section.path}`, async ({
    page,
    context,
  }) => {
    const requests = await mockAPI(context);
    const destination = section.path + '?source=navigation#section';
    const main = page.getByRole('main');
    const prompt = main.getByText(section.message);
    await page.goto(destination);
    await expect(
      main.getByRole('heading', { level: 1, name: section.title, exact: true }),
    ).toBeVisible();
    await expect(prompt).toBeVisible();
    await expect(main.locator('.guest-section')).toHaveCSS('background-image', section.artwork);
    await page.reload();
    await expect(prompt).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === destination);
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(main.getByRole('listitem')).toHaveCount(0);
    await expect(main.getByText(section.memberContent, { exact: true })).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Войти', exact: true })).toHaveAttribute(
      'href',
      '/login',
    );
    for (const width of [320, 390, 768, 851, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
    expect(privateRequests(requests)).toEqual([]);

    await main.getByRole('link', { name: 'Создать аккаунт', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Регистрация', exact: true })).toBeVisible();
    await page.goBack();
    await main.getByRole('link', { name: 'Войти', exact: true }).click();
    await login(page);
    await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === destination);
    await expect(
      main.getByRole('heading', { name: section.memberTitle, exact: true }),
    ).toBeVisible();
    await expect(main.getByText(section.memberContent, { exact: true })).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await expect(main.locator('.guest-section')).toHaveCount(0);
    if (section.path === '/wishlists') {
      await expect(main.locator('.container.page')).toHaveCSS('background-image', 'none');
    }
  });
}

test('guest Studio keeps its public content and auth return', async ({ page, context }) => {
  const requests = await mockAPI(context);
  const destination = '/studio?source=direct#section';
  const main = page.getByRole('main');
  await page.goto(destination);
  await expect(main.getByRole('heading', { name: studioSection.title, exact: true })).toBeVisible();
  await expect(main.getByText(studioSection.message)).toBeVisible();
  await expect(main.locator('.guest-section')).toHaveCSS('background-image', /guest-brands/);
  await page.reload();
  await expect(main.getByText(studioSection.message)).toBeVisible();
  await expect(main.getByRole('listitem')).toHaveCount(0);
  expect(privateRequests(requests)).toEqual([]);
  await main.getByRole('link', { name: 'Войти', exact: true }).click();
  await login(page);
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === destination);
  await expect(page.locator('.guest-section')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Мои бренды', exact: true })).toBeVisible();
});

for (const [path, title] of [
  ['/studio', 'Мои бренды'],
  ['/cart', 'Корзина'],
]) {
  test(`registration preserves the ${path} destination through email confirmation`, async ({
    page,
    context,
  }) => {
    await mockAPI(context);
    const destination = path + '?source=registration#section';
    await page.goto(destination);
    await page
      .getByRole('main')
      .getByRole('link', { name: 'Создать аккаунт', exact: true })
      .click();
    await page.getByLabel('Как к вам обращаться', { exact: true }).fill('Участник SREZ');
    await page.getByLabel('Имя пользователя', { exact: true }).fill('member');
    await page.getByLabel('Email', { exact: true }).fill('member@example.com');
    await page.getByLabel('Пароль', { exact: true }).fill('test password 123');
    await page.getByRole('checkbox', { name: /Я принимаю пользовательское соглашение/ }).check();
    await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Проверьте почту.' })).toBeVisible();
    await page.getByRole('link', { name: 'Перейти ко входу' }).click();
    await login(page);
    await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === destination);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('.guest-section')).toHaveCount(0);
  });
}

test('session restore gates both views and logout clears all four personal shells', async ({
  page,
  context,
}) => {
  const requests = await mockAPI(context, true);
  let releaseRefresh!: () => void;
  const waiting = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route(
    '**/api/auth/refresh',
    async (route) => {
      await waiting;
      await route.fulfill({ json: credentials });
    },
    { times: 1 },
  );
  const [initial, ...otherSections] = buyerSections;
  await page.goto(initial.path);
  await expect(page.getByText('Восстанавливаем сессию…')).toBeVisible();
  await expect(page.getByText(new RegExp(initial.message))).toHaveCount(0);
  await expect(page.getByText(initial.memberContent, { exact: true })).toHaveCount(0);
  expect(privateRequests(requests)).toEqual([]);
  releaseRefresh();
  await expect(page.getByRole('link', { name: new RegExp(initial.memberContent) })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: new RegExp(initial.memberContent) })).toBeVisible();

  const tabs = [{ tab: page, section: initial }];
  for (const section of otherSections) {
    const tab = await context.newPage();
    await tab.goto(section.path);
    await expect(
      tab.getByRole('main').getByText(section.memberContent, { exact: true }),
    ).toBeVisible();
    tabs.push({ tab, section });
  }
  const account = await context.newPage();
  await account.goto('/account');
  await account.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
  await expect(account).toHaveURL(/\/$/);

  for (const { tab, section } of tabs) {
    await expect(tab.getByText(section.message)).toBeVisible();
    await expect(tab.getByText(section.memberContent, { exact: true })).toHaveCount(0);
    await expect(tab.getByRole('banner').locator('.header-counter')).toHaveCount(0);
    await expect(tab).toHaveURL((url) => url.pathname === section.path);
  }
  const signedOut = requests.length;
  for (const { tab, section } of tabs) {
    await tab.reload();
    await expect(tab.getByText(section.message)).toBeVisible();
  }
  expect(privateRequests(requests.slice(signedOut))).toEqual([]);
});

test('direct private order and wishlist details still require authentication', async ({
  page,
  context,
}) => {
  const requests = await mockAPI(context);
  for (const path of ['/orders/23', '/wishlists/new', '/wishlists/1']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('form', { name: 'Вход', exact: true })).toBeVisible();
  }
  expect(privateRequests(requests)).toEqual([]);
});

test('public wishlist is still available to guests', async ({ page, context }) => {
  await mockAPI(context);
  const token = 'a'.repeat(43);
  await page.route('**/api/wishlists/shared/' + token, (route) =>
    route.fulfill({
      json: {
        title: 'Публичная подборка',
        description: '',
        owner_name: 'Публичное имя',
        updated_at: timestamp,
        is_owner: false,
        item_count: 0,
        items: [],
      },
    }),
  );
  await page.goto('/w/' + token);
  await expect(page.getByRole('heading', { name: 'Публичная подборка' })).toBeVisible();
});

test('studio management still requires login and membership', async ({ page, context }) => {
  await mockAPI(context);
  await page.goto('/studio/brands/42');
  await expect(page).toHaveURL(/\/login$/);
  await login(page);
  await expect(page).toHaveURL(/\/studio\/brands\/42$/);
  await expect(page.getByText('Страница или объект не найдены.')).toBeVisible();
  await expect(page.locator('.guest-section')).toHaveCount(0);
});
