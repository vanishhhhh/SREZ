import { createHash } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { chooseStudioPhoto, openStudioBlockActions, stylePanel } from './studio-fixtures';
import { expect, test } from '@playwright/test';
import { uploadFixture } from './media-fixture';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';

const photoPath = (id: number) => `/api/media/assets/${id}/content`;
const selectedHeroMedia = '.campaign-hero__media [data-media-src]';

// Compare the bytes rendered from a Blob URL with the actual expected derivative.
// The media annotation alone can change before the new image is ready.
type BlobWindow = Window & { qaImageBlobs?: Map<string, Blob> };
async function trackImageBlobs(page: Page) {
  await page.addInitScript(() => {
    const blobs = new Map<string, Blob>();
    (window as BlobWindow).qaImageBlobs = blobs;
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj) => {
      const url = create(obj);
      if (obj instanceof Blob && obj.type.startsWith('image/')) blobs.set(url, obj);
      return url;
    };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      blobs.delete(url);
      revoke(url);
    };
  });
}
async function expectDecodedDerivative(
  media: Locator,
  api: APIRequestContext,
  asset: number,
  headers?: Record<string, string>,
) {
  await expect(media).toHaveAttribute(
    'data-media-src',
    new RegExp(`/assets/${asset}/content[?]width=`),
  );
  const derivative = await media.getAttribute('data-media-src');
  const expected = await api.get('/api' + derivative, { headers });
  expect(expected.ok()).toBe(true);
  const digest = createHash('sha256')
    .update(await expected.body())
    .digest('hex');
  await expect
    .poll(async () =>
      media.locator('img').evaluate(async (img: HTMLImageElement) => {
        const view = img.ownerDocument.defaultView as BlobWindow;
        const blob =
          view.qaImageBlobs?.get(img.currentSrc) ??
          (view.parent as BlobWindow).qaImageBlobs?.get(img.currentSrc);
        if (!blob) return null;
        try {
          await img.decode();
          if (!img.naturalWidth) return null;
          const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
          return Array.from(new Uint8Array(hash), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join('');
        } catch {
          return null;
        }
      }),
    )
    .toBe(digest);
}

test('legacy split keeps the actual image, long title and link in their respective columns', async ({
  page,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'split');
    const { brand, headers } = await seedCatalog(api, owner, 0);
    await uploadFixture(api, owner.token, { purpose: 'brand_banner', brand_id: brand.id });
    const path = `/api/brands/${brand.id}/page`;
    const title = 'СВЕРХДЛИННОЕНАЗВАНИЕБРЕНДАКОЛЛЕКЦИЯНОЯБРЬ';
    expect(
      (await api.patch('/api/brands/' + brand.id, { headers, data: { name: title } })).status(),
    ).toBe(200);
    for (const version of [1, 2, 3]) {
      const current = await (await api.get(path + '/manage', { headers })).json();
      current.draft.schema_version = version;
      current.draft.blocks[0].layout = 'split';
      if (version > 1) current.draft.blocks[0].content.size = 'large';
      const saved = await api.put(path + '/draft', {
        headers,
        data: { revision: current.revision, config: current.draft },
      });
      expect(saved.status()).toBe(200);
      expect(
        (
          await api.post(path + '/publish', {
            headers,
            data: { revision: (await saved.json()).revision },
          })
        ).status(),
      ).toBe(200);
      await page.goto('/brands/' + brand.slug);
      const hero = page.locator('.brand-hero--split');
      await expect(hero.locator('img')).toBeVisible();
      await expect(hero.getByRole('heading', { level: 1 })).toHaveText(title);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 390, 550, 551, 768, 1024, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const result = await hero.evaluate((element) => {
          const photo = element.querySelector('.brand-hero__banner')!.getBoundingClientRect();
          const copy = element.querySelector('.container')!.getBoundingClientRect();
          const heading = element.querySelector('h1')!;
          const arrow = element.querySelector('a svg')!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(heading);
          const textAndArrow = [...range.getClientRects(), arrow];
          return {
            photoContained: photo.right <= (innerWidth > 550 ? copy.left : innerWidth) + 1,
            noOverlap: textAndArrow.every(
              (rect) =>
                rect.left >= photo.right - 1 ||
                rect.top >= photo.bottom - 1 ||
                rect.bottom <= photo.top,
            ),
            noTextClipping: heading.scrollWidth <= heading.clientWidth + 1,
            noPageOverflow: document.documentElement.scrollWidth <= innerWidth + 1,
          };
        });
        expect(result, `V${version} at ${width}px`).toEqual({
          photoContained: true,
          noOverlap: true,
          noTextClipping: true,
          noPageOverflow: true,
        });
      }
    }
  } finally {
    await api.dispose();
  }
});

test('V4 upgrades explicitly, isolates drafts and renders responsive campaign, header and catalog', async ({
  page,
  browser,
  baseURL,
  playwright,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const visitor = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await trackImageBlobs(page);
  await trackImageBlobs(visitor);
  try {
    const owner = await account(api, 'visual');
    const { brand, headers, products } = await seedCatalog(api, owner, 1);
    const neighbor = (await seedCatalog(api, owner, 0)).brand;
    const endpoint = `/api/brands/${brand.id}/page`;
    const publicRoute = '/brands/' + brand.slug;
    const getLive = async () => (await (await api.get('/api' + publicRoute)).json()).page;
    const getDraft = async () =>
      (await (await api.get(endpoint + '/manage', { headers })).json()).draft;
    const initial = await getDraft();
    initial.schema_version = 3;
    const oldSave = await api.put(endpoint + '/draft', {
      headers,
      data: { revision: 0, config: initial },
    });
    expect(oldSave.status()).toBe(200);
    expect(
      (
        await api.post(endpoint + '/publish', {
          headers,
          data: { revision: (await oldSave.json()).revision },
        })
      ).status(),
    ).toBe(200);

    const media = { purpose: 'brand_editorial_image', brand_id: brand.id };
    const desktop = (await uploadFixture(api, owner.token, media, 45)).media_id;
    const mobile = (await uploadFixture(api, owner.token, media, 95)).media_id;
    expect((await api.get(photoPath(desktop))).status()).toBe(404);
    expect((await api.get(photoPath(mobile))).status()).toBe(404);

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/studio/brands/${brand.id}?tab=page`);
    const frame = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    const choose = (label: string) => page.getByRole('combobox', { name: label, exact: true });
    const button = (label: string) => page.getByRole('button', { name: label, exact: true });
    const save = button('Сохранить черновик');
    const publish = button('Опубликовать оформление');
    await expect(frame.locator('main h1')).toHaveCount(1);
    expect((await getDraft()).schema_version).toBe(3);
    await button('Обновить черновик до V4').click();
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    const layout = choose('Композиция обложки');
    const heading = choose('Заголовок обложки');
    await layout.selectOption('typographic');
    await heading.selectOption('custom');
    await page.getByLabel('Текст заголовка обложки', { exact: true }).fill('Четыре времени');
    await expect(frame.getByRole('heading', { level: 1, name: 'Четыре времени' })).toBeVisible();
    await expect(frame.locator('.campaign-hero__photo')).toHaveCount(0);
    const size = choose('Высота обложки');
    await size.selectOption('viewport');
    const heroViewportHeight = () =>
      frame.locator('.campaign-hero').evaluate((hero) => {
        const viewport = hero.ownerDocument.defaultView!;
        return parseFloat(viewport.getComputedStyle(hero).minHeight) - viewport.innerHeight;
      });
    await expect.poll(heroViewportHeight).toBe(0);
    await button('На весь экран').click();
    await expect(frame.locator('.campaign-hero')).toHaveCSS('min-height', '900px');
    await page.keyboard.press('Escape');
    await size.selectOption('');
    await heading.selectOption('logo');
    await expect(frame.locator('h1 img')).toHaveAttribute('alt', brand.name);
    await heading.selectOption('hidden');
    await expect(frame.locator('h1')).toHaveClass('sr-only');
    await heading.selectOption('brand');

    for (const composition of ['split-right', 'split-left', 'full-width']) {
      await layout.selectOption(composition);
      await chooseStudioPhoto(
        page,
        page.getByRole('button', { name: /^(Выбрать|Заменить) фото для компьютера$/ }),
        desktop,
      );
      await expect(frame.locator(`.campaign-hero--${composition} img`).first()).toBeVisible();
    }
    await chooseStudioPhoto(
      page,
      page.getByRole('button', { name: /^(Выбрать|Заменить) фото для телефона$/ }),
      mobile,
    );
    const crop = page.getByRole('group', { name: 'Кадрирование для телефона', exact: true });
    await crop.getByRole('slider', { name: 'По горизонтали' }).press('Home');
    await page.getByRole('slider', { name: /Затемнение фото/ }).press('ArrowRight');
    await stylePanel(page);
    await choose('Оформление шапки').selectOption('custom');
    await page.getByLabel('Фон шапки', { exact: true }).fill('#203040');
    await page.getByLabel('Цвет текста шапки', { exact: true }).fill('#f6f5f1');
    await choose('Нижняя граница шапки').selectOption('none');
    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-block=products]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await page.getByText('Цвета и границы карточек', { exact: true }).click();
    await choose('Оформление каталога').selectOption('custom');
    await page.getByLabel('Фон каталога', { exact: true }).fill('#182431');
    await page.getByLabel('Цвет текста каталога', { exact: true }).fill('#ffffff');
    await choose('Фон карточек').selectOption('custom');
    await page.getByLabel('Цвет фона карточек', { exact: true }).fill('#304050');
    await choose('Границы карточек').selectOption('show');
    await choose('Заголовок каталога').selectOption('custom');
    await page.getByLabel('Текст заголовка каталога', { exact: true }).fill('Коллекция');
    await expect(frame.locator('.header')).toHaveCSS('background-color', 'rgb(32, 48, 64)');
    await expect(frame.locator('.header')).toHaveCSS('color', 'rgb(246, 245, 241)');
    await expect(frame.locator('.header__guest-register')).toHaveCSS('color', 'rgb(32, 48, 64)');
    await expect(frame.locator('.brand-catalog')).toHaveCSS('background-color', 'rgb(24, 36, 49)');
    await expect(frame.getByRole('heading', { name: 'Коллекция' })).toBeVisible();
    await expect(frame.locator('.product-tile__favorite')).toBeDisabled();
    await expect(
      frame.locator('.product-tile').getByRole('button', { name: /вишлист/i }),
    ).toBeDisabled();
    await expect(frame.locator('.product-tile__link')).toHaveAttribute(
      'href',
      '/products/' + products[0].id,
    );
    await button('Телефон').click();
    await expect(frame.locator(selectedHeroMedia)).toHaveAttribute(
      'data-media-src',
      new RegExp('/' + mobile + '/'),
    );
    await expect(frame.locator('.campaign-hero__media img')).toHaveCSS('object-position', '0% 50%');
    const previewImage = frame.locator('.campaign-hero__media img');
    await expect(previewImage).toBeVisible();
    await expectDecodedDerivative(frame.locator(selectedHeroMedia), api, mobile, headers);
    await save.click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    expect((await getDraft()).schema_version).toBe(4);
    expect((await getLive()).schema_version).toBe(3);
    expect((await api.get(photoPath(desktop))).status()).toBe(404);
    expect((await api.get(photoPath(mobile))).status()).toBe(404);
    await publish.click();
    await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    expect((await getLive()).schema_version).toBe(4);

    await visitor.goto(publicRoute);
    await expect(visitor.locator('.campaign-hero__media img')).toBeVisible();
    await expectDecodedDerivative(visitor.locator(selectedHeroMedia), api, desktop);
    const [photoBounds, imageBounds] = await Promise.all([
      visitor.locator('.campaign-hero__photo').boundingBox(),
      visitor.locator('.campaign-hero__media img').boundingBox(),
    ]);
    expect(imageBounds?.height).toBeCloseTo(photoBounds!.height);
    await expect(visitor.locator('.header')).toHaveCSS('background-color', 'rgb(32, 48, 64)');
    await expect(visitor.locator('.brand-catalog .product-tile')).toHaveCSS(
      'background-color',
      'rgb(48, 64, 80)',
    );
    await expect(visitor.locator('.product-tile__favorite')).toBeEnabled();
    await expect(
      visitor.locator('.product-tile').getByRole('button', { name: /вишлист/i }),
    ).toBeEnabled();
    await expect(visitor.getByRole('link', { name: 'Фильтры каталога' })).toHaveAttribute(
      'href',
      '/catalog?brand_id=' + brand.id,
    );
    await expect(visitor.getByRole('navigation', { name: 'Страницы каталога' })).toHaveCount(0);
    await expect(
      visitor.locator('.brand-page-return').getByRole('link', { name: 'Все бренды' }),
    ).toHaveAttribute('href', '/brands');
    await expect(visitor.locator('.campaign-hero__photo')).toHaveCSS('--campaign-overlay', '0.01');
    await visitor.setViewportSize({ width: 390, height: 844 });
    await expectDecodedDerivative(visitor.locator(selectedHeroMedia), api, mobile);
    const menu = visitor.getByRole('button', { name: 'Открыть меню', exact: true });
    await menu.focus();
    await menu.press('Enter');
    await expect(visitor.locator('.main-nav--open')).toHaveCSS(
      'background-color',
      'rgb(32, 48, 64)',
    );
    await expect(visitor.locator('.main-nav a.active')).toHaveCSS('color', 'rgb(32, 48, 64)');
    await expect(visitor.getByRole('link', { name: 'Каталог', exact: true })).toBeFocused();
    await visitor.keyboard.press('Escape');
    await expect(menu).toBeFocused();

    const catalogRequest = (url: URL) =>
      url.pathname === '/api/products' && url.searchParams.get('brand_id') === String(brand.id);
    let release!: () => void;
    const responseReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    let empty = false;
    await visitor.route(catalogRequest, async (route) => {
      await responseReady;
      if (!empty) {
        await route.fulfill({ status: 503, json: { error: 'catalog temporarily unavailable' } });
        return;
      }
      await route.fulfill({
        json: [],
        headers: { 'X-Total-Count': '0', 'X-Page': '1', 'X-Limit': '12', 'X-Total-Pages': '0' },
      });
    });
    await visitor.reload();
    const catalog = visitor.locator('.brand-catalog');
    try {
      await expect(catalog.getByRole('status', { name: 'Загружаем товары' })).toBeVisible();
    } finally {
      release();
    }
    const retry = catalog.getByRole('button', { name: 'Попробовать снова' });
    await expect(retry).toBeVisible();
    await expect(catalog).toHaveCSS('background-color', 'rgb(24, 36, 49)');
    empty = true;
    await retry.click();
    await expect(catalog.getByRole('heading', { name: 'Коллекция готовится' })).toBeVisible();
    await expect(catalog).toHaveCSS('background-color', 'rgb(24, 36, 49)');
    await visitor.unroute(catalogRequest);

    await visitor.goto('/brands/' + neighbor.slug);
    await expect(visitor.locator('.brand-page-content')).toBeVisible();
    await expect(visitor.locator('.header')).not.toHaveClass(/header--brand-identity/);
    await visitor.goto('/catalog');
    await expect(visitor.locator('.header')).not.toHaveClass(/header--brand-identity/);

    await openStudioBlockActions(page.locator('[data-editor-block=hero]'));
    await page.getByRole('button', { name: /Удалить блок .*Обложка/ }).click();
    await expect(frame.locator('h1')).toHaveClass('sr-only');
    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-block=products]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await choose('Заголовок каталога').selectOption('hidden');
    await expect(frame.locator('.brand-page-products h2')).toHaveClass('sr-only');
    await save.click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    await publish.click();
    await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    await visitor.goto(publicRoute);
    await expect(visitor.locator('.campaign-hero')).toHaveCount(0);
    await expect(visitor.getByRole('heading', { level: 1, name: brand.name })).toHaveCount(1);
    expect((await api.get(photoPath(desktop))).status()).toBe(404);
    expect((await api.get(photoPath(mobile))).status()).toBe(404);
  } finally {
    await visitor.close();
    await api.dispose();
  }
});

test('a separate mobile viewport Hero selects a derivative for the cover height', async ({
  browser,
  playwright,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'cover');
    const { brand, headers } = await seedCatalog(api, owner, 1);
    const target = { purpose: 'brand_editorial_image', brand_id: brand.id };
    const desktop = await uploadFixture(api, owner.token, target, 65, {
      width: 1600,
      height: 1000,
    });
    const mobile = await uploadFixture(api, owner.token, target, 100, {
      width: 1440,
      height: 2160,
    });
    const endpoint = `/api/brands/${brand.id}/page`;
    const initial = await (await api.get(endpoint + '/manage', { headers })).json();
    const saved = await api.put(endpoint + '/draft', {
      headers,
      data: {
        revision: initial.revision,
        config: {
          ...initial.draft,
          schema_version: 4,
          blocks: [
            {
              id: 'hero',
              type: 'hero',
              layout: 'full-width',
              content: { source: 'campaign', size: 'viewport' },
              campaign: {
                heading: 'hidden',
                desktop_media_id: desktop.media_id,
                mobile_media_id: mobile.media_id,
                desktop_crop: { x: 0.5, y: 0.5 },
                mobile_crop: { x: 0.3, y: 0.7 },
              },
            },
            ...initial.draft.blocks.filter((block: { type: string }) => block.type === 'products'),
          ],
        },
      },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    const published = await api.post(endpoint + '/publish', {
      headers,
      data: { revision: (await saved.json()).revision },
    });
    expect(published.status()).toBe(200);

    const samples = [];
    for (const [width, height, dpr] of [
      [390, 844, 1],
      [390, 844, 2],
      [390, 844, 3],
      [1440, 900, 1],
    ]) {
      const visitor = await browser.newPage({
        baseURL,
        viewport: { width, height },
        deviceScaleFactor: dpr,
      });
      try {
        await trackImageBlobs(visitor);
        await visitor.goto('/brands/' + brand.slug);
        await expectDecodedDerivative(
          visitor.locator(selectedHeroMedia),
          api,
          width < 550 ? mobile.media_id : desktop.media_id,
        );
        const photo = visitor.locator('.campaign-hero__media img');
        await expect(photo).toBeVisible();
        const sample = await photo.evaluate(async (photo: HTMLImageElement) => {
          await photo.decode();
          const box = photo.getBoundingClientRect();
          const declared = photo.closest<HTMLElement>('[data-media-src]')?.dataset.mediaSrc;
          if (!declared) throw new Error('Hero derivative URL is missing');
          const selected = new URL(declared, location.origin);
          return {
            source: selected.pathname,
            derivative: Number(selected.searchParams.get('width')),
            frame: [Math.round(box.width), Math.round(box.height)],
            decoded: photo.complete && photo.naturalWidth > 0,
            crop: getComputedStyle(photo).objectPosition,
          };
        });
        samples.push({ width, height, dpr, ...sample });
        await info.attach(`hero-${width}-dpr${dpr}`, {
          body: JSON.stringify(sample),
          contentType: 'application/json',
        });
        expect(sample.source).toBe(
          photoPath(width < 550 ? mobile.media_id : desktop.media_id).replace(/^\/api/, ''),
        );
        expect(sample.decoded).toBe(true);
        expect(sample.frame).toEqual([width, height]);
        expect(sample.crop).toBe(width < 550 ? '30% 70%' : '50% 50%');
        const expectedCoverWidth = width < 550 ? Math.max(width, (height * 2) / 3) : width;
        expect(sample.derivative).toBeGreaterThanOrEqual(Math.min(1440, expectedCoverWidth * dpr));
      } finally {
        await visitor.close();
      }
    }
    await writeFile(
      info.outputPath('hero-responsive-samples.json'),
      JSON.stringify(samples, null, 2),
    );
    await info.attach('hero-responsive-samples', {
      body: JSON.stringify(samples, null, 2),
      contentType: 'application/json',
    });
  } finally {
    await api.dispose();
  }
});
