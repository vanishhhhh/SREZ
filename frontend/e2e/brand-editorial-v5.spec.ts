import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { propertyPanel } from './studio-fixtures';

test('V5 editorial presets preserve content and render the same compositions on desktop and phone', async ({
  page,
  browser,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'edit');
  const { brand } = await seedCatalog(request, owner, 1);
  const endpoint = `/api/brands/${brand.id}/page`;
  const headers = owner.headers;
  const read = async () => (await request.get(endpoint + '/manage', { headers })).json();
  const initial = await read();
  const images = [];
  for (const [index, tone] of [60, 130, 210].entries()) {
    const { media_id } = await uploadFixture(
      request,
      owner.token,
      { purpose: 'brand_editorial_image', brand_id: brand.id },
      tone,
    );
    images.push({ media_id, alt: `Редакционный кадр ${index + 1}` });
  }
  const image = {
    id: 'cover',
    type: 'image',
    layout: 'fullscreen',
    content: { source: 'editorial', text: 'Зимняя коллекция', images: [images[0]] },
  };
  const grid = {
    id: 'look',
    type: 'editorial-grid',
    layout: 'lookbook',
    content: { source: 'editorial', title: 'Лукбук коллекции', images },
  };
  const pair = {
    id: 'pair-a',
    type: 'photo-text',
    layout: 'alternating',
    content: {
      source: 'editorial',
      title: 'Детали',
      text: 'Материал и силуэт. '.repeat(22),
      images: [images[1]],
    },
  };
  const pairB = {
    ...pair,
    id: 'pair-b',
    composition: { spacing: 'compact' },
    content: { ...pair.content, title: 'Фактура', images: [images[2]] },
  };
  const config = {
    ...initial.draft,
    schema_version: 5,
    style: { spacing: 'spacious' },
    blocks: [
      image,
      grid,
      pair,
      pairB,
      initial.draft.blocks.find((block: { type: string }) => block.type === 'products'),
    ],
  };
  const save = (candidate: object) =>
    request.put(endpoint + '/draft', {
      headers,
      data: { revision: initial.revision, config: candidate },
    });
  expect((await save({ ...config, schema_version: 4, style: undefined })).status()).toBe(400);
  expect(
    (
      await save({
        ...config,
        blocks: [
          image,
          { ...grid, content: { ...grid.content, images: images.slice(0, 2) } },
          ...config.blocks.slice(2),
        ],
      })
    ).status(),
  ).toBe(400);
  expect((await save(config)).status()).toBe(200);
  expect(
    (
      await request.post(endpoint + '/publish', {
        headers,
        data: { revision: (await read()).revision },
      })
    ).status(),
  ).toBe(200);
  const publishedBefore = (await read()).published;
  await login(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/studio/brands/${brand.id}?tab=page`);
  await page.locator('#studio-select-look').click();
  const props = propertyPanel(page);
  await expect(props.getByRole('radio', { name: 'Два равных фото' })).toBeDisabled();
  await props.getByRole('radio', { name: 'Крупное и два малых' }).check();
  await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect.poll(async () => (await read()).draft.blocks[1].layout).toBe('feature');
  const saved = await read();
  expect(saved.draft.blocks[1].content).toEqual(publishedBefore.blocks[1].content);
  expect(saved.published.blocks[1].layout).toBe('lookbook');
  await page.reload();
  await page.locator('#studio-select-look').click();
  await props.getByRole('radio', { name: /Лукбук/ }).check();
  const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]');
  for (const [device, width, height] of [
    ['Компьютер', 1440, 900],
    ['Телефон', 390, 844],
  ] as const) {
    const guest = await browser.newPage({ viewport: { width, height } });
    try {
      await guest.goto('/brands/' + brand.slug);
      await page.getByRole('button', { name: device, exact: true }).click();
      const intro = guest.locator('[data-block-id=cover] .editorial-photo');
      await expect.poll(async () => Math.round((await intro.boundingBox())!.height)).toBe(height);
      const look = guest.locator('[data-block-id=look]');
      await expect(look).toHaveAttribute('data-spacing', 'spacious');
      await expect(guest.locator('[data-block-id=pair-b]')).toHaveAttribute(
        'data-spacing',
        'compact',
      );
      const slots = look.locator('.editorial-photo');
      const previewSlots = preview.locator('[data-block-id=look] .editorial-photo');
      for (let index = 0; index < 3; index++) {
        const alt = 'Редакционный кадр ' + (index + 1);
        for (const slot of [slots.nth(index), previewSlots.nth(index)]) {
          await slot.scrollIntoViewIfNeeded();
          await expect(slot.locator('img')).toHaveAttribute('alt', alt);
          await expect
            .poll(() => slot.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth))
            .toBeGreaterThan(0);
        }
      }
      const [first, second] = await Promise.all([
        slots.nth(0).boundingBox(),
        slots.nth(1).boundingBox(),
      ]);
      if (width === 390) expect(second!.y).toBeGreaterThan(first!.y);
      else expect(first!.width).toBeGreaterThan(second!.width * 2);
      await expect(guest.locator('[data-block-id=pair-a] [data-flow]')).toHaveAttribute(
        'data-flow',
        'visual-left',
      );
      await expect(guest.locator('[data-block-id=pair-b] [data-flow]')).toHaveAttribute(
        'data-flow',
        'visual-right',
      );
      await expect(guest.locator('[data-block-id=pair-b] p')).toContainText('Материал и силуэт.');
      expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await intro.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          intro
            .locator('img')
            .evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0),
        )
        .toBe(true);
      await guest.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await guest.screenshot({ path: info.outputPath(`editorial-fullscreen-${width}.png`) });
      await look.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          look
            .locator('img')
            .evaluateAll((nodes) =>
              nodes.every((node) => (node as HTMLImageElement).naturalWidth > 0),
            ),
        )
        .toBe(true);
      await look.screenshot({ path: info.outputPath(`editorial-lookbook-${width}.png`) });
      const alternate = guest.locator('[data-block-id=pair-b]');
      await alternate.locator('.editorial-photo').scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          alternate.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth),
        )
        .toBeGreaterThan(0);
      await alternate.screenshot({ path: info.outputPath(`editorial-alternating-${width}.png`) });

      if (width === 390) {
        await guest.route(new RegExp(`/media/assets/${images[0].media_id}/content`), (route) =>
          route.fulfill({ status: 404 }),
        );
        await guest.reload();
        await intro.scrollIntoViewIfNeeded();
        await expect(
          intro.getByRole('img', { name: 'Редакционный кадр 1 — фото недоступно' }),
        ).toBeVisible();
        await expect.poll(async () => Math.round((await intro.boundingBox())!.height)).toBe(height);
      }
    } finally {
      await guest.close();
    }
  }
});
