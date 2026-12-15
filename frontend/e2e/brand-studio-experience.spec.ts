import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { account, login, noOverflow, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import {
  chooseStudioPhoto,
  openStudioBlockActions,
  propertyPanel,
  stylePanel,
} from './studio-fixtures';

test('Studio designer workflow, bounded library and 20-block workspace', async ({
  page,
  browser,
  playwright,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const guest = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const owner = await account(api, 'studio');
    const { brand, headers } = await seedCatalog(api, owner, 1);
    const endpoint = `/api/brands/${brand.id}/page`;
    const publicRoute = '/brands/' + brand.slug;
    const photoIDs: number[] = [];
    for (let i = 0; i < 26; i++) {
      const photo = await uploadFixture(
        api,
        owner.token,
        { purpose: 'brand_editorial_image', brand_id: brand.id },
        10 + i * 8,
      );
      photoIDs.push(photo.media_id);
    }
    const getDraft = async () => await (await api.get(endpoint + '/manage', { headers })).json();
    const getPublished = async () =>
      (await (await guest.request.get(baseURL + '/api' + publicRoute)).json()).page;
    const initial = await getDraft();
    const products = initial.draft.blocks.find(
      (block: { type: string }) => block.type === 'products',
    );
    const hero = {
      id: 'hero',
      type: 'hero',
      layout: 'full-width',
      content: { source: 'campaign', size: 'large' },
      campaign: { heading: 'brand', desktop_media_id: photoIDs[0] },
    };
    const photoText = {
      id: 'feature',
      type: 'photo-text',
      layout: 'photo-left',
      content: {
        source: 'editorial',
        title: 'Редакционная съёмка',
        text: 'Композиция из альбома',
        images: [{ media_id: photoIDs[0], ratio: 'landscape' }],
      },
    };
    const v4 = { ...initial.draft, schema_version: 4, blocks: [hero, photoText, products] };
    const seeded = await api.put(endpoint + '/draft', {
      headers,
      data: { revision: initial.revision, config: v4 },
    });
    expect(seeded.status()).toBe(200);
    expect(
      (
        await api.post(endpoint + '/publish', {
          headers,
          data: { revision: (await seeded.json()).revision },
        })
      ).status(),
    ).toBe(200);
    const baseline = await getPublished();
    await guest.goto(baseURL + publicRoute);
    await expect(guest.locator('.product-tile')).toHaveCount(1);
    await expect(guest.locator('.brand-page-content .follow-action button')).toBeVisible();
    const originalDom = await guest.locator('.brand-page-content').innerText();

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/studio/brands/${brand.id}?tab=page`);
    const iframe = page.locator('iframe[title="Предпросмотр витрины"]');
    const canvas = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    const outline = page.getByRole('complementary', { name: 'Структура страницы' });
    const props = propertyPanel(page);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    async function canvasPoint(selector: string) {
      await iframe.scrollIntoViewIfNeeded();
      const measure = () =>
        iframe.evaluate((node: HTMLIFrameElement, selector) => {
          const inner = node.contentDocument!;
          const target = inner.querySelector(selector)!;
          const bounds = target.getBoundingClientRect();
          const center = bounds.top + bounds.height / 2;
          const scrolling = inner.scrollingElement!;
          scrolling.scrollTo({
            top: scrolling.scrollTop + center - node.offsetHeight / 2,
            behavior: 'instant',
          });
          const box = target.getBoundingClientRect();
          const slot = node.getBoundingClientRect();
          const scale = slot.width / node.offsetWidth;
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const point = { x: slot.left + x * scale, y: slot.top + y * scale };
          const top = node.ownerDocument.elementFromPoint(point.x, point.y);
          const withinCanvas = top === node || top?.classList.contains('studio-frame-hit-layer');
          return withinCanvas && target.contains(inner.elementFromPoint(x, y)) ? point : null;
        }, selector);
      await expect.poll(measure).not.toBeNull();
      return (await measure())!;
    }
    const feature = canvas.locator('[data-block-id="feature"]');
    const featureHeading = feature.getByRole('heading', { name: 'Редакционная съёмка' });
    await expect(featureHeading).toBeVisible();
    const featureRow = outline.locator('[data-editor-id=feature]');
    await iframe.scrollIntoViewIfNeeded();
    const canvasBounds = (await iframe.boundingBox())!;
    await page.mouse.move(
      canvasBounds.x + canvasBounds.width / 2,
      canvasBounds.y + canvasBounds.height / 2,
    );
    await page.mouse.wheel(0, 256);
    await expect
      .poll(() => iframe.evaluate((node: HTMLIFrameElement) => node.contentWindow!.scrollY))
      .toBeGreaterThan(0);
    const headingPoint = await canvasPoint('[data-block-id="feature"] h2');
    await page.mouse.click(headingPoint.x, headingPoint.y);
    await expect(featureRow).toHaveAttribute('data-active', 'true');
    await expect(props.getByRole('heading', { name: 'Фото и текст' })).toBeVisible();
    await props.getByRole('radio', { name: 'Фото справа' }).check();
    await expect(feature).toHaveAttribute('data-layout', 'photo-right');

    const launcher = props.getByRole('button', { name: /^Библиотека фото 1,/ });
    const failedID = photoIDs.at(-1)!;
    await page.route(
      (url) =>
        url.pathname === `/api/media/assets/${failedID}/content` &&
        url.searchParams.get('width') === '480',
      (route) => route.fulfill({ status: 404, json: { error: 'fixture image unavailable' } }),
      { times: 1 },
    );
    await launcher.click();
    const library = page.getByRole('dialog', { name: 'Медиабиблиотека' });
    await expect(library.getByText(/26 фото/)).toBeVisible();
    await expect(library.locator('.studio-media-tile')).toHaveCount(2);
    await library.getByRole('button', { name: 'Предыдущая страница фотографий' }).click();
    await library.getByRole('button', { name: 'Предыдущая страница фотографий' }).click();
    await expect(library.locator('.studio-media-tile')).toHaveCount(12);
    const tile = library.locator(`[data-media-id="${failedID}"]`);
    await expect(tile.getByText('Фото недоступно', { exact: true })).toBeVisible();
    await library.getByRole('button', { name: 'Обновить миниатюры' }).click();
    await expect(tile.locator('img')).toBeVisible();
    await page.screenshot({ path: info.outputPath('studio-media-library.png') });
    await library.locator('button[data-media-id]').first().click();
    await library.getByRole('button', { name: 'Отмена', exact: true }).click();
    await expect(launcher).toBeFocused();
    await expect(launcher).toHaveAttribute('data-current-media-id', String(photoIDs[0]));
    await chooseStudioPhoto(page, launcher, photoIDs.at(-1)!);
    await expect(launcher).toBeFocused();
    expect(
      (
        await guest.request.get(baseURL + '/api/media/assets/' + photoIDs.at(-1) + '/content')
      ).status(),
    ).toBe(404);

    const cropGroup = props.getByRole('group', { name: 'Кадрирование', exact: true });
    await cropGroup.getByRole('button', { name: 'Кадрировать на холсте' }).click();
    const photo = feature.locator('[data-studio-cropping] img');
    await expect(photo).toBeVisible();
    await expect
      .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    const { x: centerX, y: centerY } = await canvasPoint(
      '[data-block-id="feature"] [data-studio-cropping] img',
    );
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX, centerY + 24, { steps: 6 });
    await page.mouse.up();
    await expect(photo).not.toHaveCSS('object-position', '50% 50%');
    await page.screenshot({ path: info.outputPath('studio-crop.png') });
    await button('Готово').click();
    const verticalCrop = cropGroup.getByRole('slider', { name: 'По вертикали' });
    await verticalCrop.focus();
    await expect
      .poll(() =>
        iframe.evaluate((node: HTMLIFrameElement) => {
          const surface = node.closest('.studio-canvas__surface')!;
          return Math.abs(
            surface.getBoundingClientRect().height - node.getBoundingClientRect().height,
          );
        }),
      )
      .toBeLessThan(2);
    const positionBeforeKey = await verticalCrop.inputValue();
    const canvasScroll = () =>
      iframe.evaluate(
        (node: HTMLIFrameElement) => node.contentDocument!.scrollingElement!.scrollTop,
      );
    const before = await canvasScroll();
    await verticalCrop.press(positionBeforeKey === '1' ? 'ArrowLeft' : 'ArrowRight');
    await expect(verticalCrop).not.toHaveValue(positionBeforeKey);
    expect(Math.abs((await canvasScroll()) - before)).toBeLessThan(5);

    await button('Добавить блок').click();
    await expect(page.getByRole('dialog', { name: 'Библиотека блоков' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('studio-block-library.png') });
    await page.getByRole('button', { name: 'Добавить: Текст', exact: true }).click();
    await props.getByLabel('Заголовок', { exact: true }).fill('Новый редакционный блок');
    await props.getByLabel('Текст', { exact: true }).fill('Проверка рабочего процесса.');
    const rows = outline.locator('.studio-outline > li');
    const original = await rows
      .filter({ hasText: 'Новый редакционный блок' })
      .getAttribute('data-editor-id');
    await props.getByRole('button', { name: 'Дублировать блок' }).click();
    await expect(rows.filter({ hasText: 'Новый редакционный блок' })).toHaveCount(2);
    const copy = await rows
      .filter({ hasText: 'Новый редакционный блок' })
      .last()
      .getAttribute('data-editor-id');
    expect(copy).not.toBe(original);
    await props.getByLabel('Позиция блока').selectOption('0');
    await expect(rows.first()).toHaveAttribute('data-editor-id', copy!);
    await rows.first().locator('[draggable=true]').dragTo(rows.nth(2));
    await expect(rows.nth(2)).toHaveAttribute('data-editor-id', copy!);
    await openStudioBlockActions(rows.nth(2));
    await rows
      .nth(2)
      .getByRole('button', { name: /Переместить блок .*выше/ })
      .press('Enter');
    await expect(rows.nth(1)).toHaveAttribute('data-editor-id', copy!);
    await expect(rows.filter({ hasText: 'Новый редакционный блок' })).toHaveCount(2);

    await stylePanel(page);
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#dfd7c9');
    await page.getByRole('combobox', { name: 'Пресет типографики' }).selectOption('classic');
    await page.screenshot({ path: info.outputPath('studio-workspace.png') });
    await button('На весь экран').click();
    const viewer = page.getByRole('dialog', { name: 'Предпросмотр витрины', exact: true });
    await expect(viewer).toBeVisible();
    await expect(iframe).toHaveAttribute('sandbox', 'allow-same-origin');
    await expect(canvas.locator('[data-preview-selected]')).toHaveCount(0);
    await expect(canvas.locator('.brand-page-content')).toHaveAttribute(
      'data-typography',
      'classic',
    );
    async function checkTileActions(size: number, inset: number) {
      const tile = canvas.locator('.product-tile').first();
      for (const [selector, side] of [
        ['.product-tile__favorite', 'right'],
        ['.wishlist-save--compact', 'left'],
      ] as const) {
        const action = tile.locator(selector);
        await expect(action).toBeDisabled();
        await expect(action).toHaveCSS('width', size + 'px');
        await expect(action).toHaveCSS('height', size + 'px');
        await expect(action).toHaveCSS('top', inset + 'px');
        await expect(action).toHaveCSS(side, inset + 'px');
        await expect(action).toHaveCSS('opacity', '1');
      }
    }
    await expect(iframe).toHaveCSS('width', '1440px');
    await checkTileActions(42, 12);
    await page.screenshot({ path: info.outputPath('studio-full-desktop.png') });
    await viewer.getByRole('button', { name: 'Телефон', exact: true }).click();
    await expect(iframe).toHaveCSS('width', '390px');
    await checkTileActions(36, 8);
    await page.screenshot({ path: info.outputPath('studio-full-mobile.png') });
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(button('На весь экран')).toBeFocused();

    await button('Сохранить черновик').click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    expect(await getPublished()).toEqual(baseline);
    await guest.reload();
    await expect.poll(() => guest.locator('.brand-page-content').innerText()).toBe(originalDom);
    await button('Опубликовать оформление').click();
    await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.locator('.brand-page-content')).toHaveAttribute(
      'data-typography',
      'classic',
    );
    expect((await getPublished()).blocks.map((block: { id: string }) => block.id)).toContain(copy);

    const published = await getDraft();
    const blocks = [...published.draft.blocks];
    while (blocks.length < 20) {
      const index = blocks.length;
      blocks.push({
        id: 'qa-story-' + index,
        type: 'image',
        layout: 'contained',
        content: { source: 'editorial', images: [{ media_id: photoIDs[index] }] },
      });
    }
    expect(
      (
        await api.put(endpoint + '/draft', {
          headers,
          data: { revision: published.revision, config: { ...published.draft, blocks } },
        })
      ).status(),
    ).toBe(200);
    await page.reload();
    await expect(rows).toHaveCount(20);
    await expect(button('Добавить блок')).toBeDisabled();
    const measurements = [];
    for (const width of [1920, 1440, 1280, 1024, 834, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page);
      const toolbar = await button('Сохранить черновик').boundingBox();
      expect(toolbar?.y).toBeLessThan(240);
      measurements.push({ width, toolbarTop: toolbar?.y });
      if (width === 1440) await page.screenshot({ path: info.outputPath('studio-20-blocks.png') });
      if (width === 390)
        await page.screenshot({ path: info.outputPath('studio-mobile-structure.png') });
    }
    await rows.last().scrollIntoViewIfNeeded();
    await expect(button('Сохранить черновик')).toBeInViewport();
    const selectionStart = performance.now();
    await rows
      .last()
      .getByRole('button', { name: /Настроить/ })
      .click();
    await expect(props).toBeVisible();
    const selectionMs = Math.round(performance.now() - selectionStart);
    await expect(props.getByRole('button', { name: 'Дублировать блок' })).toBeDisabled();
    await page.screenshot({ path: info.outputPath('studio-mobile-properties.png') });
    await button('Структура').click();
    await openStudioBlockActions(rows.last());
    await rows
      .last()
      .getByRole('button', { name: /^Удалить/ })
      .click();
    await button('Структура').click();
    await expect(rows).toHaveCount(19);
    await button('Отменить последнее действие').click();
    await expect(rows).toHaveCount(20);
    await expect(button('Добавить блок')).toBeDisabled();
    const measurementsPath = info.outputPath('studio-responsive-measurements.json');
    await writeFile(
      measurementsPath,
      JSON.stringify({ viewports: measurements, selectionMs }, null, 2),
    );
    await info.attach('studio-responsive-measurements', { path: measurementsPath });
  } finally {
    await guest.close();
    await api.dispose();
  }
});
