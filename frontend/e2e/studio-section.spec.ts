import { expect, test } from '@playwright/test';
import { account, login, noOverflow, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { addStudioBlock, chooseStudioPhoto } from './studio-fixtures';

test.use({ hasTouch: true });
test('photo order and custom section stay in the draft until publication', async ({
  page,
  browser,
  browserName,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const guest = await browser.newPage({ baseURL });
  try {
    const owner = await account(api, 'custom');
    const { brand, headers, products } = await seedCatalog(api, owner, 1);
    const endpoint = '/api/brands/' + brand.id + '/page';
    const read = async () => (await api.get(endpoint + '/manage', { headers })).json();
    const state = await read();
    const images: { media_id: number; alt: string; ratio: string }[] = [];
    for (const alt of ['Север', 'Юг']) {
      const { media_id } = await uploadFixture(
        api,
        owner.token,
        { purpose: 'brand_editorial_image', brand_id: brand.id },
        50 + images.length * 40,
      );
      images.push({ media_id, alt, ratio: 'wide' });
    }
    const grid = {
      id: 'pair',
      type: 'editorial-grid',
      layout: 'diptych',
      content: { source: 'editorial', images },
    };
    const selection = {
      id: 'selection',
      type: 'collection',
      layout: 'grid',
      content: { source: 'brand_selection', title: 'Выбор марки', product_ids: [products[0].id] },
    };
    const config = {
      ...state.draft,
      schema_version: 3,
      blocks: [grid, ...state.draft.blocks, selection],
    };
    expect(
      (
        await api.put(endpoint + '/draft', { headers, data: { revision: state.revision, config } })
      ).status(),
    ).toBe(200);
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    const first = preview.locator('[data-block-id=pair] img').first();
    await expect(first).toHaveAttribute('alt', 'Север');
    await page.getByRole('button', { name: 'Переместить фото 2 назад' }).click();
    await expect(first).toHaveAttribute('alt', 'Юг');
    const undo = page.getByRole('button', { name: 'Отменить последнее действие' });
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(first).toHaveAttribute('alt', 'Север');
    const handle = page.locator('.studio-photo-handles button');
    async function drag(cancel = false, handles = handle) {
      await expect(handles.first()).toBeVisible();
      const a = (await handles.first().boundingBox())!;
      const b = (await handles.nth(1).boundingBox())!;
      await page.mouse.move(a.x + 20, a.y + 20);
      await page.mouse.down();
      await page.mouse.move(b.x + 25, b.y + 25, { steps: 8 });
      await expect(page.locator('.studio-photo-handles output')).toBeVisible();
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    }
    await drag(true);
    await expect(first).toHaveAttribute('alt', 'Север');
    await drag();
    await expect(first).toHaveAttribute('alt', 'Юг');
    await undo.click();
    await expect(first).toHaveAttribute('alt', 'Север');
    await addStudioBlock(page, 'custom-section');
    await chooseStudioPhoto(
      page,
      page.getByRole('button', { name: /^(Добавить|Заменить) фото$/ }),
      images[0].media_id,
    );
    await page.getByLabel('Добавить элемент').selectOption('heading');
    await page.getByLabel('Заголовок', { exact: true }).fill('Новая серия');
    await page.getByLabel('Добавить элемент').selectOption('button');
    await page.getByLabel('Добавить элемент').selectOption('product');
    const section = preview.locator('[data-brand-block="custom-section"]');
    await expect(section.locator('h2')).toHaveText('Новая серия');
    for (const layout of ['50/50', 'Во всю ширину', 'Три колонки']) {
      await page.getByLabel('Макет', { exact: true }).selectOption(layout);
    }
    for (let i = 1; i <= 3; i++) await page.getByLabel('Текст колонки ' + i).fill('Номер ' + i);
    await page.getByLabel('Порядок на телефоне').selectOption('312');
    await page.getByLabel('Макет', { exact: true }).selectOption('70/30');
    await expect(section.locator('h2')).toHaveText('Новая серия');
    await page
      .locator('[data-editor-block=editorial-grid]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await page.setViewportSize({ width: 390, height: 900 });
    const open = page.getByRole('button', { name: 'Открыть предпросмотр' });
    const back = page.getByRole('button', { name: 'К редактированию' });
    async function openPhoneCanvas() {
      // The breakpoint can settle after setViewportSize. Device selection alone
      // does not open the canvas when the structure tab is still active.
      await expect(open.or(back)).toBeVisible();
      if (await open.isVisible()) await open.tap();
      await expect(back).toBeVisible();
      await page.getByRole('button', { name: 'Телефон', exact: true }).tap();
      await expect(page.locator('iframe[title="Предпросмотр витрины"]')).toBeVisible();
    }
    await openPhoneCanvas();
    await first.scrollIntoViewIfNeeded();
    await expect(handle.first()).toBeVisible();
    await expect(handle.nth(1)).toBeVisible();
    // Playwright's touchscreen API only exposes tap. Use native engine input for swipes.
    type Touch = {
      type: 'touchStart' | 'touchMove' | 'touchEnd';
      touchPoints: { x: number; y: number; id: number }[];
    };
    type WKPage = {
      _connection: {
        toImpl: (page: unknown) => {
          delegate: {
            _pageProxySession: { send: (method: string, event: Touch) => Promise<unknown> };
          };
        };
      };
    };
    async function swipe(x: number, y: number, toX: number, toY: number, reorder = false) {
      const chromium = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
      const wk =
        browserName === 'webkit'
          ? (page as unknown as WKPage)._connection.toImpl(page).delegate._pageProxySession
          : null;
      for (let i = 0; i <= 9; i++) {
        const ratio = Math.min(1, i / 8);
        const event: Touch = {
          type: i === 0 ? 'touchStart' : i === 9 ? 'touchEnd' : 'touchMove',
          touchPoints: [
            { x: Math.round(x + (toX - x) * ratio), y: Math.round(y + (toY - y) * ratio), id: 1 },
          ],
        };
        if (chromium)
          await chromium.send(
            'Input.dispatchTouchEvent',
            i === 9 ? { type: 'touchEnd', touchPoints: [] } : event,
          );
        else if (wk) await wk.send('Input.dispatchTouchEvent', event);
        if (i === 8 && reorder)
          await expect(page.locator('.studio-photo-handles output')).toBeVisible();
      }
      await chromium?.detach();
    }
    if (browserName === 'chromium' || browserName === 'webkit') {
      const a = (await handle.first().boundingBox())!;
      const b = (await handle.nth(1).boundingBox())!;
      await swipe(a.x + 20, a.y + 20, b.x + 23, b.y + 23, true);
      await expect(first).toHaveAttribute('alt', 'Юг');
      const box = (await first.boundingBox())!;
      const scroll = () => first.evaluate((node) => node.ownerDocument.scrollingElement!.scrollTop);
      const before = await scroll();
      const x = box.x + box.width * 0.7,
        y = box.y + box.height * 0.8;
      await swipe(x, y, x, y - 80);
      await expect.poll(scroll).toBeGreaterThan(before);
    } else await drag();

    await expect(first).toHaveAttribute('alt', 'Юг');
    await noOverflow(page);
    await back.tap();
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    await page.reload();
    await expect(first).toHaveAttribute('alt', 'Юг');
    await expect(section.locator('h2')).toHaveText('Новая серия');
    const saved = await read();
    expect(saved.published).toBeNull();
    expect(saved.draft.blocks[0].content.images).toEqual([...images].reverse());
    await guest.goto('/brands/' + brand.slug);
    await expect(guest.locator('[data-brand-block=products]')).toBeVisible();
    await expect(guest.locator('[data-brand-block=custom-section]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
    await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();
    expect((await read()).published).toEqual(saved.draft);
    for (const width of [390, 1440]) {
      await guest.setViewportSize({ width, height: 900 });
      await guest.reload();
      await expect(guest.locator('[data-brand-block=custom-section] h2')).toHaveText('Новая серия');
      await expect(
        guest.locator('[data-brand-block=custom-section] .local-picture img'),
      ).toBeVisible();
      await expect(guest.locator('[data-brand-block=custom-section] .product-tile h3')).toHaveText(
        products[0].name,
      );
      await expect(
        guest.locator('[data-brand-block=custom-section] .local-copy > a'),
      ).toHaveAttribute('href', '/catalog?brand_id=' + brand.id);
      await expect(guest.locator('[data-block-id=pair] img').first()).toHaveAttribute('alt', 'Юг');
      await expect(guest.locator('[data-block-id=selection] .product-tile h3')).toHaveText(
        products[0].name,
      );
      await noOverflow(guest);
    }
    await page
      .locator('[data-editor-block="custom-section"]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await page.getByLabel('Макет', { exact: true }).selectOption('Три колонки');
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.locator('[data-brand-block=custom-section] h2')).toHaveText('Новая серия');
    await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
    await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();
    await guest.reload();
    for (const width of [1440, 390]) {
      await guest.setViewportSize({ width, height: 900 });
      await expect(guest.locator('[data-brand-block=custom-section] [data-slot] p')).toHaveText(
        (width === 390 ? [3, 1, 2] : [1, 2, 3]).map((i) => 'Номер ' + i),
      );
      await expect(guest.locator('[data-block-id=selection] .product-tile h3')).toHaveText(
        products[0].name,
      );
      await noOverflow(guest);
    }
    // Put each target first so both handles are in view, including on a phone.
    for (const columns of [false, true]) {
      const current = await read();
      // The curated selection independently requires its product to stay published.
      const blocks = current.draft.blocks.filter(
        (block: { type: string }) => !columns || block.type !== 'collection',
      );
      const custom = blocks.find((block: { type: string }) => block.type === 'custom-section');
      const target = columns
        ? {
            ...custom,
            custom: {
              ...custom.custom,
              phoneOrder: '123',
              slots: custom.custom.slots.map((slot: { id: number }, i: number) => ({
                ...slot,
                image: i < 2,
                photo: images[i]?.media_id,
              })),
            },
          }
        : {
            ...grid,
            id: 'rail',
            type: 'horizontal-gallery',
            layout: 'carousel',
            content: { ...grid.content, size: 'compact' },
          };
      const next = [target, ...blocks.filter((block: { id: string }) => block.id !== target.id)];
      const response = await api.put(endpoint + '/draft', {
        headers,
        data: { revision: current.revision, config: { ...current.draft, blocks: next } },
      });
      expect(response.ok()).toBe(true);
      await page.reload();
      if (columns) {
        expect(
          (
            await api.post('/api/products/' + products[0].id + '/unpublish', { headers, data: {} })
          ).ok(),
        ).toBe(true);
      }
      const storefront = async () =>
        (await (await guest.request.get('/api/brands/' + brand.slug)).json()).page;
      let published = await storefront();
      const buttons = page.locator('.studio-photo-handles button[data-block="' + target.id + '"]');
      const saveOrder = async (reversed: boolean) => {
        await page.getByRole('button', { name: 'Сохранить черновик' }).click();
        await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
        await page.reload();
        await expect(buttons.first()).toBeVisible();
        const draft = (await read()).draft;
        expect(draft.blocks.map((block: { id: string }) => block.id)).toEqual(
          next.map((block) => block.id),
        );
        const top = draft.blocks[0];
        const ordered = reversed ? [...images].reverse() : images;
        if (columns)
          expect(top.custom.slots.slice(0, 2).map((slot: { photo: number }) => slot.photo)).toEqual(
            ordered.map((image) => image.media_id),
          );
        else expect(top.content.images).toEqual(ordered);
        expect(draft.blocks.slice(1)).toEqual(next.slice(1));
        expect(await storefront()).toEqual(published);
        await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
        await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();
        published = await storefront();
        const visible = structuredClone(top);
        if (columns) {
          expect(top.custom.parts).toEqual(custom.custom.parts);
          expect(top.custom.photo).toBe(images[0].media_id);
          delete visible.custom.photo;
        }
        expect(published.blocks[0]).toEqual(visible);
      };
      for (const width of [1440, 390]) {
        for (const touch of [false, true]) {
          if (width === 390) {
            await page.setViewportSize({ width, height: 900 });
            await openPhoneCanvas();
          }
          await expect(buttons.first()).toBeVisible();
          await expect(buttons.nth(1)).toBeVisible();
          if (touch) {
            const a = (await buttons.first().boundingBox())!;
            const b = (await buttons.nth(1).boundingBox())!;
            await swipe(a.x + 20, a.y + 20, b.x + 23, b.y + 23, true);
          } else await drag(false, buttons);
          if (width === 390) {
            await back.tap();
            await page.setViewportSize({ width: 1440, height: 940 });
          }
          await saveOrder(!touch);
        }
      }
    }
    await page
      .locator('[data-editor-block="custom-section"]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await page.getByLabel('Макет', { exact: true }).selectOption('70/30');
    await expect(page.getByLabel('Вещь бренда').locator('option:checked')).toHaveText(
      'Товар недоступен',
    );
    await page.getByRole('button', { name: 'Удалить: Карточка товара' }).click();
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    expect(
      (await read()).draft.blocks[0].custom.parts.some(
        (part: { kind: string }) => part.kind === 'product',
      ),
    ).toBe(false);
  } finally {
    await guest.close();
    await api.dispose();
  }
});
