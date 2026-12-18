import { money } from '../src/lib/format';
import { chooseStudioPhoto } from '../e2e/studio-fixtures';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
test.use({ actionTimeout: 5000 });

const section = 'local:section',
  collection = 'local:collection',
  products = 'products';
const row = (page: Page, id: string) => page.locator('[data-editor-id="' + id + '"]');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const frame = (page: Page) => page.frameLocator('iframe');
async function panel(page: Page, name: string) {
  const tab = button(page, name);
  if (name !== 'Холст' || page.viewportSize()!.width <= 760) await tab.click();
}
async function insert(page: Page, name: string, after: string) {
  await panel(page, 'Структура');
  await button(page, 'Добавить блок').click();
  await page.locator('.studio-dialog select').selectOption(after);
  await button(page, 'Добавить: ' + name).click();
}
async function mixed(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto('/studio/brands/1?tab=page');
  await expect(page.locator('[data-editor-id="products"]')).toHaveCount(1);
  await insert(page, 'Своя секция', 'start');
  await insert(page, 'Подборка товаров', section);
  for (const id of ['1', '3', '2'])
    await page.getByLabel('Добавить товар', { exact: true }).selectOption(id);
  await expect(row(page, collection).locator('small')).toHaveText('3/3');
  await panel(page, 'Холст');
  await expect(frame(page).locator('.local-collection .product-tile')).toHaveCount(3);
}
async function check(page: Page, expected: string[]) {
  await expect
    .poll(() =>
      page
        .locator('.studio-outline [data-editor-id]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-editor-id'))),
    )
    .toEqual(expected);
  await expect
    .poll(() =>
      frame(page)
        .locator('[data-block-id]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id'))),
    )
    .toEqual(expected);
}
async function toTop(page: Page, id: string, cancel?: 'outside' | 'escape') {
  await panel(page, 'Холст');
  const block = frame(page).locator('[data-block-id="' + id + '"]');
  await block.evaluate((el) =>
    el.ownerDocument.scrollingElement!.scrollBy({
      top: el.getBoundingClientRect().top - 95,
      behavior: 'instant',
    }),
  );
  const grip = page.locator('[data-handle-id="' + id + '"]');
  await expect(grip).toBeVisible();
  await grip.hover({ trial: true });
  const start = (await grip.boundingBox())!;
  const canvas = (await page.locator('iframe').boundingBox())!;
  await page.mouse.move(start.x + 18, start.y + 18);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + 16, { steps: 8 });
  await expect(page.locator('.local-line')).toBeVisible();
  await expect
    .poll(() => block.evaluate((el) => el.ownerDocument.scrollingElement!.scrollTop), {
      timeout: 10000,
    })
    .toBe(0);
  if (cancel === 'outside') await page.mouse.move(canvas.x + canvas.width / 2, canvas.y - 10);
  if (cancel === 'escape') await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.local-line')).toHaveCount(0);
}
async function actions(page: Page, id: string) {
  await panel(page, 'Структура');
  const menu = row(page, id).locator('details');
  if ((await menu.getAttribute('open')) === null) await menu.locator('summary').click();
  return menu;
}

for (const width of [1440, 390]) {
  test('mixed reorder and cancellation ' + width, async ({ page }) => {
    test.setTimeout(90000);
    await mixed(page, width);
    const order = [section, collection, products];
    await check(page, order);
    for (const cancel of ['outside', 'escape'] as const) {
      await toTop(page, products, cancel);
      await check(page, order);
    }
    for (const id of [products, collection, section]) {
      await toTop(page, id);
      order.unshift(order.pop()!);
      await check(page, order);
    }
    await panel(page, 'Структура');
    for (const id of [products, collection, section]) {
      const menu = await actions(page, id);
      for (let i = 0; i < 2; i++) await menu.locator('[data-move="up"]').press('Enter');
      order.unshift(order.pop()!);
      await check(page, order);
      await menu.locator('summary').click();
    }
    await expect(
      row(page, products).getByRole('button', { name: /Удалить/, includeHidden: true }),
    ).toHaveCount(0);
    if (width === 390)
      await expect(page.locator('.studio-workspace__writes button:visible')).toHaveCount(0);
    else await expect(button(page, 'Сохранить черновик')).toBeDisabled();
    await panel(page, 'Холст');
    await expect(frame(page).locator('.local-collection h3')).toHaveText([
      'Плащ «Север»',
      'Парка «Лес»',
      'Пальто «Берег»',
    ]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(
      await frame(page)
        .locator('body')
        .evaluate((el) => el.scrollWidth),
    ).toBe(width);
  });
  test('neighbor deletion and ordinary request order ' + width, async ({ page }) => {
    test.setTimeout(90000);
    await mixed(page, width);
    await panel(page, 'Структура');
    await row(page, section).locator('.studio-outline__select').click();
    await page.getByLabel('Макет', { exact: true }).selectOption('Три колонки');
    await page.getByLabel('Текст колонки 2').fill('Только локально');
    await toTop(page, products);
    await insert(page, 'Контакты', products);
    const contact = (await page
      .locator('[data-editor-block="contacts"]')
      .getAttribute('data-editor-id'))!;
    await check(page, [products, contact, section, collection]);
    await (await actions(page, contact)).getByRole('button', { name: /Удалить/ }).click();
    await check(page, [products, section, collection]);
    await insert(page, 'О бренде', collection);
    const story = (await page
      .locator('[data-editor-block="story"]')
      .getAttribute('data-editor-id'))!;
    await toTop(page, story);
    await check(page, [story, products, section, collection]);
    await addLook(page);
    await placePin(page, 0.5, 0.5);
    await addVideo(page);
    await selectFiles(page);
    const original = defaultBrandPage();
    const draft = {
      ...original,
      schema_version: 5,
      blocks: [
        { id: story, type: 'story', layout: 'split', content: { source: 'brand_story' } },
        original.blocks.find((b) => b.type === 'products')!,
      ],
    };
    const requests: unknown[] = [];
    await page.route('**/api/brands/1/page/{draft,publish}', (route) => {
      requests.push(route.request().postDataJSON());
      const revision = requests.length + 1;
      return route.fulfill({
        json: {
          draft,
          published: draft,
          revision,
          published_revision: revision === 2 ? 1 : 3,
          max_write_version: 5,
          media_ids: [1, 2, 3, 4],
        },
      });
    });
    await button(page, width === 390 ? 'Сохранить' : 'Сохранить черновик').click();
    await button(page, width === 390 ? 'Опубликовать' : 'Опубликовать оформление').click();
    await expect.poll(() => requests).toEqual([{ revision: 1, config: draft }, { revision: 2 }]);
    await check(page, [story, products, videoID, look, section, collection]);
  });
}

test('expired session recovers only the ordinary configuration', async ({ page }) => {
  await mixed(page, 1440);
  await insert(page, 'О бренде', products);
  const story = (await page.locator('[data-editor-block="story"]').getAttribute('data-editor-id'))!;
  await toTop(page, story);
  await addLook(page);
  await placePin(page, 0.5, 0.5);
  await addVideo(page);
  await selectFiles(page);
  const save = '**/api/brands/1/page/draft';
  const refresh = '**/api/auth/refresh';
  await page.route(save, (r) =>
    r.fulfill({ status: 401, json: { error: 'invalid access token' } }),
  );
  await page.route(refresh, (r) =>
    r.fulfill({ status: 401, json: { error: 'invalid credentials' } }),
  );
  await button(page, 'Сохранить черновик').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.unroute(save);
  await page.unroute(refresh);
  await page.route('**/api/auth/login', (r) =>
    r.fulfill({ json: { access_token: 'local', csrf_token: 'local' } }),
  );
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill('polus');
  await page.getByLabel('Пароль', { exact: true }).fill('local-preview');
  await button(page, 'Войти').click();
  await expect(
    page.getByText('Несохранённые правки восстановлены после повторного входа.'),
  ).toBeVisible();
  await check(page, [story, products]);
});

test('undo deletion preserves later preview moves', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio/brands/1?tab=page');
  await insert(page, 'Контакты', 'start');
  const id = (await page.locator('[data-editor-block="contacts"]').getAttribute('data-editor-id'))!;
  await insert(page, 'Своя секция', products);
  await check(page, [id, products, section]);
  await (await actions(page, id)).getByRole('button', { name: /Удалить/ }).click();
  await (await actions(page, section)).locator('[data-move="up"]').click();
  await check(page, [section, products]);
  await button(page, 'Отменить последнее действие').click();
  await check(page, [id, section, products]);
});
const look = 'local:look';
async function addLook(page: Page) {
  await insert(page, 'Образ с фото', products);
  const block = frame(page).locator('.local-look');
  await expect(block).toContainText('Выберите фото');
  const picker = page.locator('.local-curation [data-current-media-id]');
  await button(page, 'Добавить фото').click();
  const dialog = page.getByRole('dialog', { name: 'Медиабиблиотека' });
  await dialog.locator('[data-media-id="1"]').click();
  await dialog.getByRole('button', { name: 'Использовать фото' }).click();
  await page.getByLabel('Добавить товар', { exact: true }).selectOption('3');
  await expect(block.locator('.look-photo')).toHaveAttribute(
    'data-media-src',
    '/media/assets/1/content',
  );
  await chooseStudioPhoto(page, picker, 2);
  await expect(block.locator('.look-photo')).toHaveAttribute(
    'data-media-src',
    '/media/assets/2/content',
  );
  return block;
}
for (const width of [1440, 390])
  test('photo look ' + width, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await expect(row(page, products)).toHaveCount(1);
    const block = await addLook(page);
    const names = block.locator('a > span');
    const links = block.locator('a');
    async function verifyLook(ids: number[]) {
      await panel(page, 'Холст');
      await expect(block.locator('h2')).toHaveText('Вещи в образе');
      await expect(block.locator('.product-tile,button')).toHaveCount(0);
      await expect(links).toHaveCount(ids.length);
      for (const [i, id] of ids.entries()) {
        const link = links.nth(i);
        await expect(link).toHaveAttribute('href', '/products/' + id);
        await expect(link).toHaveAttribute('inert', '');
        await expect(link.locator('strong')).toHaveText(money(1890000 + (id - 1) * 200000));
        expect(
          await link.locator('.look-thumb').evaluate((el) => el.getBoundingClientRect().width),
        ).toBeLessThanOrEqual(68);
      }
      const surface = page.locator('.studio-canvas__surface');
      await surface.focus();
      await expect(surface).toBeFocused();
      await surface.press('Enter');
      await expect(page).toHaveURL(/studio\/brands\/1/);
      expect(await block.evaluate((el) => el.ownerDocument.documentElement.scrollWidth)).toBe(
        width,
      );
      expect(
        await block.evaluate((el) => {
          const photo = el.querySelector('.look-photo')!.getBoundingClientRect();
          const list = el.querySelector('.look-items')!.getBoundingClientRect();
          return list.top >= photo.bottom
            ? 'stack'
            : list.left >= photo.right && Math.abs(list.top - photo.top) < 1
              ? 'split'
              : 'other';
        }),
      ).toBe(width === 390 ? 'stack' : 'split');
      await panel(page, 'Настройки');
    }
    await expect(names).toHaveText(['Парка «Лес»']);
    await verifyLook([3]);
    for (const id of ['1', '2'])
      await page.getByLabel('Добавить товар', { exact: true }).selectOption(id);
    await button(page, 'Товар 1 ниже').tap();
    await verifyLook([1, 3, 2]);
    await button(page, 'Убрать товар 3').tap();
    await expect(names).toHaveText(['Плащ «Север»', 'Парка «Лес»']);
    await panel(page, 'Холст');
    const next = frame(page).getByRole('button', { name: 'Далее' });
    await next.scrollIntoViewIfNeeded();
    const box = (await next.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(frame(page).locator('.brand-page-products .product-tile h3').first()).toHaveText(
      'Парка «Лес»',
    );
    await expect(names).toHaveText(['Плащ «Север»', 'Парка «Лес»']);
    await toTop(page, look);
    await check(page, [look, products]);
    for (const dir of ['down', 'up']) {
      await (await actions(page, look)).locator('[data-move="' + dir + '"]').tap();
      await check(page, dir === 'down' ? [products, look] : [look, products]);
    }
  });

test('undo deletion follows Products after both previews move above it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio/brands/1?tab=page');
  await insert(page, 'Контакты', products);
  const id = (await page.locator('[data-editor-block="contacts"]').getAttribute('data-editor-id'))!;
  await insert(page, 'Своя секция', id);
  await insert(page, 'Подборка товаров', section);
  await check(page, [products, id, section, collection]);
  await (await actions(page, id)).getByRole('button', { name: /Удалить/ }).click();
  for (const local of [section, collection]) {
    const menu = await actions(page, local);
    await menu.locator('[data-move="up"]').press('Enter');
    await menu.locator('summary').click();
  }
  await check(page, [section, collection, products]);
  await button(page, 'Отменить последнее действие').click();
  await check(page, [section, collection, products, id]);
});

for (const width of [1440, 390])
  test('photo before items ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await insert(page, 'Образ с фото', 'start');
    const block = frame(page).locator('.local-look');
    await expect(block).toHaveText(/Выберите фото и от одной до трёх вещей/);
    const hint = block.getByText('Добавьте хотя бы одну вещь из образа');
    const photo = block.locator('.look-photo');
    async function empty(id: number) {
      await panel(page, 'Холст');
      await expect(photo).toHaveAttribute('data-media-src', '/media/assets/' + id + '/content');
      await expect(photo.locator('img')).toBeVisible();
      await expect(hint).toBeVisible();
      const a = (await photo.boundingBox())!,
        b = (await hint.boundingBox())!;
      expect(width === 390 ? b.y >= a.y + a.height - 1 : b.x >= a.x + a.width - 1).toBe(true);
      await panel(page, 'Настройки');
    }
    for (const id of [1, 2]) {
      await chooseStudioPhoto(
        page,
        page.locator('.local-curation button').filter({ hasText: /Добавить фото|Заменить фото/ }),
        id,
      );
      await empty(id);
    }
    await page.getByLabel('Добавить товар', { exact: true }).selectOption('3');
    await expect(block.locator('a')).toContainText('Парка «Лес»');
    await expect(hint).toHaveCount(0);
    const ratio = page.getByLabel('Кадр на телефоне');
    const align = page.getByLabel('Выравнивание на телефоне');
    async function crop(r: string, a: string) {
      await ratio.selectOption(r);
      await align.selectOption(a);
      await panel(page, 'Холст');
      const box = (await photo.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(
        width === 1440 ? 0.8 : r === '1:1' ? 1 : r === '3:2' ? 1.5 : 0.8,
        2,
      );
      await expect(photo.locator('img')).toHaveCSS(
        'object-position',
        width === 1440 || a === 'center' ? '50% 50%' : a === 'top' ? '50% 0%' : '50% 100%',
      );
      await expect(photo).toHaveAttribute('data-media-src', '/media/assets/2/content');
      await panel(page, 'Настройки');
    }
    await crop('1:1', 'top');
    await expect(block.locator('a')).toContainText('Парка «Лес»');
    await button(page, 'Убрать товар 1').click();
    await empty(2);
    await crop('3:2', 'bottom');
    await crop('4:5', 'center');
  });

for (const width of [1440, 390])
  test('drop starter ' + width, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await insert(page, 'Подборка товаров', products);
    await page.getByLabel('Заголовок подборки').fill('Архив');
    async function open() {
      await panel(page, 'Структура');
      await button(page, 'Добавить блок').click();
      await page.locator('.studio-dialog select').selectOption(products);
      return button(page, 'Добавить шаблон: Дроп: вступление + образ');
    }
    async function blocked(reason: string) {
      await expect(await open()).toBeDisabled();
      await expect(button(page, 'Добавить шаблон: Дроп: вступление + подборка')).toBeDisabled();
      await expect(page.locator('.studio-dialog')).toContainText(reason);
      await button(page, 'Закрыть').click();
    }
    async function remove(id: string) {
      await (await actions(page, id)).getByRole('button', { name: /Удалить/ }).click();
    }
    await (await open()).click();
    await check(page, [products, section, look, collection]);
    const canvas = frame(page);
    await expect(canvas.locator('.local-section .local-picture')).toHaveAttribute(
      'data-media-src',
      '/media/assets/1/content',
    );
    await expect(canvas.locator('.look-photo')).toHaveAttribute(
      'data-media-src',
      '/media/assets/2/content',
    );
    await expect(canvas.locator('.local-look a')).toHaveCount(1);
    await page.getByLabel('Заголовок', { exact: true }).fill('Зима');
    await blocked('уже есть «Своя секция»');
    await expect(canvas.locator('.local-section h2')).toHaveText('Зима');
    await row(page, look).locator('.studio-outline__select').click();
    await page.getByLabel('Товар 1', { exact: true }).selectOption('3');
    await expect(canvas.locator('.local-look a')).toContainText('Парка «Лес»');
    await toTop(page, look);
    await check(page, [look, products, section, collection]);
    await remove(section);
    await blocked('уже есть «Образ с фото»');
    await check(page, [look, products, collection]);
    await remove(look);
    await (await open()).click();
    await check(page, [products, section, look, collection]);
    await remove(look);
    await blocked('уже есть «Своя секция»');
    await remove(section);
    await check(page, [products, collection]);
    await expect(canvas.locator('.local-collection h2')).toHaveText('Архив');
    if (width === 390)
      await expect(page.locator('.studio-workspace__writes button:visible')).toHaveCount(0);
    else await expect(button(page, 'Сохранить черновик')).toBeDisabled();
  });

test('undo deletion survives drop insertion', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio/brands/1?tab=page');
  await insert(page, 'Контакты', products);
  const id = (await page.locator('[data-editor-block="contacts"]').getAttribute('data-editor-id'))!;
  await check(page, [products, id]);
  await (await actions(page, id)).getByRole('button', { name: /Удалить/ }).click();
  await panel(page, 'Структура');
  await button(page, 'Добавить блок').click();
  await page.locator('.studio-dialog select').selectOption('start');
  await button(page, 'Добавить шаблон: Дроп: вступление + подборка').click();
  await check(page, [section, collection, products]);
  await panel(page, 'Структура');
  await button(page, 'Отменить последнее действие').click();
  await check(page, [section, collection, products, id]);
});

for (const width of [1440, 390])
  test('drop choices ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await panel(page, 'Структура');
    const list = button(page, 'Добавить шаблон: Дроп: вступление + подборка');
    const outfit = button(page, 'Добавить шаблон: Дроп: вступление + образ');
    const library = page.getByRole('dialog', { name: 'Библиотека блоков' });
    await button(page, 'Добавить блок').click();
    const grid = library.locator('.studio-block-library');
    await expect(grid.getByRole('button', { name: 'Добавить: Обложка' })).toBeVisible();
    const drop = grid.getByRole('group', { name: 'Дроп', exact: true });
    await expect(drop).toHaveClass(/studio-block-card/);
    await expect(drop.getByRole('button')).toHaveText(['С подборкой', 'С образом']);
    await expect(library.getByRole('radio')).toHaveCount(0);
    await expect(list).toBeEnabled();
    if (width === 1440) {
      await outfit.focus();
      await outfit.press('Enter');
    } else {
      await outfit.tap();
    }
    await check(page, [section, look, products]);
    await (await actions(page, section)).getByRole('button', { name: /Удалить/ }).click();
    await panel(page, 'Структура');
    await button(page, 'Добавить блок').click();
    await expect(outfit).toBeDisabled();
    await expect(outfit).toHaveAccessibleDescription(/уже есть «Образ с фото»/);
    await expect(list).toBeEnabled();
    await page.locator('.studio-dialog select').selectOption(look);
    await list.click();
    await check(page, [look, section, collection, products]);
    await expect(frame(page).locator('.local-look a')).toHaveCount(1);
    await expect(frame(page).locator('.local-collection .product-tile')).toHaveCount(3);
  });

async function placePin(page: Page, x: number, y: number) {
  const source = page.locator('.pin-source');
  if (!(await source.isVisible())) await page.locator('.pin-editor summary').click();
  await expect(source.locator('img')).toBeVisible();
  const box = (await source.boundingBox())!;
  await source.click({ position: { x: box.width * x, y: box.height * y } });
  await expect(source.locator('[data-current=true]')).toBeVisible();
}

for (const width of [1440, 390])
  test('photo pins ' + width, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await expect(row(page, products)).toHaveCount(1);
    const block = await addLook(page);
    const photo = block.locator('.look-photo');
    const pin = page.locator('[data-pin="3"]');
    const list = block.locator('[data-look-item="3"]');
    const properties = () => panel(page, 'Настройки');
    async function show() {
      await panel(page, 'Холст');
      await photo.evaluate((el) =>
        el.ownerDocument.scrollingElement!.scrollBy({
          top: el.getBoundingClientRect().top - 105,
          behavior: 'instant',
        }),
      );
    }
    async function position(x: number, y: number) {
      await show();
      await expect(pin).toBeVisible();
      await expect
        .poll(async () => {
          const a = await pin.boundingBox(),
            b = (await photo.boundingBox())!;
          return a
            ? Math.max(
                Math.abs((a.x + a.width / 2 - b.x) / b.width - x),
                Math.abs((a.y + a.height / 2 - b.y) / b.height - y),
              )
            : 1;
        })
        .toBeLessThan(0.025);
    }
    await placePin(page, 0.5, 0.5);
    await position(0.5, 0.5);
    await pin.click();
    await expect(list).toHaveAttribute('data-active', 'true');
    await properties();
    await placePin(page, 0.6, 0.35);
    await position(0.6875, 0.35);
    await pin.press('Enter');
    await expect(list).toHaveAttribute('data-active', 'true');
    await properties();
    await page.getByLabel('Добавить товар', { exact: true }).selectOption('1');
    const transfer = page.getByLabel('Перенести метку на');
    await transfer.selectOption('1');
    await expect(pin).toHaveCount(0);
    await expect(page.locator('[data-pin="1"]')).toHaveCount(1);
    await transfer.selectOption('3');
    await position(0.6875, 0.35);
    await properties();
    await button(page, 'Товар 1 ниже').tap();
    await show();
    await expect(pin).toHaveText('2');
    await pin.tap();
    await expect(list).toHaveAttribute('data-active', 'true');
    await properties();
    await page.getByLabel('Вещь для метки').selectOption('3');
    await placePin(page, 0.1, 0.4);
    await show();
    await expect(pin).toBeHidden();
    await expect(list).toBeVisible();
    await properties();
    await page.getByLabel('Кадр на телефоне').selectOption('3:2');
    if (width === 390) await position(0.1, 0.4);
    else {
      await show();
      await expect(pin).toBeHidden();
    }
    await properties();
    await button(page, 'Убрать метку').click();
    await expect(pin).toHaveCount(0);
    await placePin(page, 0.5, 0.5);
    await page.getByLabel('Товар 2', { exact: true }).selectOption('2');
    await expect(pin).toHaveCount(0);
    await page.getByLabel('Товар 2', { exact: true }).selectOption('3');
    await expect(pin).toHaveCount(0);
    await page.getByLabel('Вещь для метки').selectOption('3');
    await placePin(page, 0.5, 0.5);
    await chooseStudioPhoto(page, button(page, 'Заменить фото'), 4);
    await page.locator('.pin-editor summary').click();
    await page.getByLabel('Вещь для метки').selectOption('3');
    await expect(pin).toHaveCount(0);
    await placePin(page, 0.5, 0.35);
    for (const [align, y] of [
      ['top', 0.7],
      ['center', 0.2],
      ['bottom', -1],
    ] as const) {
      await page.getByLabel('Выравнивание на телефоне').selectOption(align);
      if (width === 1440) await position(0.5, 0.34);
      else if (y < 0) {
        await show();
        await expect(pin).toBeHidden();
      } else await position(0.5, y);
      await properties();
    }
    await page.getByLabel('Вещь для метки').selectOption('1');
    await page.locator('.pin-source').press('Enter');
    await page.locator('.pin-source').press('ArrowDown');
    await expect(page.locator('.pin-source .look-pin')).toHaveCount(2);
    await button(page, 'Убрать товар 2').tap();
    await expect(pin).toHaveCount(0);
  });

for (const width of [390, 1440])
  test('pin focus after scrolling ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 650 : 900 });
    const name = 'Парка «Лес» с утеплённой подкладкой и съёмным капюшоном для холодной погоды';
    await page.route('**/api/products?**', async (route) => {
      const response = await route.fetch();
      const items = await response.json();
      for (const item of items) if (item.id === 3) item.name = name;
      await route.fulfill({ response, json: items });
    });
    await page.goto('/studio/brands/1?tab=page');
    await expect(row(page, products)).toHaveCount(1);
    const block = await addLook(page);
    await page.getByLabel('Добавить товар', { exact: true }).selectOption('1');
    await placePin(page, 0.5, 0.1);
    await page.getByLabel('Вещь для метки').selectOption('1');
    await placePin(page, 0.6, 0.75);
    await panel(page, 'Холст');
    const photo = block.locator('.look-photo');
    async function show() {
      await photo.evaluate((el) =>
        el.ownerDocument.scrollingElement!.scrollBy({
          top: el.getBoundingClientRect().top - 90,
          behavior: 'instant',
        }),
      );
    }
    await show();
    const first = page.locator('[data-pin="3"]');
    const second = page.locator('[data-pin="1"]');
    const active = block.locator('li[data-active=true]');
    const parka = block.locator('[data-look-item="3"] button');
    const coat = block.locator('[data-look-item="1"] button');
    await first.focus();
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText(name);
    if (width === 390) await expect(first).toBeHidden();
    await expect(parka).toBeFocused();
    await expect(parka).toBeInViewport();
    await expect(active).toContainText('Метка №1');
    await expect(block.getByText(/Выбрано/)).toHaveCount(1);
    await expect(active).toContainText(money(2290000));
    await expect(active.locator('img')).toBeVisible();
    await expect(active).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    expect(await block.evaluate((el) => el.ownerDocument.documentElement.scrollWidth)).toBe(width);
    await page.keyboard.press('Tab');
    await expect(coat).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(active).toContainText('Метка №2');
    await page.keyboard.press('Shift+Tab');
    await expect(parka).toBeFocused();
    await expect(parka).toBeInViewport();
    await show();
    await second.tap();
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('Метка №2');
    await expect(active).toContainText('Плащ «Север»');
    await show();
    await first.click();
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('Метка №1');
    await expect(block.getByText(/Выбрано/)).toHaveCount(1);
  });

for (const width of [390, 1440])
  test('three columns ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/studio/brands/1?tab=page');
    await insert(page, 'Своя секция', 'start');
    const layout = page.getByLabel('Макет', { exact: true });
    await layout.selectOption('Три колонки');
    const canvas = frame(page);
    const slots = canvas.locator('.local-columns [data-slot]');
    await expect(slots.filter({ hasText: 'Добавьте фото или текст' })).toHaveCount(3);
    await page.getByLabel('Колонка 1', { exact: true }).selectOption('Фото');
    await chooseStudioPhoto(page, button(page, 'Фото колонки 1'), 2);
    const long = 'Север'.repeat(46);
    await page.getByLabel('Текст колонки 2').fill(long);
    await page.getByLabel('Текст колонки 3').fill('Новая серия');
    await page.getByLabel('Порядок на телефоне').selectOption('312');
    await panel(page, 'Холст');
    const slot = (id: number) => canvas.locator('[data-slot="' + id + '"]');
    async function verify(viewport: number) {
      const mobile = viewport === 390;
      await expect(page.locator('iframe')).toHaveCSS('width', viewport + 'px');
      await expect(slot(1).locator('img')).toBeVisible();
      await expect(slot(1).locator('[data-media-src]')).toHaveAttribute(
        'data-media-src',
        '/media/assets/2/content',
      );
      await expect(slot(2)).toHaveText(long);
      await expect(slot(3)).toHaveText('Новая серия');
      const boxes = await slots.evaluateAll((els) =>
        els.map((el) => ({
          id: el.getAttribute('data-slot'),
          ...el.getBoundingClientRect().toJSON(),
        })),
      );
      expect(boxes.map((box) => box.id).join('')).toBe(mobile ? '312' : '123');
      const [a, b, c] = boxes;
      if (mobile) {
        expect(a.bottom).toBeLessThanOrEqual(b.top);
        expect(b.bottom).toBeLessThanOrEqual(c.top);
        expect(b.width).toBeGreaterThan(300);
      } else {
        expect(a.right).toBeLessThanOrEqual(b.left);
        expect(b.right).toBeLessThanOrEqual(c.left);
        expect(a.top).toBe(c.top);
      }
      expect(await canvas.locator('body').evaluate((el) => el.scrollWidth)).toBe(viewport);
    }
    await verify(width);
    await button(page, 'На весь экран').click();
    for (const viewport of [width === 390 ? 1440 : 390, width]) {
      await page
        .getByRole('group', { name: 'Размер полноэкранного предпросмотра' })
        .getByRole('button', { name: viewport === 390 ? 'Телефон' : 'Компьютер' })
        .click();
      await verify(viewport);
    }
    await button(page, 'Закрыть предпросмотр').click();
    await panel(page, 'Настройки');
    for (const mode of ['50/50', 'Во всю ширину', '70/30']) {
      await layout.selectOption(mode);
      await expect(canvas.locator('.local-section h2')).toHaveText('Полевые заметки');
      await expect(slots).toHaveCount(0);
    }
    await layout.selectOption('Три колонки');
    await expect(slot(2)).toHaveText(long);
    await expect(slot(1).locator('[data-media-src]')).toHaveAttribute(
      'data-media-src',
      '/media/assets/2/content',
    );
    await expect(page.getByLabel('Порядок на телефоне')).toHaveValue('312');
  });

const videoID = 'local:video';
async function addVideo(page: Page) {
  await insert(page, 'Видео кампании', products);
  await page.getByLabel('Название видео').fill('Полевые заметки');
  await expect(frame(page).locator('.local-video h2')).toHaveText('Полевые заметки');
}
for (const width of [390, 1440])
  test('campaign video ' + width, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: 900 });
    const requests: string[] = [];
    page.on('request', (req) => {
      if (req.resourceType() === 'media' || req.url().includes('campaign.webm'))
        requests.push(req.url());
    });
    await page.goto('/studio/brands/1?tab=page');
    await addVideo(page);
    await check(page, [products, videoID]);
    await toTop(page, videoID);
    await check(page, [videoID, products]);
    const block = frame(page).locator('.local-video');
    const player = browserName === 'webkit' ? page.locator('.local-video-parent') : block;
    const video = player.locator('video');
    const play = player.getByRole('button', { name: 'Смотреть видео' });
    await expect(play).toBeVisible();
    await expect(video).toHaveAttribute('poster', '/media/assets/1/content');
    await expect(video).not.toHaveAttribute('src');
    await expect(video).toBeHidden();
    await expect(video).toHaveJSProperty('autoplay', false);
    await expect(video).toHaveJSProperty('playsInline', true);
    await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
    const size = () => video.evaluate((el) => [el.clientWidth, el.clientHeight]);
    const before = await size();
    expect(requests).toEqual([]);
    const clip = '**/local-tests/campaign.webm';
    await page.route(clip, (route) => route.fulfill({ status: 404 }));
    if (width === 390) await play.press('Enter');
    else await play.tap();
    await expect(player.getByRole('alert')).toContainText('Попробуйте ещё раз');
    expect(requests.length).toBeGreaterThan(0);
    await expect(video).not.toHaveAttribute('src');
    await expect(video).toBeHidden();
    expect(await size()).toEqual(before);
    await page.unroute(clip);
    if (width === 390) await play.tap();
    else await play.press('Enter');
    await expect(video).toBeVisible();
    await expect(video).toHaveJSProperty('controls', true);
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0);
    await expect(video).toHaveJSProperty('paused', false);
    await expect(player.getByRole('alert')).toHaveCount(0);
    expect(await size()).toEqual(before);
    await video.press('Space');
    await expect(video).toHaveJSProperty('paused', true);
    await video.press('Space');
    await expect(video).toHaveJSProperty('paused', false);
    await (await actions(page, videoID)).locator('[data-move="down"]').press('Enter');
    await check(page, [products, videoID]);
    await expect(block.locator('h2')).toHaveText('Полевые заметки');
  });

test('campaign video direct touch 390', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('campaign.webm')) requests.push(req.url());
  });
  await page.goto('/studio/brands/1?tab=page');
  await insert(page, 'Видео кампании', 'start');
  await panel(page, 'Холст');
  await expect(frame(page).locator('.local-video')).toBeVisible();
  const overlay = page.locator('.local-video-parent');
  const block = (await overlay.count()) ? overlay : frame(page).locator('.local-video');
  const video = block.locator('video');
  const play = block.getByRole('button', { name: 'Смотреть видео' });
  await expect(play).toBeInViewport();
  const box = (await play.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const target = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.className,
    [x, y],
  );
  expect(requests).toEqual([]);
  await page.touchscreen.tap(x, y);
  await expect.poll(() => requests.length, { message: 'Tap target: ' + target }).toBeGreaterThan(0);
  await expect(video).toHaveJSProperty('paused', false);
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0);
  const rect = (await video.boundingBox())!;
  // The native play/pause button is on the bottom bar, above the timeline in Chromium.
  const toggle = () =>
    page.touchscreen.tap(rect.x + 25, rect.y + rect.height - (browserName === 'webkit' ? 20 : 46));
  await toggle();
  await expect(video).toHaveJSProperty('paused', true);
  await toggle();
  await expect(video).toHaveJSProperty('paused', false);
  if (browserName === 'webkit') {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 60);
    await expect.poll(async () => (await video.boundingBox())!.y).toBeLessThan(rect.y - 20);
    const slot = frame(page).locator('.local-video-slot');
    await expect
      .poll(async () => Math.abs((await slot.boundingBox())!.y - (await video.boundingBox())!.y))
      .toBeLessThan(2);
  }
});

const demoClip = 'local-tests/campaign.webm';
const demoPoster = 'src/features/storefront/editorial/guest-cover.webp';
async function selectFiles(page: Page) {
  await page.getByLabel('Файл видео', { exact: true }).setInputFiles(demoClip);
  await page.getByLabel('Файл постера', { exact: true }).setInputFiles(demoPoster);
  await expect(page.getByText('campaign.webm', { exact: true })).toBeVisible();
  await expect(page.getByText('guest-cover.webp', { exact: true })).toBeVisible();
}
for (const width of [390, 1440])
  test('local campaign files ' + width, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const urls = new Set<string>();
      const create = URL.createObjectURL,
        revoke = URL.revokeObjectURL;
      URL.createObjectURL = (object) => {
        const url = create(object);
        if (object instanceof File) urls.add(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        urls.delete(url);
        revoke(url);
      };
      Object.assign(window, { fileUrls: urls });
    });
    const urls = () =>
      page.evaluate(() => Array.from(Reflect.get(window, 'fileUrls') as Set<string>));
    const media: string[] = [];
    page.on('request', (req) => {
      if (
        req.resourceType() === 'media' ||
        req.url().includes('campaign.webm') ||
        req.method() === 'PUT'
      )
        media.push(req.url());
    });
    await page.goto('/studio/brands/1?tab=page');
    await insert(page, 'Видео кампании', products);
    await selectFiles(page);
    await toTop(page, videoID);
    await check(page, [videoID, products]);
    const player =
      browserName === 'webkit'
        ? page.locator('.local-video-parent')
        : frame(page).locator('.local-video');
    const video = player.locator('video');
    const play = player.getByRole('button', { name: 'Смотреть видео' });
    await panel(page, 'Холст');
    await expect(play).toBeInViewport();
    await expect(video).toHaveAttribute('poster', /^blob:/);
    await expect(video).not.toHaveAttribute('src');
    const poster = await video.getAttribute('poster');
    expect(await urls()).toEqual([poster]);
    expect(media).toEqual([]);
    const box = (await play.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(video).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0);
    await video.press('Space');
    await expect(video).toHaveJSProperty('paused', true);

    const source = await video.getAttribute('src');
    expect(await urls()).toEqual([poster, source]);
    await panel(page, 'Настройки');
    const picture = page.getByLabel('Файл постера');
    const file = page.getByLabel('Файл видео');
    await picture.setInputFiles('src/features/storefront/editorial/home-landscape.webp');
    await expect(page.getByText('home-landscape.webp', { exact: true })).toBeVisible();
    await expect(video).not.toHaveAttribute('poster', poster!);
    await expect(video).toHaveAttribute('src', source!);
    const second = await video.getAttribute('poster');
    expect(await urls()).toEqual([source, second]);
    await file.setInputFiles({
      name: 'invalid.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('abc'),
    });
    await expect(page.getByRole('alert')).toContainText('MP4');
    await expect(video).toHaveAttribute('src', source!);
    await file.setInputFiles({
      name: 'broken.webm',
      mimeType: 'video/webm',
      buffer: Buffer.from('abc'),
    });
    await expect(video).not.toHaveAttribute('src');
    expect(await urls()).toEqual([second]);
    await picture.setInputFiles({
      name: 'bad.png',
      mimeType: 'image/png',
      buffer: Buffer.from('abc'),
    });
    await expect(page.getByRole('alert')).toContainText('открыть изображение');
    await expect(video).toHaveAttribute('poster', second!);
    await panel(page, 'Холст');
    await play.press('Enter');
    await expect(player.getByRole('alert')).toContainText('замените видео');
    await panel(page, 'Настройки');
    await button(page, 'Убрать видео').click();
    await expect(video).toHaveAttribute('poster', second!);
    expect(await urls()).toEqual([second]);
    await file.setInputFiles(demoClip);
    await button(page, 'Убрать постер').click();
    await expect(video).toHaveAttribute('poster', '/media/assets/1/content');
    await expect(page.getByText('campaign.webm', { exact: true })).toBeVisible();
    expect(await urls()).toEqual([]);
    await picture.setInputFiles(demoPoster);
    await expect(video).toHaveAttribute('poster', /^blob:/);
    await panel(page, 'Холст');
    await play.press('Enter');
    await expect(video).toHaveJSProperty('paused', false);
    await panel(page, 'Настройки');
    await button(page, 'Удалить блок видео').click();
    await expect(video).toHaveCount(0);
    expect(await urls()).toEqual([]);
    expect(media.filter((url) => !url.startsWith('blob:'))).toEqual([]);
  });

for (const width of [1440, 390])
  test('gallery library choices ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto('/studio/brands/1?tab=page');
    const library = page.getByRole('dialog', { name: 'Библиотека блоков' });
    const choices = library
      .getByRole('group', { name: 'Галерея', exact: true })
      .getByRole('button');
    const types = ['horizontal-gallery', 'vertical-gallery', 'editorial-grid'];
    for (const [index, type] of types.entries()) {
      await panel(page, 'Структура');
      await button(page, 'Добавить блок').click();
      await expect(choices).toHaveText(['Горизонтальная', 'Вертикальная', 'Редакционная сетка']);
      if (!index) {
        await expect(button(page, 'Добавить: Своя секция')).toBeVisible();
        await expect(button(page, 'Добавить: Фото и текст')).toBeVisible();
        const offsets = await library
          .locator('.studio-block-card')
          .evaluateAll((cards) =>
            cards.map((card) =>
              Math.round(
                card.querySelector('.studio-block-diagram')!.getBoundingClientRect().top -
                  card.getBoundingClientRect().top,
              ),
            ),
          );
        expect(new Set(offsets).size).toBe(1);
        await library.evaluate((el) => (el.scrollTop = el.scrollHeight));
        await expect(button(page, 'Закрыть')).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(library).toBeHidden();
        await button(page, 'Добавить блок').click();
      }
      await library.locator('select').selectOption(products);
      if (width === 390) await choices.nth(index).tap();
      else {
        await choices.first().focus();
        for (let i = 0; i < index; i++) await page.keyboard.press('Tab');
        await expect(choices.nth(index)).toBeFocused();
        await page.keyboard.press('Enter');
      }
      await expect(page.locator('[data-editor-block]').nth(1)).toHaveAttribute(
        'data-editor-block',
        type,
      );
    }
  });
