import { addStudioBlock, openStudioBlockActions, stylePanel } from './studio-fixtures';
import { expect, test } from '@playwright/test';
import {
  account,
  expectIdentity,
  login,
  noOverflow,
  requireMVP,
  seedCatalog,
} from './mvp-fixtures';
import { uploadFixture } from './media-fixture';

test('owner edits and previews a brand page, publishes a snapshot, and handles revision conflicts', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'page');
    const { brand, products } = await seedCatalog(api, owner, 1);
    await uploadFixture(api, owner.token, { purpose: 'brand_banner', brand_id: brand.id }, 70);
    const publicPath = '/brands/' + brand.slug;
    const studioPath = '/studio/brands/' + brand.id + '?tab=page';
    const endpoint = '/api/brands/' + brand.id + '/page';
    const getPublic = async () => (await api.get('/api' + publicPath)).json();
    await page.goto(publicPath);
    await expect(page.locator('[data-brand-block]')).toHaveCount(3);
    await expect(page.locator('.brand-hero--full-width')).toBeVisible();
    await expect(page.getByRole('heading', { name: products[0].name })).toBeVisible();
    expect(await getPublic()).not.toHaveProperty('page');

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(studioPath);
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Студия бренда ' + brand.name, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Холст' })).toBeHidden();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByRole('combobox', { name: 'Композиция блока «Обложка»' }).selectOption('split');
    const productsRow = page.locator('[data-editor-block=products]');
    const contactsRow = page.locator('[data-editor-block=contacts]');
    await openStudioBlockActions(productsRow);
    const moveProducts = page.getByRole('button', { name: /Переместить блок .*Товары.*выше/ });
    await moveProducts.focus();
    await expect(moveProducts).toBeFocused();
    await page.keyboard.press('Enter');
    await openStudioBlockActions(contactsRow);
    await page.getByRole('button', { name: /Удалить блок .*Контакты/ }).click();
    await addStudioBlock(page, 'contacts');
    await openStudioBlockActions(contactsRow);
    await page.getByRole('button', { name: /Удалить блок .*Контакты/ }).click();
    await stylePanel(page);
    const backgroundPicker = page.getByLabel('Выбрать цвет «Фон»', { exact: true });
    const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    await backgroundPicker.fill('#8a604c');
    await expect(page.getByRole('textbox', { name: 'Фон', exact: true })).toHaveValue('#8a604c');
    await expect(preview.locator('[data-brand-block="hero"]')).toHaveCSS(
      'background-color',
      'rgb(138, 96, 76)',
    );
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#151515cf');
    await expect(backgroundPicker).toHaveValue('#151515');
    await page.getByRole('textbox', { name: 'Текст', exact: true }).fill('#ffffff');
    await expect(preview.locator('[data-brand-block="hero"]')).toHaveClass(/brand-hero--split/);
    await expect(preview.locator('[data-brand-block="story"][data-layout="split"]')).toBeVisible();
    await expect(preview.locator('[data-brand-block]').nth(1)).toHaveAttribute(
      'data-brand-block',
      'products',
    );
    await page.getByRole('link', { name: 'Вернуться в кабинет', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Остались несохранённые изменения' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('textbox', { name: 'Фон', exact: true })).toHaveValue('#151515cf');

    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    expect(await getPublic()).not.toHaveProperty('page');
    await page.reload();
    await stylePanel(page);
    await expect(page.getByRole('textbox', { name: 'Фон', exact: true })).toHaveValue('#151515cf');
    await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
    await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    expect((await getPublic()).page.appearance.background_color).toBe('#151515cf');

    const loaded = await (await api.get(endpoint + '/manage', { headers: owner.headers })).json();
    await backgroundPicker.fill('#d9d9d9');
    const raced = await api.put(endpoint + '/draft', {
      headers: owner.headers,
      data: {
        revision: loaded.revision,
        config: {
          ...loaded.draft,
          appearance: { ...loaded.draft.appearance, background_color: '#aaa' },
        },
      },
    });
    expect(raced.status()).toBe(200);
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await expect(
      page.getByText('Оформление изменилось в другой сессии.', { exact: false }).first(),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Фон', exact: true })).toHaveValue('#d9d9d9');
    expect((await getPublic()).page.appearance.background_color).toBe('#151515cf');
    await page.getByRole('button', { name: 'Загрузить актуальный черновик' }).click();
    await page.getByRole('button', { name: 'Продолжить без сохранения' }).click();
    await expect(page.getByRole('textbox', { name: 'Фон', exact: true })).toHaveValue('#aaa');
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#151515cf');
    await noOverflow(page);
    await page.screenshot({ path: testInfo.outputPath('builder-desktop.png'), fullPage: true });

    for (const width of [834, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page);
      if (width < 761) {
        const open = page.getByRole('button', { name: 'Холст' });
        if (await open.isVisible()) await open.click();
        await page.getByRole('button', { name: 'Телефон', exact: true }).click();
        await expect(page.locator('.brand-builder__frame')).toHaveClass(/--mobile/);
        await expect(preview.locator('[data-brand-block="hero"]')).toBeVisible();
        await noOverflow(page);
        if (width === 390)
          await page.screenshot({
            path: testInfo.outputPath('builder-mobile-preview.png'),
            fullPage: true,
          });
        await page.getByRole('button', { name: 'Настройки' }).click();
        if (width === 390)
          await page.screenshot({
            path: testInfo.outputPath('builder-mobile-editor.png'),
            fullPage: true,
          });
      }
    }
    await page.locator('header').getByRole('link', { name: 'SREZ — главная' }).click();
    await page.getByRole('button', { name: 'Продолжить без сохранения' }).click();
    await expect(page).toHaveURL(baseURL + '/');
    await expectIdentity(page, owner.username);

    for (const width of [1440, 834, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, title, filename] of [
        [publicPath, brand.name, 'brand'],
        ['/wishlists', 'Мои вишлисты', 'wishlists'],
        ['/wishlists/new', 'Новый вишлист', 'new-wishlist'],
        ['/favorites', 'Избранное', 'favorites'],
        ['/orders', 'Мои заказы', 'orders'],
      ]) {
        await page.goto(path);
        // Public content can render before session restoration completes.
        // Finish it before the next navigation to an authenticated page.
        if (path === publicPath) await expectIdentity(page, owner.username);
        await expect(
          page.getByRole('heading', { level: 1, name: title, exact: true }),
        ).toBeVisible();
        await noOverflow(page);
        if (path === publicPath) {
          await expect(page.locator('[data-brand-block="hero"]')).toHaveClass(/brand-hero--split/);
          await expect(page.locator('[data-brand-block]').nth(1)).toHaveAttribute(
            'data-brand-block',
            'products',
          );
          await expect(page.locator('header')).not.toHaveAttribute('style', /--brand-/);
        } else {
          await expect(page.locator('main .page-heading .eyebrow')).toHaveCount(0);
          if (path === '/orders')
            await expect(
              page.getByRole('heading', { name: 'Мои заказы', exact: true }),
            ).toBeVisible();
        }
        if (width === 390 || width === 1440) {
          await page.screenshot({
            path: testInfo.outputPath(`${filename}-${width}.png`),
            fullPage: true,
          });
        }
      }
    }
  } finally {
    await api.dispose();
  }
});

test('curated products follow the published snapshot and current public catalog', async ({
  page,
  browser,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const visitor = await browser.newPage({ baseURL });
  try {
    const owner = await account(api, 'selection');
    const { brand, products, headers } = await seedCatalog(api, owner, 3);
    const [a, b, c] = products;
    const other = await seedCatalog(api, await account(api, 'other'), 1);
    const endpoint = '/api/brands/' + brand.id + '/page';
    const path = '/brands/' + brand.slug;
    const selection = '[data-brand-block="collection"]';
    const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]').locator(selection);
    const published = visitor.locator(selection);
    const snapshot = async () =>
      (await (await api.get('/api' + path)).json()).page?.blocks.find(
        (block: { type: string }) => block.type === 'collection',
      );
    async function save() {
      await page.getByRole('button', { name: 'Сохранить черновик' }).click();
      await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    }
    async function publish() {
      await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
      await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    }
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Студия бренда ' + brand.name, exact: true }),
    ).toBeVisible();
    await addStudioBlock(page, 'collection');
    await expect(preview.getByText(/Выберите до трёх/)).toBeVisible();
    await page.getByLabel('Заголовок подборки').fill('Выбор марки');
    for (const item of products)
      await page.getByLabel('Добавить товар', { exact: true }).selectOption(String(item.id));
    await page.getByRole('button', { name: 'Товар 2 выше' }).click();
    const names = [b.name, a.name, c.name];
    await expect(preview.locator('h3')).toHaveText(names);
    await expect(page.locator('[data-editor-block]').nth(1)).toHaveAttribute(
      'data-editor-block',
      'collection',
    );
    await openStudioBlockActions(page.locator('[data-editor-block=collection]'));
    await page.getByRole('button', { name: /Переместить блок .*Подборка товаров.*выше/ }).click();
    await save();
    await page.reload();
    await expect(preview.locator('h3')).toHaveText(names);
    const { draft, revision } = await (await api.get(endpoint + '/manage', { headers })).json();
    const index = draft.blocks.findIndex((block: { type: string }) => block.type === 'collection');
    expect(index).toBe(0);
    expect(
      (
        await api.put(endpoint + '/draft', {
          headers,
          data: { revision: revision - 1, config: draft },
        })
      ).status(),
    ).toBe(409);
    expect(draft.blocks[index].content).toEqual({
      source: 'brand_selection',
      title: 'Выбор марки',
      product_ids: [b.id, a.id, c.id],
    });
    for (const ids of [
      [a.id, a.id],
      [0],
      [other.products[0].id],
      [a.id, b.id, c.id, other.products[0].id],
    ]) {
      const config = structuredClone(draft);
      config.blocks[index].content.product_ids = ids;
      expect(
        (await api.put(endpoint + '/draft', { headers, data: { revision, config } })).status(),
      ).toBe(400);
    }
    expect(await snapshot()).toBeUndefined();
    await visitor.goto(path);
    await expect(visitor.locator('[data-brand-block=products] h3').first()).toBeVisible();
    await expect(published).toHaveCount(0);
    // Product visibility can change after the editor saved the draft.
    expect(
      (await api.post('/api/products/' + a.id + '/hide', { headers, data: {} })).status(),
    ).toBe(200);
    expect((await api.post(endpoint + '/publish', { headers, data: { revision } })).status()).toBe(
      400,
    );
    expect(await snapshot()).toBeUndefined();
    expect(
      (await api.post('/api/products/' + a.id + '/publish', { headers, data: {} })).status(),
    ).toBe(200);
    await publish();
    expect(await snapshot()).toEqual(draft.blocks[index]);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 390) {
        const open = page.getByRole('button', { name: 'Холст' });
        if (await open.isVisible()) await open.click();
        await page.getByRole('button', { name: 'Телефон', exact: true }).click();
      }
      await expect(preview).toBeVisible();
      await expect(preview.locator('h3')).toHaveText(names);
      await noOverflow(page);
      if (width === 390) await page.getByRole('button', { name: 'Настройки' }).click();
      await visitor.setViewportSize({ width, height: 900 });
      await visitor.reload();
      await expect(published.locator('h2')).toHaveText('Выбор марки');
      await expect(published.locator('h3')).toHaveText(names);
      await noOverflow(visitor);
    }
    await openStudioBlockActions(page.locator('[data-editor-block=collection]'));
    await page.getByRole('button', { name: /Удалить блок .*Подборка товаров/ }).click();
    await save();
    expect(await snapshot()).toEqual(draft.blocks[index]);
    await visitor.reload();
    await expect(published.locator('h3')).toHaveText(names);
    for (const item of products) {
      expect(
        (await api.post('/api/products/' + item.id + '/hide', { headers, data: {} })).status(),
      ).toBe(200);
      await visitor.reload();
      if (item === a) await expect(published.locator('h3')).toHaveText([b.name, c.name]);
    }
    await expect(visitor.locator('[data-brand-block=products]')).toBeVisible();
    await expect(published).toHaveCount(0);
    expect(
      (await api.post('/api/products/' + a.id + '/publish', { headers, data: {} })).status(),
    ).toBe(200);
    await visitor.reload();
    await expect(published.locator('h3')).toHaveText([a.name]);
    await publish();
    expect(await snapshot()).toBeUndefined();
    await visitor.reload();
    await expect(visitor.locator('[data-brand-block=products]')).toBeVisible();
    await expect(published).toHaveCount(0);
  } finally {
    await visitor.close();
    await api.dispose();
  }
});

test('collection rollout keeps the editor readable with writes disabled', async ({
  page,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'rollout');
    const { brand } = await seedCatalog(api, owner, 1);
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    let existing = false;
    await page.route('**/api/brands/' + brand.id + '/page/manage', async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      state.collection_writes_enabled = false;
      state.max_write_version = 3;
      if (existing) {
        state.revision = 1;
        state.draft.schema_version = 2;
        state.draft.blocks.push({
          type: 'collection',
          id: 'selection',
          layout: 'grid',
          content: { source: 'brand_selection', title: 'Выбор марки' },
        });
      }
      await route.fulfill({ response, json: state });
    });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await page.getByRole('button', { name: 'Добавить блок', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Добавить: Текст', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Добавить: Подборка товаров' })).toHaveCount(0);
    existing = true;
    await page.reload();
    await expect(page.locator('[data-editor-block=collection]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Опубликовать оформление' })).toBeDisabled();
    await stylePanel(page);
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#eceae4');
    await expect(page.getByRole('button', { name: 'Сохранить черновик' })).toBeDisabled();
  } finally {
    await api.dispose();
  }
});
