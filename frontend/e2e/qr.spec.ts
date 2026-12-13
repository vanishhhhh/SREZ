import { test, expect } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { writeFile } from 'node:fs/promises';
test('studio QR lifecycle, downloads and attribution through login', async ({
  request,
  page,
  baseURL,
  browser,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'qr');
  const buyer = await account(request, 'qrsub');
  const { brand } = await seedCatalog(request, owner, 1);
  const endpoint = '/api/brands/' + brand.id + '/qr';
  expect((await request.get(endpoint)).status()).toBe(401);
  expect((await request.get(endpoint, { headers: buyer.headers })).status()).toBe(404);
  await login(page, owner);
  await page.goto('/studio/brands/' + brand.id + '?tab=qr');
  await page.getByLabel('Название QR-кода').fill('Шоурум Москва');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Создать QR-код');
  await expect(page.getByRole('heading', { name: 'Шоурум Москва' })).toBeVisible();
  const preview = page.locator('.qr-preview img');
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const url = await page.locator('.qr-card p').last().innerText();
  expect(url).toMatch(/^http:\/\/localhost:5175\/q\/[a-f0-9]{32}$/);
  await writeFile(info.outputPath('expected.txt'), url);
  await click('Переименовать');
  await page.getByLabel('Новое название').fill('Касса');
  await click('Сохранить');
  await expect(page.getByRole('heading', { name: 'Касса' })).toBeVisible();
  await expect(page.getByText(url, { exact: true })).toBeVisible();
  if (browser.browserType().name() === 'chromium') {
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await click('Копировать ссылку');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  }
  if (browser.browserType().name() === 'webkit')
    await page.setViewportSize({ width: 390, height: 844 });
  for (const ext of ['png', 'svg']) {
    const pending = page.waitForEvent('download');
    await click('Скачать ' + ext.toUpperCase());
    const file = await pending;
    expect(file.suggestedFilename()).toMatch(new RegExp('[.]' + ext + '$'));
    await file.saveAs(info.outputPath('qr.' + ext));
  }
  await preview.screenshot({ path: info.outputPath('svg-preview.png') });
  await click('Деактивировать');
  await expect(page.getByRole('button', { name: 'Активировать', exact: true })).toBeVisible();
  expect((await request.get(url)).status()).toBe(404);
  await click('Активировать');
  await expect(page.getByRole('button', { name: 'Деактивировать' })).toBeVisible();
  const guest = await browser.newPage({ baseURL });
  try {
    await guest.goto(url);
    await expect(guest).toHaveURL(baseURL + '/brands/' + brand.slug);
    await guest.getByRole('button', { name: 'Подписаться', exact: true }).click();
    await guest.getByLabel('Email или имя пользователя', { exact: true }).fill(buyer.username);
    await guest.getByLabel('Пароль', { exact: true }).fill(buyer.password);
    await guest.getByRole('button', { name: 'Войти', exact: true }).click();
    await guest.getByRole('button', { name: 'Подписаться', exact: true }).click();
    await expect(guest.getByText('1 подписчик', { exact: true })).toBeVisible();
  } finally {
    await guest.close();
  }
  await click('Обновить показатели');
  await expect(page.locator('.qr-card dd')).toHaveText(['1', '1', /100\s*%/]);
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('studio.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
