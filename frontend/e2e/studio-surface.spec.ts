import { expect, test } from '@playwright/test';
import { emptySection } from '../src/lib/custom-section';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { chooseStudioPhoto, stylePanel } from './studio-fixtures';
import { uploadFixture } from './media-fixture';

test('legacy storefront, draft glass, publication and explicit reset', async ({
  request,
  page,
  baseURL,
  browser,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'glass');
  const { brand, headers } = await seedCatalog(request, owner, 1);
  await uploadFixture(request, owner.token, { purpose: 'brand_banner', brand_id: brand.id }, 83);
  expect(
    (
      await request.patch('/api/brands/' + brand.id, { headers, data: { name: 'Тихая линия' } })
    ).ok(),
  ).toBe(true);
  const path = '/api/brands/' + brand.id + '/page';
  const read = async () => (await request.get(path + '/manage', { headers })).json();
  const initial = await read();
  expect(initial.draft.surface).toBeUndefined();
  const put = (revision: number, config: unknown) =>
    request.put(path + '/draft', { headers, data: { revision, config } });
  for (const surface of [null, '', 'glass', 'LIQUID', false, {}])
    expect((await put(initial.revision, { ...initial.draft, surface })).status()).toBe(400);
  const upload = async (n: number) =>
    (
      await uploadFixture(
        request,
        owner.token,
        { purpose: 'brand_editorial_image', brand_id: brand.id },
        n,
      )
    ).media_id;
  const first = await upload(84),
    second = await upload(85);
  const config = {
    ...initial.draft,
    schema_version: 3,
    surface: 'liquid-glass',
    phone_layout: { mode: 'separate', block_ids: ['photos', 'hero', 'products'] },
    blocks: [
      ...initial.draft.blocks,
      {
        id: 'photos',
        type: 'horizontal-gallery',
        layout: 'carousel',
        content: { source: 'editorial', images: [{ media_id: first }, { media_id: second }] },
      },
    ],
  };
  for (const invalid of [
    { ...config, header_surface: null },
    {
      ...config,
      blocks: config.blocks.map((block: { id: string }) => ({ ...block, surface: 'bad' })),
    },
  ])
    expect((await put(initial.revision, invalid)).status()).toBe(400);
  const legacy = await put(initial.revision, config);
  expect(legacy.status()).toBe(200);
  expect(
    (
      await request.post(path + '/publish', {
        headers,
        data: { revision: (await legacy.json()).revision },
      })
    ).ok(),
  ).toBe(true);
  const visitor = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const preview = page
      .frameLocator('iframe[title="Предпросмотр витрины"]')
      .locator('.brand-page-content');
    const guest = async (glass: boolean) => {
      await visitor.goto('/brands/' + brand.slug);
      await expect(visitor.locator('.header--site')).toHaveAttribute(
        'data-surface',
        glass ? 'liquid-glass' : 'standard',
      );
      await page.bringToFront();
    };
    const write = async (publish = false) => {
      const done = page.waitForResponse((r) =>
        r.url().endsWith(path + (publish ? '/publish' : '/draft')),
      );
      await button(publish ? 'Опубликовать оформление' : 'Сохранить черновик').click();
      const response = await done;
      expect(response.status()).toBe(200);
      return response.json();
    };

    const header = page.getByRole('group', { name: 'Оформление шапки', exact: true });
    const open = async () => {
      await button('Структура').click();
      await page
        .locator('[data-editor-id=photos]')
        .getByRole('button', { name: /Настроить/ })
        .click();
    };
    const photo = (i: number) => page.getByRole('group', { name: 'Стиль фото ' + i, exact: true });
    await guest(true);
    await expect(visitor.locator('.brand-hero')).toHaveAttribute(
      'data-block-surface',
      'liquid-glass',
    );
    await expect(visitor.locator('.brand-editorial--carousel')).toHaveAttribute(
      'data-block-surface',
      'standard',
    );
    await stylePanel(page);
    await header.getByRole('button', { name: 'Обычное' }).click();
    await open();
    await page
      .getByRole('group', { name: 'Оформление', exact: true })
      .getByRole('button', { name: 'Liquid Glass' })
      .click();
    await expect(photo(1).getByRole('button', { name: 'Liquid Glass' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(photo(1).getByRole('button', { name: 'От блока' })).toBeDisabled();
    await photo(1).getByRole('button', { name: 'Обычное' }).click();
    const picker = page.getByRole('button', { name: /Библиотека фото 1,/ });
    await chooseStudioPhoto(page, picker, second);
    await expect(photo(1).getByRole('button', { name: 'Обычное' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await chooseStudioPhoto(page, picker, first);
    await page.getByLabel('Переместить фото 1 вперёд').click();
    await expect(photo(2).getByRole('button', { name: 'Обычное' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await button('Структура').click();
    await button('Отменить последнее действие').click();
    await open();
    await expect(photo(1).getByRole('button', { name: 'Обычное' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByLabel('Переместить фото 1 вперёд').click();
    await expect(photo(2).getByRole('button', { name: 'Обычное' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(preview.locator('.editorial-photo').nth(1)).toHaveAttribute(
      'data-photo-surface',
      'standard',
    );
    const saved = await write();
    expect(saved.draft.blocks.at(-1).content.images).toMatchObject([
      { media_id: second },
      { media_id: first, surface: 'standard' },
    ]);
    expect(saved.draft.phone_layout).toEqual(config.phone_layout);
    expect((await put(saved.revision, config)).status()).toBe(409);
    await page.reload();
    await open();
    await expect(photo(2).getByRole('button', { name: 'Обычное' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await guest(true);
    await write(true);
    await guest(false);
    // guest() returns focus to Studio. Keep the storefront visible during layout and capture.
    await visitor.bringToFront();
    for (const width of [1440, 390]) {
      await visitor.setViewportSize({ width, height: 844 });
      const gallery = visitor.locator('.brand-editorial--carousel');
      await gallery.scrollIntoViewIfNeeded();
      await expect(gallery).toHaveAttribute('data-block-surface', 'liquid-glass');
      await expect(gallery.locator('.editorial-photo').first()).toHaveCSS('outline-style', 'solid');
      await expect(gallery.locator('.editorial-photo').first()).toHaveCSS('overflow', 'hidden');
      await expect(gallery.locator('.editorial-photo').last()).toHaveCSS('outline-style', 'none');
      await expect(gallery.locator('img').first()).toHaveCSS('filter', 'none');
      await visitor.screenshot({ path: info.outputPath('mixed-' + width + '.png') });
    }
    await page.bringToFront();
    await photo(2).getByRole('button', { name: 'Сбросить' }).click();
    await expect(photo(2).getByRole('button', { name: 'Liquid Glass' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page
      .getByRole('group', { name: 'Оформление', exact: true })
      .getByRole('button', { name: 'Сбросить' })
      .click();
    await stylePanel(page);
    await header.getByRole('button', { name: 'Сбросить' }).click();
    const reset = await write();
    expect(reset.draft.header_surface).toBeUndefined();
    expect(reset.draft.blocks.at(-1).surface).toBeUndefined();
    expect(reset.draft.blocks.at(-1).content.images[1].surface).toBeUndefined();
    await guest(false);
    await write(true);
    await guest(true);
    expect((await put((await read()).revision, config)).status()).toBe(200);
  } finally {
    await visitor.close();
  }
});

test('look and custom section keep independent block and photo surfaces through publication', async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'surfaces');
  const { brand, headers, products } = await seedCatalog(request, owner, 1);
  const { media_id: photo } = await uploadFixture(
    request,
    owner.token,
    { purpose: 'brand_editorial_image', brand_id: brand.id },
    87,
  );
  const path = '/api/brands/' + brand.id + '/page';
  const initial = await (await request.get(path + '/manage', { headers })).json();
  const config = {
    ...initial.draft,
    schema_version: 3,
    phone_layout: { mode: 'separate', block_ids: ['panel', 'outfit', 'hero', 'products'] },
    blocks: [
      ...initial.draft.blocks,
      {
        id: 'outfit',
        type: 'shop-look',
        layout: 'look',
        content: { source: 'look' },
        look: {
          photo,
          ratio: '4:5',
          align: 'center',
          pins: [{ product_id: products[0].id, x: 0.5, y: 0.5 }],
        },
      },
      {
        id: 'panel',
        type: 'custom-section',
        layout: 'section',
        content: { source: 'custom' },
        custom: {
          ...emptySection(photo),
          parts: [{ id: 1, kind: 'heading', value: 'Новая серия' }],
        },
      },
    ],
  };
  const legacySave = (revision: number) =>
    request.put(path + '/draft', { headers, data: { revision, config } });
  const seed = await legacySave(initial.revision);
  expect(seed.status()).toBe(200);
  const baseline = await request.post(path + '/publish', {
    headers,
    data: { revision: (await seed.json()).revision },
  });
  expect(baseline.status()).toBe(200);
  await login(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio/brands/' + brand.id + '?tab=page');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const choice = (name: string, label: string) =>
    page
      .getByRole('group', { name, exact: true })
      .getByRole('button', { name: label, exact: true });
  const check = async (edit: boolean) => {
    for (const [id, label] of [
      ['outfit', 'Стиль фото образа'],
      ['panel', 'Стиль фото'],
    ]) {
      await button('Структура').click();
      await page
        .locator('[data-editor-id=' + id + ']')
        .getByRole('button', { name: /Настроить/ })
        .click();
      const glass = choice('Оформление', 'Liquid Glass');
      const standard = choice(label, 'Обычное');
      if (edit) {
        await glass.click();
        await standard.click();
      }
      await expect(glass).toHaveAttribute('aria-pressed', 'true');
      await expect(standard).toHaveAttribute('aria-pressed', 'true');
    }
  };
  await check(true);
  const write = async (publish = false) => {
    const response = page.waitForResponse((r) =>
      r.url().endsWith(path + (publish ? '/publish' : '/draft')),
    );
    await button(publish ? 'Опубликовать оформление' : 'Сохранить черновик').click();
    const result = await response;
    expect(result.status()).toBe(200);
    return result.json();
  };
  const saved = await write();
  expect(saved.draft.phone_layout).toEqual(config.phone_layout);
  expect((await legacySave(saved.revision)).status()).toBe(409);
  await page.reload();
  await check(false);
  const guest = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    const url = '/brands/' + brand.slug;
    const blocks = guest.locator(
      '[data-brand-block="shop-look"],[data-brand-block="custom-section"]',
    );
    await guest.goto(url);
    await expect(blocks).toHaveCount(2);
    await expect(guest.locator('[data-block-surface="liquid-glass"]')).toHaveCount(0);
    await page.bringToFront();
    await write(true);
    await guest.reload();
    for (const width of [1440, 390]) {
      await guest.setViewportSize({ width, height: 844 });
      await expect(blocks.first()).toHaveAttribute(
        'data-brand-block',
        width === 390 ? 'custom-section' : 'shop-look',
      );
      for (const block of [blocks.first(), blocks.nth(1)]) {
        await expect(block).toHaveAttribute('data-block-surface', 'liquid-glass');
      }
      await expect(guest.locator('.shop-look .shop-source')).toHaveAttribute(
        'data-photo-surface',
        'standard',
      );
      await expect(guest.locator('.local-section')).toHaveAttribute(
        'data-photo-surface',
        'standard',
      );
      await expect(guest.locator('.shop-look .look-pin')).toBeVisible();
      await expect(guest.locator('.local-copy h2')).toHaveText('Новая серия');
    }
  } finally {
    await guest.close();
  }
});
