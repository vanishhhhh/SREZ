import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { uploadPNG } from './media-fixture';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';

test.use({ deviceScaleFactor: 1 });

const heroPhoto = '[data-block-id=hero] .campaign-hero__photo';
const heroCTA = '[data-block-id=hero] .campaign-hero__cta';
type Transfer = { asset: number; width: number; bytes: number };
function watchImages(page: Page) {
  const transfers: Array<Promise<Transfer>> = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    const asset = url.pathname.match(/^\/api\/media\/assets\/(\d+)\/content$/)?.[1];
    if (!asset || response.status() !== 200) return;
    transfers.push(
      response
        .request()
        .sizes()
        .then(({ responseBodySize }) => ({
          asset: Number(asset),
          width: Number(url.searchParams.get('width')),
          bytes: responseBodySize,
        })),
    );
  });
  return () => Promise.all(transfers);
}
async function loaded(photo: Locator) {
  const img = photo.locator('img');
  await expect(img).toBeVisible();
  await expect
    .poll(() => img.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);
  return img.evaluate((node: HTMLImageElement) => node.naturalWidth);
}
async function dimensions(photo: Locator) {
  return photo.evaluate((node) => [node.clientWidth, node.clientHeight]);
}
async function buttonColors(button: Locator) {
  return button.evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.color, style.borderTopColor];
  });
}

test('demo fashion media uses matching derivatives and stable layout in fullscreen Studio and public storefront', async ({
  page,
  browser,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const baseline = process.env.SREZ_STUDIO_POLISH_BASELINE === '1';
  const owner = await account(request, 'polish');
  const { brand, products } = await seedCatalog(request, owner, 1);
  const root = '/api/brands/' + brand.id;
  const demoImage = (key: string) =>
    readFile(new URL('../../demo/catalog/images/' + key + '.png', import.meta.url));
  const images = [];
  for (const key of ['bomber-course', 'hoodie-forest', 'pants-axis']) {
    const photo = await uploadPNG(
      request,
      owner.token,
      { purpose: 'brand_editorial_image', brand_id: brand.id },
      await demoImage(key),
    );
    images.push(photo.media_id as number);
  }
  const [desktop, mobile, editorial] = images;
  const product = products[0];
  const productPhoto = await uploadPNG(
    request,
    owner.token,
    { purpose: 'product_image', product_id: product.id, color_id: product.color.id },
    await demoImage('bomber-course'),
  );
  expect(productPhoto.media_id).toBeGreaterThan(0);
  const headers = owner.headers;
  const read = async () => (await request.get(root + '/page/manage', { headers })).json();
  const initial = await read();
  const catalog = initial.draft.blocks.find((block: { type: string }) => block.type === 'products');
  const config = {
    ...initial.draft,
    schema_version: 5,
    appearance: { background_color: '#dbe1db', text_color: '#38554b', accent_color: '#38554b' },
    typography: { preset: 'classic' },
    logo: {
      mode: 'text',
      text: { value: 'ПОЛЮС — одежда для прохладного города', font: 'serif' },
      frame: { shape: 'square', size: 'small' },
    },
    style: { button: 'outline', spacing: 'spacious' },
    blocks: [
      {
        id: 'hero',
        type: 'hero',
        layout: 'full-width',
        content: { source: 'campaign', size: 'viewport' },
        campaign: {
          heading: 'custom',
          title: 'Одежда для прохладного города',
          horizontal: 'end',
          vertical: 'bottom',
          desktop_media_id: desktop,
          mobile_media_id: mobile,
          overlay: 15,
          desktop_crop: { x: 0.5, y: 0.39 },
          mobile_crop: { x: 0.5, y: 0.28 },
          direction: { cta: 'Смотреть каталог', mobile: { button: 'soft', horizontal: 'center' } },
        },
      },
      catalog,
      {
        id: 'editorial',
        type: 'image',
        layout: 'fullscreen',
        content: {
          source: 'editorial',
          images: [{ media_id: editorial, alt: 'Городская коллекция' }],
        },
      },
    ],
  };
  expect(
    (
      await request.put(root + '/page/draft', {
        headers,
        data: { config, revision: initial.revision },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post(root + '/page/publish', {
        headers,
        data: { revision: (await read()).revision },
      })
    ).status(),
  ).toBe(200);

  await login(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  const previewTraffic = watchImages(page);
  await page.goto(`/studio/brands/${brand.id}?tab=page`);
  await page.locator('#studio-select-hero').click();
  await loaded(page.frameLocator('iframe[title="Предпросмотр витрины"]').locator(heroPhoto));
  await page.screenshot({ path: info.outputPath('studio-editor.png') });
  await page.getByRole('button', { name: 'На весь экран', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const preview = dialog.frameLocator('iframe[title="Предпросмотр витрины"]');
  const metrics = [];
  for (const [device, width, height, dpr, asset] of [
    ['Компьютер', 1440, 900, 1, desktop],
    ['Телефон', 390, 844, 1, mobile],
  ] as const) {
    await dialog.getByRole('button', { name: device, exact: true }).click();
    const guest = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
    try {
      const publicTraffic = watchImages(guest);
      await guest.route(new RegExp(`/api/media/assets/${asset}/content`), async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 350));
        await route.continue();
      });
      await guest.goto('/brands/' + brand.slug, { waitUntil: 'domcontentloaded' });
      const publicPhoto = guest.locator(heroPhoto);
      const initialSize = await dimensions(publicPhoto);
      expect(await guest.evaluate(() => devicePixelRatio)).toBe(dpr);
      expect(
        await preview
          .locator(heroPhoto)
          .evaluate((node) => node.ownerDocument.defaultView?.devicePixelRatio),
      ).toBe(dpr);
      const publicWidth = await loaded(publicPhoto);
      const previewWidth = await loaded(preview.locator(heroPhoto));
      const finalSize = await dimensions(publicPhoto);
      expect(finalSize).toEqual(initialSize);
      expect(await dimensions(preview.locator(heroPhoto))).toEqual(finalSize);
      expect(await dimensions(publicPhoto.locator('img'))).toEqual(finalSize);
      expect(await dimensions(preview.locator(heroPhoto).locator('img'))).toEqual(finalSize);
      const publicHero = (await publicTraffic()).find((transfer) => transfer.asset === asset);
      // The inspector can load a thumbnail of the same asset after the preview.
      const studioSource = await preview
        .locator(heroPhoto)
        .locator('img')
        .evaluate((img) => img.closest('[data-media-src]')?.getAttribute('data-media-src'));
      expect(studioSource).toBeTruthy();
      const studioWidth = Number(new URL(studioSource!, page.url()).searchParams.get('width'));
      const studioHero = (await previewTraffic()).find(
        (transfer) => transfer.asset === asset && transfer.width === studioWidth,
      );
      expect(publicHero).toBeDefined();
      expect(studioHero).toBeDefined();
      expect((await publicTraffic()).some((transfer) => transfer.asset === editorial)).toBe(false);
      if (!baseline) {
        expect(studioHero?.width).toBe(publicHero?.width);
        expect(publicHero?.width).toBe(width === 390 ? 960 : 1440);
        expect(previewWidth).toBe(publicWidth);
        expect(await buttonColors(guest.locator(heroCTA))).toEqual(
          await buttonColors(preview.locator(heroCTA)),
        );
        const logo = guest.locator('.brand-logo-artwork--header .brand-logo-text');
        await expect(logo).toHaveAttribute('title', config.logo.text.value);
        expect(
          await logo.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
        ).toBeGreaterThanOrEqual(12);
      }
      await guest.screenshot({ path: info.outputPath(`public-${width}.png`) });
      await dialog.screenshot({ path: info.outputPath(`studio-${width}.png`) });
      const photo = guest.locator('[data-block-id=editorial] .editorial-photo');
      await photo.scrollIntoViewIfNeeded();
      await loaded(photo);
      const productsBlock = guest.locator('[data-block-id=products]');
      await productsBlock.scrollIntoViewIfNeeded();
      const tile = productsBlock.locator('.product-tile').first();
      await loaded(tile.locator('.product-tile__visual .media'));
      const publicEditorial = (await publicTraffic()).find(
        (transfer) => transfer.asset === editorial,
      );
      expect(publicEditorial?.width).toBe(width === 390 ? (baseline ? 480 : 960) : 1440);
      metrics.push({
        width,
        height,
        dpr,
        finalSize,
        studioHero,
        publicHero,
        publicEditorial,
        publicWidth,
        previewWidth,
      });
    } finally {
      await guest.close();
    }
  }
  if (!baseline) {
    const retina = await browser.newPage({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    try {
      const traffic = watchImages(retina);
      await retina.goto('/brands/' + brand.slug);
      await loaded(retina.locator(heroPhoto));
      expect((await traffic()).find((transfer) => transfer.asset === mobile)?.width).toBe(1440);
    } finally {
      await retina.close();
    }
  }
  await writeFile(info.outputPath('media-transfers.json'), JSON.stringify(metrics, null, 2));
});
