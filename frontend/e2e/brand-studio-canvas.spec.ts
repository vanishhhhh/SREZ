import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { propertyPanel, stylePanel } from './studio-fixtures';

const previewTitle = 'Предпросмотр витрины';

function canvasState(iframe: Locator, id: string) {
  return iframe.evaluate((node: HTMLIFrameElement, id) => {
    const child = node.contentDocument!;
    const section = [...child.querySelectorAll<HTMLElement>('[data-block-id]')].find(
      (block) => block.dataset.blockId === id,
    )!;
    const sectionBox = section.getBoundingClientRect();
    const frameBox = node.getBoundingClientRect();
    const header = child.querySelector('.header')?.getBoundingClientRect();
    const scale = frameBox.width / node.offsetWidth;
    const top = Math.max(0, header?.bottom ?? 0, sectionBox.top, -frameBox.top / scale);
    const bottom = Math.min(
      node.offsetHeight,
      sectionBox.bottom,
      (window.innerHeight - frameBox.top) / scale,
    );
    return {
      outerY: window.scrollY,
      frameTop: frameBox.top,
      width: frameBox.width,
      height: frameBox.height,
      innerY: child.scrollingElement!.scrollTop,
      maxY: child.scrollingElement!.scrollHeight - node.clientHeight,
      visible: Math.max(0, (bottom - top) * scale),
      marked: section.hasAttribute('data-preview-selected'),
    };
  }, id);
}

async function visiblePhoto(slot: Locator) {
  const image = slot.locator('img').first();
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  expect(await image.evaluate((img: HTMLImageElement) => img.decode().then(() => true))).toBe(true);
  await expect(slot.locator('.media__loading')).toHaveCount(0);
}

const chooseBlock = (page: Page, id: string) =>
  page.locator(`[data-editor-id="${id}"]`).getByRole('button', { name: /Настроить/ });

const scrollCanvas = async (page: Page, iframe: Locator, delta: number) => {
  const box = (await iframe.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, Math.min(box.y + box.height / 2, 800));
  await page.mouse.wheel(0, delta);
};

test('canvas decodes private photos and scrolls inside one stable iframe across twenty blocks', async ({
  page,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'canvas');
    const { brand } = await seedCatalog(api, owner, 4);
    const { media_id } = await uploadFixture(api, owner.token, {
      purpose: 'brand_editorial_image',
      brand_id: brand.id,
    });
    const endpoint = `/api/brands/${brand.id}/page`;
    const headers = owner.headers;
    const initial = await (await api.get(endpoint + '/manage', { headers })).json();
    const galleryImages = Array.from({ length: 5 }, () => ({ media_id, ratio: 'portrait' }));
    const blocks = [
      {
        id: 'hero',
        type: 'hero',
        layout: 'full-width',
        content: { source: 'campaign', size: 'viewport' },
        campaign: { heading: 'brand', desktop_media_id: media_id },
      },
      {
        id: 'feature',
        type: 'photo-text',
        layout: 'photo-left',
        content: { source: 'editorial', title: 'Портрет', images: galleryImages.slice(0, 1) },
      },
      {
        id: 'grid',
        type: 'editorial-grid',
        layout: 'unequal',
        content: { source: 'editorial', title: 'Диптих', images: galleryImages.slice(0, 2) },
      },
      {
        id: 'rail',
        type: 'horizontal-gallery',
        layout: 'carousel',
        content: { source: 'editorial', title: 'Галерея', images: galleryImages },
      },
      ...Array.from({ length: 14 }, (_, i) => ({
        id: `notes-${i}`,
        type: 'text',
        layout: 'text',
        content: { source: 'editorial', title: `Заметка ${i}`, text: 'Текст витрины.'.repeat(12) },
      })),
      ...initial.draft.blocks.filter((block: { type: string }) =>
        ['products', 'contacts'].includes(block.type),
      ),
    ];
    expect(blocks).toHaveLength(20);
    const saved = await api.put(endpoint + '/draft', {
      headers,
      data: { config: { ...initial.draft, schema_version: 4, blocks }, revision: initial.revision },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    expect((await api.get(`/api/media/assets/${media_id}/content`)).status()).toBe(404);

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/studio/brands/${brand.id}?tab=page`);
    const iframe = page.locator(`iframe[title="${previewTitle}"]`);
    const frame = iframe.contentFrame();
    const outline = page.getByRole('complementary', { name: 'Структура страницы' });
    await expect(outline.locator('[data-editor-id]')).toHaveCount(20);
    await visiblePhoto(frame.locator('[data-block-id="hero"] .campaign-hero__photo'));
    const frameElement = (await iframe.elementHandle())!;
    const frameDocument = await frameElement.evaluateHandle(
      (node: HTMLIFrameElement) => node.contentDocument,
    );
    const assertFrameIntact = () =>
      frameElement.evaluate(
        (node: HTMLIFrameElement, original) =>
          node.isConnected && node.contentDocument === original,
        frameDocument,
      );
    async function select(id: string) {
      await page.getByRole('button', { name: 'Структура', exact: true }).click();
      await chooseBlock(page, id).click();
      await expect.poll(async () => (await canvasState(iframe, id)).visible).toBeGreaterThan(24);
      const state = await canvasState(iframe, id);
      expect(state.marked).toBe(true);
      return state;
    }

    for (const [device, width] of [
      ['Компьютер', 1440],
      ['Телефон', 390],
    ] as const) {
      await page.getByRole('button', { name: device, exact: true }).click();
      await expect(iframe).toHaveCSS('width', width + 'px');
      const start = await canvasState(iframe, 'hero');
      for (const id of [
        'hero',
        'feature',
        'grid',
        'rail',
        'notes-0',
        'notes-13',
        'products',
        'contacts',
        'products',
        'notes-13',
        'grid',
        'feature',
        'hero',
      ]) {
        const state = await select(id);
        expect(Math.abs(state.frameTop - start.frameTop)).toBeLessThan(3);
        expect(Math.abs(state.width - start.width)).toBeLessThan(2);
        expect(Math.abs(state.height - start.height)).toBeLessThan(2);
        expect(state.outerY).toBe(start.outerY);
        expect(state.maxY).toBeGreaterThan(0);
        if (id === 'feature' || id === 'grid') {
          await visiblePhoto(frame.locator(`[data-block-id="${id}"] .editorial-photo`).first());
        }
        if (id === 'rail') {
          const rail = frame.locator('[data-studio-gallery]');
          const { left, end } = await rail.evaluate((rail) => ({
            left: rail.scrollLeft,
            end: rail.scrollWidth - rail.clientWidth,
          }));
          expect(end).toBeGreaterThan(0);
          const forwards = left < end - 2;
          const point = await iframe.evaluate(
            (node: HTMLIFrameElement, step) => {
              const button = node.contentDocument!.querySelector(
                `button[data-studio-gallery-step="${step}"]`,
              )!;
              const inner = button.getBoundingClientRect();
              const outer = node.getBoundingClientRect();
              const scale = outer.width / node.offsetWidth;
              return {
                x: outer.left + (inner.left + inner.width / 2) * scale,
                y: outer.top + (inner.top + inner.height / 2) * scale,
              };
            },
            forwards ? 1 : -1,
          );
          await page.mouse.click(point.x, point.y);
          await expect
            .poll(async () => {
              const distance = (await rail.evaluate((rail) => rail.scrollLeft)) - left;
              return forwards ? distance : -distance;
            })
            .toBeGreaterThan(0);
        }
        if (id === 'products') {
          await expect(frame.locator('[data-block-id="products"] a:not([inert])')).toHaveCount(0);
          await visiblePhoto(
            frame.locator('[data-block-id="products"] .product-tile__visual').first(),
          );
        }
      }
      const top = await select('hero');
      await scrollCanvas(page, iframe, 240);
      await expect
        .poll(async () => (await canvasState(iframe, 'hero')).innerY)
        .toBeGreaterThan(top.innerY);
      expect((await canvasState(iframe, 'hero')).outerY).toBe(top.outerY);
      const keyboardCanvas = page.getByRole('region', { name: 'Прокрутка холста' });
      await keyboardCanvas.focus();
      await keyboardCanvas.press('Home');
      await expect.poll(async () => (await canvasState(iframe, 'hero')).innerY).toBe(0);
      await keyboardCanvas.press('PageDown');
      const pageDown = (await canvasState(iframe, 'hero')).innerY;
      expect(pageDown).toBeGreaterThan(0);
      await keyboardCanvas.press('ArrowDown');
      expect((await canvasState(iframe, 'hero')).innerY).toBeGreaterThan(pageDown);
      await keyboardCanvas.press('End');
      await expect
        .poll(async () => {
          const state = await canvasState(iframe, 'hero');
          return Math.abs(state.innerY - state.maxY);
        })
        .toBeLessThan(3);
      await keyboardCanvas.press('PageUp');
      expect((await canvasState(iframe, 'hero')).outerY).toBe(top.outerY);
      expect(await assertFrameIntact()).toBe(true);
    }

    for (const [source, target, targetWidth] of [
      ['Компьютер', 'Телефон', 390],
      ['Телефон', 'Компьютер', 1440],
    ] as const) {
      await page.getByRole('button', { name: source, exact: true }).click();
      const before = await select('contacts');
      const switcher = page.getByRole('button', { name: target, exact: true });
      await switcher.focus();
      await switcher.press('Enter');
      await expect(iframe).toHaveCSS('width', targetWidth + 'px');
      await expect
        .poll(async () => (await canvasState(iframe, 'contacts')).visible)
        .toBeGreaterThan(24);
      const after = await canvasState(iframe, 'contacts');
      expect(after.marked).toBe(true);
      expect(after.outerY).toBe(before.outerY);
      await expect(switcher).toBeFocused();
      expect(await assertFrameIntact()).toBe(true);
    }

    await select('contacts');
    await page.setViewportSize({ width: 1440, height: 720 });
    await expect
      .poll(async () => (await canvasState(iframe, 'contacts')).visible)
      .toBeGreaterThan(24);
    await page.setViewportSize({ width: 1440, height: 900 });

    await select('feature');
    const scrollRegion = page.getByRole('region', { name: 'Прокрутка холста' });
    await scrollRegion.focus();
    await scrollRegion.press('End');
    const freeScroll = await canvasState(iframe, 'feature');
    expect(freeScroll.visible).toBe(0);
    await stylePanel(page);
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#e3dace');
    expect(
      Math.abs((await canvasState(iframe, 'feature')).innerY - freeScroll.innerY),
    ).toBeLessThan(5);
    await page.getByRole('button', { name: 'На весь экран', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: previewTitle, exact: true });
    await expect(dialog).toBeVisible();
    await expect(iframe).toHaveAttribute('sandbox', 'allow-same-origin');
    expect(await assertFrameIntact()).toBe(true);
    await expect(frame.locator('[data-preview-selected]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'На весь экран', exact: true })).toBeFocused();
    const workspaceTabs = page.getByRole('navigation', { name: 'Панели редактора' });
    const inspectorTabs = page.getByRole('group', { name: 'Режим настроек' });
    await expect(workspaceTabs).toBeVisible();
    await expect(outline).toBeHidden();
    await expect(inspectorTabs.getByRole('button', { name: 'Стиль страницы' })).toBeVisible();
    await inspectorTabs.getByRole('button', { name: 'Свойства блока' }).click();
    const title = propertyPanel(page).getByRole('textbox', { name: 'Заголовок', exact: true });
    await title.fill('Портрет после смены размера');
    await title.focus();
    for (const width of [1151, 1150, 834, 760, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(title).toBeFocused();
      await expect(title).toHaveValue('Портрет после смены размера');
      expect(await assertFrameIntact()).toBe(true);
      if (width === 834) {
        const heading = page.getByRole('heading', {
          name: 'Студия бренда ' + brand.name,
          exact: true,
        });
        const line = await heading.boundingBox();
        expect(line?.width).toBeGreaterThan(80);
        expect(line?.height).toBeLessThan(48);
      }
    }
    await expect(workspaceTabs).toBeVisible();
    await expect(inspectorTabs).toBeVisible();
    async function fillsPhone(panel: Locator, width: number) {
      const box = await panel.boundingBox();
      expect(box?.x).toBeCloseTo(0);
      expect(box?.width).toBeCloseTo(width);
    }
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await workspaceTabs.getByRole('button', { name: 'Структура' }).click();
      await expect(outline).toBeVisible();
      await expect(propertyPanel(page)).toBeHidden();
      await fillsPhone(outline, width);
      await workspaceTabs.getByRole('button', { name: 'Настройки', exact: true }).click();
      await expect(title).toHaveValue('Портрет после смены размера');
      await fillsPhone(propertyPanel(page), width);
      await inspectorTabs.getByRole('button', { name: 'Стиль страницы' }).click();
      await fillsPhone(page.getByRole('complementary', { name: 'Стиль страницы' }), width);
    }
    await workspaceTabs.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(workspaceTabs).toBeVisible();
    await expect(outline).toBeHidden();
    await expect(title).toBeVisible();
    const desktopPropertiesTab = inspectorTabs.getByRole('button', { name: 'Свойства блока' });
    await desktopPropertiesTab.focus();
    await page.setViewportSize({ width: 834, height: 900 });
    await expect(desktopPropertiesTab).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(desktopPropertiesTab).toBeFocused();
    await workspaceTabs.getByRole('button', { name: 'Структура' }).click();
    const collapseStructure = page.getByRole('button', { name: 'Свернуть структуру' });
    const expandStructure = page.getByRole('button', { name: 'Показать структуру' });
    await collapseStructure.click();
    await expect(outline).toBeHidden();
    await expect(expandStructure).toBeFocused();
    await expandStructure.press('Enter');
    await expect(collapseStructure).toBeFocused();
    const collapseProperties = page.getByRole('button', { name: 'Свернуть свойства' });
    const expandProperties = page.getByRole('button', { name: 'Показать свойства' });
    await workspaceTabs.getByRole('button', { name: 'Настройки' }).click();
    await collapseProperties.click();
    await expect(title).toBeHidden();
    await expect(expandProperties).toBeFocused();
    await expandProperties.press('Enter');
    await expect(collapseProperties).toBeFocused();
    await expect(title).toHaveValue('Портрет после смены размера');
    await expect(frame.locator('header .main-nav a[aria-current="page"]')).toHaveText('Бренды');
    expect(await assertFrameIntact()).toBe(true);
    await frameDocument.dispose();
    await frameElement.dispose();
  } finally {
    await api.dispose();
  }
});
