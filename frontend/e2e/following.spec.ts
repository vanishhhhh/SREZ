import { uploadFixture } from './media-fixture';
import { test, expect } from '@playwright/test';
import { account, requireMVP, seedCatalog } from './mvp-fixtures';
test('guest returns to brand, follows once and removes from directory', async ({
  request,
  page,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'fol');
  const buyer = await account(request, 'buyer');
  const { brand } = await seedCatalog(request, owner, 1);
  const endpoint = '/api/me/follows/' + brand.id;
  expect((await request.put(endpoint)).status()).toBe(401);
  await page.goto('/brands/' + brand.slug);
  await page.getByRole('button', { name: 'Подписаться', exact: true }).click();
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill(buyer.username);
  await page.getByLabel('Пароль', { exact: true }).fill(buyer.password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/brands/' + brand.slug + '$'));
  await page.getByRole('button', { name: 'Подписаться', exact: true }).click();
  await expect(page.getByText('1 подписчик', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Вы подписаны' })).toBeVisible();
  const other = await request.get(endpoint, { headers: owner.headers });
  expect((await other.json()).items[0].following).toBe(false);
  await page.screenshot({ path: info.outputPath('brand.png') });
  await page.goto('/');
  await expect(page.getByText('Новинки твоих брендов')).toBeVisible();
  await page.getByText('Все подписки', { exact: true }).click();
  await expect(page.getByText('Подписки (1)', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('subscriptions.png') });
  const input = page.getByRole('searchbox', { name: 'Найти бренд' });
  await input.fill('missing-' + brand.slug);
  await expect(page.getByText('В подписках ничего не найдено')).toBeVisible();
  await expect(page.getByText('Подписки (1)', { exact: true })).toBeVisible();
  await input.fill(brand.name);
  const rows = page.locator('.brand-directory[aria-busy=false] .brand-directory__row');
  await expect(rows).toHaveText([new RegExp(brand.name)]);
  for (const name of ['Все бренды', 'Подписки (1)']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(input).toHaveValue(brand.name);
    await expect(rows).toHaveText([new RegExp(brand.name)]);
  }
  await input.press('Escape');
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Вы подписаны' }).click();
  await expect(page.getByText('Пока нет подписок')).toBeVisible();
});

test('search the live directory with keyboard and inspect responsive covers', async ({
  request,
  page,
  browserName,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'dir');
  const { brand } = await seedCatalog(request, owner, 1);
  await uploadFixture(request, owner.token, { purpose: 'brand_banner', brand_id: brand.id }, 87);
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1024 });
    await page.goto('/brands');
    const input = page.getByRole('searchbox', { name: 'Найти бренд' });
    await expect(page.locator('.brand-directory__row').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('brands-' + width + '.png') });
    await input.fill(brand.name.toLowerCase());
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('box-shadow', 'none');
    await expect(page.getByRole('search')).toHaveCSS('outline-style', 'solid');
    const result = page.locator('.brand-directory[aria-busy=false] .brand-directory__row');
    await expect(result).toHaveCount(1);
    await expect(result.first()).toContainText(brand.name);
    await expect(result.locator('img')).toBeVisible();
    await result.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('search-' + width + '.png') });
    // WebKit on macOS uses Option+Tab to include buttons in keyboard navigation.
    await input.press(
      browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab',
    );
    await expect(page.getByRole('button', { name: 'Очистить поиск' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await input.fill('missing-' + brand.slug);
    await expect(page.getByText('Бренды не найдены')).toBeVisible();
    await page.screenshot({ path: info.outputPath('empty-' + width + '.png') });
    await input.press('Escape');
    await expect(input).toHaveValue('');
    await expect(
      page.locator('.brand-directory[aria-busy=false] .brand-directory__row').first(),
    ).toBeVisible();
  }
});
