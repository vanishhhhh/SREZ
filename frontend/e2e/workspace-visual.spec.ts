import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { account, expectIdentity, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { syntheticDelivery } from './delivery-fixture';
import {
  expectWorkspaceTab,
  expectWorkspaceProduct,
  workspaceNavigation,
} from './workspace-fixture';

test('workspace stays readable across desktop, tablet and phone for current grants', async ({
  page,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'visual-owner');
  const staff = await account(request, 'visual-staff');
  const buyer = await account(request, 'visual-buyer');
  const { brand, products } = await seedCatalog(request, owner, 2);
  const second = await seedCatalog(request, owner, 1);
  const root = '/studio/brands/' + brand.id;
  const brandAPI = '/api/brands/' + brand.id;
  const feed = '/api/workspace/brands/' + brand.id + '/orders';
  expect(
    (
      await request.post('/api/cart/items', {
        headers: buyer.headers,
        data: { product_variant_id: products[0].variant.id, quantity: 1 },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post('/api/orders', {
        headers: buyer.headers,
        data: { delivery: syntheticDelivery },
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await request.post('/api/cart/items', {
        headers: buyer.headers,
        data: { product_variant_id: products[1].variant.id, quantity: 1 },
      })
    ).status(),
  ).toBe(200);
  const { orders } = await (await request.get(feed, { headers: owner.headers })).json();
  expect(orders).toHaveLength(1);
  expect(
    (
      await request.post(brandAPI + '/invitations', {
        headers: owner.headers,
        data: { username: staff.username, grants: ['editor'] },
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await request.post(brandAPI + '/invitations/accept', { headers: staff.headers, data: {} })
    ).status(),
  ).toBe(200);
  const { id: staffID } = await (
    await request.get('/api/profile', { headers: staff.headers })
  ).json();

  // Load each route once, then exercise the responsive layout on the same data.
  // Never measure a loading shell or accept a similarly named brand as the target.
  async function check(
    target: Page,
    name: string,
    url: string,
    widths: number[],
    title: string,
    ready?: () => Promise<void>,
  ) {
    await target.setViewportSize({ width: widths[0], height: 900 });
    await target.goto(url);
    for (const width of widths) {
      await test.step(name + ' at ' + width + 'px', async () => {
        if (width !== widths[0]) await target.setViewportSize({ width, height: 900 });
        await expect(target.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await ready?.();
        await target.evaluate(() => document.fonts.ready);
        if (name === 'checkout') {
          const photo = target
            .getByRole('region', { name: 'Позиции корзины', exact: true })
            .getByRole('img', { name: products[1].name, exact: true });
          await expect(photo).toBeVisible();
          await expect
            .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
            .toBeGreaterThan(0);
        }
        if (name === 'dashboard') {
          const nav = workspaceNavigation(target);
          const overview = nav.getByRole('link', { name: 'Обзор', exact: true });
          const next = nav.getByRole('link', { name: 'Товары', exact: true });
          expect((await overview.boundingBox())?.height).toBeGreaterThanOrEqual(44);
          await overview.focus();
          await target.keyboard.press('Tab');
          await expect(next).toBeFocused();
          expect(await next.evaluate((link) => link.matches(':focus-visible'))).toBe(true);
          await target.evaluate(() => window.scrollTo(0, 0));
        }

        const dimensions = await target.evaluate(() => ({
          inside: document.documentElement.clientWidth,
          content: document.documentElement.scrollWidth,
        }));
        expect
          .soft(dimensions.content, `${name} at ${width}px`)
          .toBeLessThanOrEqual(dimensions.inside + 1);
        if (process.env.SREZ_VISUAL_CAPTURE === '1') {
          await target.screenshot({
            path: info.outputPath(name + '-' + width + '.png'),
            animations: 'disabled',
            fullPage: name === 'checkout',
          });
        }
      });
    }
  }

  await login(page, owner);
  await page.keyboard.press('Tab');
  const widths = [1440, 768, 390];
  await check(page, 'dashboard', root + '?tab=overview', widths, 'Обзор', async () => {
    await expectWorkspaceTab(page, brand, 'overview');
    await expect(
      page.getByRole('heading', { name: 'Продажи и заказы', exact: true }),
    ).toBeVisible();
  });
  await check(page, 'orders', root + '?tab=orders', widths, 'Заказы', async () => {
    await expectWorkspaceTab(page, brand, 'orders');
    await expect(page.getByText('Заказ №' + orders[0].id, { exact: true })).toBeVisible();
  });
  await check(
    page,
    'delivery-detail',
    root + '/orders/' + orders[0].id + '?tab=delivery',
    widths,
    'Сборка и доставка',
    () => expectWorkspaceTab(page, brand, 'delivery'),
  );
  await check(page, 'inventory', root + '?tab=inventory', widths, 'Склад', async () => {
    await expectWorkspaceTab(page, brand, 'inventory');
    await expect(page.getByText(products[0].name, { exact: true })).toBeVisible();
  });
  await check(
    page,
    'inventory-detail',
    root + '?tab=inventory&variant=' + products[0].variant.id,
    widths,
    'Остатки по размеру и цвету',
    () => expectWorkspaceTab(page, brand, 'inventory'),
  );
  await check(page, 'storefront', '/brands/' + brand.slug, widths, brand.name, async () => {
    // The public heading may render before the signed-in header and catalog.
    await expectIdentity(page, owner.username);
    await expect(page.getByRole('heading', { name: products[0].name, exact: true })).toBeVisible();
  });
  await check(page, 'products', root + '?tab=products', [390], 'Товары', () =>
    expectWorkspaceProduct(page, brand, products[0]),
  );
  await check(page, 'team', root + '?tab=team', [390], 'Команда', () =>
    expectWorkspaceTab(page, brand, 'team'),
  );
  await check(page, 'settings', root + '?tab=settings', [390], 'Настройки бренда', () =>
    expectWorkspaceTab(page, brand, 'settings'),
  );
  await page
    .getByRole('complementary', { name: 'Навигация студии' })
    .getByRole('link', { name: 'Мои бренды', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: second.brand.name, exact: true })).toBeVisible();
  await page.getByLabel('Активный бренд').selectOption(String(second.brand.id));
  await expect(page).toHaveURL(new RegExp('/studio/brands/' + second.brand.id + '$'));
  await expectWorkspaceTab(page, second.brand, 'overview');

  const staffContext = await page.context().browser()!.newContext({ baseURL });
  const staffPage = await staffContext.newPage();
  try {
    await login(staffPage, staff);
    for (const [role, grants] of [
      ['editor', ['editor']],
      ['support', ['support']],
      ['combined', ['editor', 'support']],
    ] as const) {
      expect(
        (
          await request.put(brandAPI + '/members/' + staffID + '/grants', {
            headers: owner.headers,
            data: { grants },
          })
        ).status(),
      ).toBe(204);
      await check(staffPage, role, root + '?tab=overview', [390], 'Обзор', async () => {
        await expectWorkspaceTab(staffPage, brand, 'overview');
        // Wait for the report before asserting that finance is absent.
        await expect(
          staffPage.getByRole('heading', { name: 'Остатки', exact: true }),
        ).toBeVisible();
      });
      await expect(staffPage.getByRole('heading', { name: 'Продажи и заказы' })).toHaveCount(0);
      await expect(
        workspaceNavigation(staffPage).getByRole('link', { name: 'Доставка', exact: true }),
      ).toHaveCount(role === 'editor' ? 0 : 1);
      await expect(
        workspaceNavigation(staffPage).getByRole('link', { name: 'Studio', exact: true }),
      ).toHaveCount(role === 'support' ? 0 : 1);
    }
    await staffPage.goto(root + '?tab=settings');
    await expect(staffPage.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
  } finally {
    await staffContext.close();
  }

  const buyerContext = await page.context().browser()!.newContext({ baseURL });
  try {
    const buyerPage = await buyerContext.newPage();
    await login(buyerPage, buyer);
    await check(buyerPage, 'checkout', '/cart', [390, 1440], 'Корзина');
  } finally {
    await buyerContext.close();
  }
});
