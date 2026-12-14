import { test, expect, type Locator } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { writeFile } from 'node:fs/promises';

async function expectPlacard(canvas: Locator) {
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('width', '1240');
  await expect(canvas).toHaveAttribute('height', '1748');
  const darkCounts = await canvas.evaluate((node) => {
    const canvas = node as HTMLCanvasElement;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context is unavailable');
    const count = (x1: number, y1: number, x2: number, y2: number) => {
      const { data } = context.getImageData(x1, y1, x2 - x1, y2 - y1);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i] < 70 && data[i + 1] < 70 && data[i + 2] < 70 && data[i + 3] > 200) dark++;
      return dark;
    };
    return {
      srez: count(100, 85, 700, 205),
      brand: count(100, 240, 1140, 353),
    };
  });
  expect(darkCounts.srez).toBeGreaterThan(500);
  expect(darkCounts.brand).toBeGreaterThan(500);
}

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
  if (browser.browserType().name() === 'webkit')
    await page.setViewportSize({ width: 390, height: 844 });
  await click('Открыть табличку');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectPlacard(page.locator('.qr-stage canvas'));
  await page.screenshot({ path: info.outputPath('studio-placard.png') });
  const pending = page.waitForEvent('download');
  await click('Скачать');
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/[.]png$/);
  await file.saveAs(info.outputPath('qr.png'));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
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

test('public brand QR placard works for guests and shares the storefront', async ({
  request,
  browser,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'qrpub');
  const { brand } = await seedCatalog(request, owner, 0);
  const guest = await browser.newPage({ baseURL, viewport: { width: 1440, height: 1000 } });
  const forbiddenRequests: string[] = [];
  guest.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (new RegExp(`^/api/brands/${brand.id}/qr(?:$|/)`).test(path)) forbiddenRequests.push(path);
  });
  await guest.addInitScript(() => {
    Object.defineProperty(window, '__shareCapture', { value: null, writable: true });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (payload: ShareData) => {
        (window as typeof window & { __shareCapture: unknown }).__shareCapture = {
          files: Array.from(payload.files ?? []).map((file) => ({
            name: file.name,
            type: file.type,
          })),
          text: payload.text,
        };
      },
    });
  });
  try {
    await guest.goto('/brands/' + brand.slug);
    await expect(guest).toHaveURL(baseURL + '/brands/' + brand.slug);
    const opener = guest.getByRole('button', { name: 'QR-код бренда', exact: true });
    await opener.click();
    const dialog = guest.getByRole('dialog');
    const canvas = dialog.locator('.qr-stage canvas');
    await expect(dialog).toBeVisible();
    await expectPlacard(canvas);
    await expect(dialog.getByRole('button', { name: 'Скачать', exact: true })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: 'Поделиться', exact: true })).toBeEnabled();
    await guest.screenshot({ path: info.outputPath('public-placard-desktop.png') });
    const downloadReady = guest.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Скачать', exact: true }).click();
    const download = await downloadReady;
    expect(download.suggestedFilename()).toMatch(/\.png$/);
    await download.saveAs(info.outputPath('public.png'));
    await writeFile(info.outputPath('expected.txt'), guest.url());
    await dialog.getByRole('button', { name: 'Поделиться', exact: true }).click();
    await expect
      .poll(() =>
        guest.evaluate(() =>
          Boolean((window as typeof window & { __shareCapture: unknown }).__shareCapture),
        ),
      )
      .toBe(true);
    const share = await guest.evaluate(
      () =>
        (
          window as typeof window & {
            __shareCapture: { files: { name: string; type: string }[]; text: string };
          }
        ).__shareCapture,
    );
    expect(share.files).toHaveLength(1);
    expect(share.files[0].name).toMatch(/^srez-\d+\.png$/);
    expect(share.files[0].type).toBe('image/png');
    expect(share.text).toBe(`Смотри витрину «${brand.name}» на SREZ.\n${guest.url()}`);
    await guest.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await guest.setViewportSize({ width: 390, height: 844 });
    await guest.screenshot({ path: info.outputPath('public-storefront-390.png') });
    await opener.click();
    await expect(dialog).toBeVisible();
    await expect(canvas).toBeVisible();
    await guest.screenshot({ path: info.outputPath('public-placard-390.png') });
    await guest.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(forbiddenRequests).toEqual([]);
  } finally {
    await guest.close();
  }

  const fallbackGuest = await browser.newPage({ baseURL, viewport: { width: 320, height: 568 } });
  try {
    await fallbackGuest.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException('Denied', 'NotAllowedError');
          },
        },
      });
      Object.defineProperty(window, '__shareCalls', { value: 0, writable: true });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async () => {
          (window as typeof window & { __shareCalls: number }).__shareCalls++;
        },
      });
    });
    await fallbackGuest.goto('/brands/' + brand.slug);
    await fallbackGuest.getByRole('button', { name: 'QR-код бренда', exact: true }).click();
    const fallbackDialog = fallbackGuest.getByRole('dialog');
    await fallbackDialog.getByRole('button', { name: 'Поделиться', exact: true }).click();
    await expect(fallbackDialog.locator('.qr-share-fallback')).toBeVisible();
    await expect(fallbackDialog.getByRole('link', { name: 'Telegram' })).toBeVisible();
    await expect(fallbackDialog.getByRole('link', { name: 'WhatsApp' })).toBeVisible();
    await expect(fallbackDialog.getByRole('link', { name: 'Почта' })).toBeVisible();
    await fallbackDialog.getByRole('button', { name: 'Скопировать текст' }).click();
    await expect(fallbackDialog.getByRole('textbox')).toHaveValue(
      `Смотри витрину «${brand.name}» на SREZ.\n${fallbackGuest.url()}`,
    );
    expect(
      await fallbackDialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await fallbackGuest.screenshot({ path: info.outputPath('public-fallback-320.png') });
    expect(
      await fallbackGuest.evaluate(
        () => (window as typeof window & { __shareCalls: number }).__shareCalls,
      ),
    ).toBe(0);
  } finally {
    await fallbackGuest.close();
  }
});
