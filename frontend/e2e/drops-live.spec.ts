import { expect, test } from '@playwright/test';
import { account, login, noOverflow, requireMVP, seedCatalog, suffix } from './mvp-fixtures';
import { fixturePNG } from './media-fixture';

test('live drop: cover, subscription, release, cart and archive', async ({
  baseURL,
  page,
  request,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'owner');
  const buyer = await account(request, 'buyer');
  const {
    brand,
    products: [product],
    headers,
  } = await seedCatalog(request, owner, 1, 'draft');
  const slug = 'capsule-' + suffix();
  const path = '/api/workspace/brands/' + brand.id + '/drops';
  const url = '/drops/' + slug;
  await login(page, owner);
  const created = await request.post(path, {
    headers,
    data: {
      title: slug,
      slug,
      product_ids: [product.id],
      release_at: new Date(Date.now() + 35000).toISOString(),
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  expect((await request.get('/api' + url)).status()).toBe(404);
  await page.goto('/studio/brands/' + brand.id + '?tab=drops');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Редактировать').click();
  await page
    .getByLabel('Загрузить обложку')
    .setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: fixturePNG(80) });
  await expect(button('Удалить обложку')).toBeVisible();
  const schedule = 'Опубликовать анонс';
  await button(schedule).click();
  await page.getByRole('dialog').getByRole('button', { name: schedule }).click();
  await expect(page.getByText('Запланирован', { exact: true })).toBeVisible();
  const cart = () =>
    request.post('/api/cart/items', {
      headers: buyer.headers,
      data: { quantity: 1, product_variant_id: product.variant.id },
    });
  expect([404, 409]).toContain((await cart()).status());
  expect((await request.get('/api/products/' + product.id)).status()).toBe(404);
  expect(
    (await request.put('/api/me/follows/' + brand.id, { headers: buyer.headers })).ok(),
  ).toBeTruthy();
  const following = await request.get('/api/me/drops', { headers: buyer.headers });
  expect((await following.json()).items).toContainEqual(expect.objectContaining({ slug }));
  await page.goto('/brands/' + brand.slug);
  await page.locator('a[href="' + url + '"]').click();
  await expect(page.getByText(product.name, { exact: true })).toBeVisible();
  await expect(page.locator('.release-photo img')).toBeVisible();
  await page.locator('.drop-teasers').scrollIntoViewIfNeeded();
  await expect(page.locator('.drop-teasers img')).toBeVisible();
  const link = page.locator('a[href="/products/' + product.id + '"]').first();
  await expect(link).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await expect(link).toBeVisible({ timeout: 65000 });
  await noOverflow(page);
  expect((await cart()).status()).toBe(200);
  const detail = path + '/' + id;
  const released = await (await request.get(detail, { headers })).json();
  expect(released.status).toBe('released');
  expect(
    (
      await request.post(detail + '/archive', { headers, data: { version: released.version } })
    ).status(),
  ).toBe(200);
  await page.reload();
  await expect(page.getByText('В архиве', { exact: true })).toBeVisible();
  await expect(link).toBeVisible();
});
