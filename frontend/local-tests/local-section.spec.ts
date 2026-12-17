import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import { chooseStudioPhoto } from '../e2e/studio-fixtures';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio/brands/1?tab=page');
  await expect(page.getByText('Локальный прототип', { exact: true })).toBeVisible();
});

async function add(page: Page) {
  await page.getByRole('button', { name: 'Добавить блок' }).click();
  await page.getByRole('button', { name: 'Добавить: Своя секция' }).click();
  return page.frameLocator('iframe').locator('.local-section');
}

test('edit a campaign and reuse library images and product tiles', async ({ page }) => {
  const section = await add(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(section.locator('h2')).toHaveText('Полевые заметки');
  await expect(section.locator('.local-copy > a')).toHaveAttribute('href', '/catalog?brand_id=1');
  await page.getByLabel('Заголовок', { exact: true }).fill('Маршрут');
  await expect(section.locator('h2')).toHaveText('Маршрут');
  await page.locator('.local-controls summary').click();
  await page.getByLabel('Выравнивание', { exact: true }).selectOption('По центру');
  await page.getByLabel('Отступы', { exact: true }).selectOption('Компактные');
  await page.getByLabel('Фон', { exact: true }).selectOption('Графит');
  await expect(section.locator('.local-copy')).toHaveCSS('align-items', 'center');
  await expect(section.locator('.local-copy')).toHaveCSS('padding-left', '22px');
  await expect(section).toHaveCSS('background-color', 'rgb(37, 38, 33)');
  await button('Заголовок ниже').press('Enter');
  await expect(section.locator('.local-copy > :first-child')).toHaveText(/Сняли/);
  await page.getByLabel('Добавить элемент').selectOption('product');
  await page.getByLabel('Вещь бренда').selectOption('2');
  await expect(section.locator('.product-tile h3')).toHaveText('Пальто «Берег»');
  await button('Удалить: Карточка товара').click();
  await expect(section.locator('.product-tile')).toHaveCount(0);
  await chooseStudioPhoto(page, button('Заменить фото'), 2);
  await expect(section.locator('.local-picture')).toHaveAttribute(
    'data-media-src',
    '/media/assets/2/content',
  );
  await button('Перенести фото вправо').click();
  await expect(section.locator('.local-picture')).toHaveCSS('order', '1');
  await button('Убрать фото').click();
  await expect(section.locator('.local-picture')).toHaveCount(0);
  await expect(button('Сохранить черновик')).toBeDisabled();
  await button('Удалить секцию').click();
  await expect(section).toHaveCount(0);
});

test('split, full bleed and stacked mobile use the same content', async ({ page }) => {
  const section = await add(page);
  const layout = page.getByLabel('Макет', { exact: true });
  const picture = section.locator('.local-picture');
  for (const [name, width] of [
    ['70/30', 1008],
    ['50/50', 720],
    ['Во всю ширину', 1440],
  ] as const) {
    await layout.selectOption(name);
    await expect(picture).toHaveCSS('width', width + 'px');
    expect(await section.evaluate((el) => el.ownerDocument.documentElement.scrollWidth)).toBe(1440);
    await expect(section.locator('h2')).toHaveText('Полевые заметки');
  }
  await page.getByLabel('Текст поверх фото').uncheck();
  await expect(section).toHaveAttribute('data-overlay', 'false');
  await page.getByLabel('Текст поверх фото').check();
  await page.getByRole('button', { name: 'Телефон' }).click();
  await expect(picture).toHaveCSS('width', '390px');
  for (const order of ['Фото первым', 'Текст первым']) {
    await page.getByLabel('На телефоне', { exact: true }).selectOption(order);
    await expect
      .poll(() =>
        section.evaluate(
          (el) =>
            el.querySelector('.local-picture')!.getBoundingClientRect().top <
            el.querySelector('.local-copy')!.getBoundingClientRect().top,
        ),
      )
      .toBe(order === 'Фото первым');
    await expect(section.locator('.local-copy > a')).toBeVisible();
    expect(await section.evaluate((el) => el.ownerDocument.documentElement.scrollWidth)).toBe(390);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Холст' }).click();
  await expect(section).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

for (const mixed of [false, true]) {
  test('ordinary draft and publish payloads with prototype ' + mixed, async ({ page }) => {
    const original = defaultBrandPage();
    const block = original.blocks.find((b) => b.type === 'products')!;
    const draft = {
      ...original,
      schema_version: 5,
      blocks: [{ ...block, composition: { spacing: 'compact' } }],
    };
    const bodies: unknown[] = [];
    await page.route('**/api/brands/1/page/{draft,publish}', (route) => {
      bodies.push(route.request().postDataJSON());
      const revision = 1 + bodies.length;
      return route.fulfill({
        json: {
          draft,
          published: draft,
          revision,
          published_revision: revision === 2 ? 1 : 3,
          media_ids: [1, 2, 3, 4],
          max_write_version: 5,
        },
      });
    });
    if (mixed) {
      await add(page);
      await page.getByLabel('Заголовок', { exact: true }).fill('Секретный черновик');
      await collection(page);
      await page.getByRole('button', { name: 'Структура', exact: true }).click();
      await page.locator('[data-editor-id="products"] .studio-outline__select').click();
    }
    if (!mixed) await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByLabel('Отступы секции').selectOption('compact');
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await page.getByRole('button', { name: 'Опубликовать оформление' }).click();
    await expect.poll(() => bodies).toEqual([{ revision: 1, config: draft }, { revision: 2 }]);
    await expect(page.frameLocator('iframe').getByText('Секретный черновик')).toHaveCount(
      mixed ? 1 : 0,
    );
    await page.reload();
    await expect(page.locator('[data-editor-id="products"]')).toBeVisible();
    await expect(page.frameLocator('iframe').locator('.local-section')).toHaveCount(0);
  });
}

test('blank fields without a photo show a hint', async ({ page }) => {
  const section = await add(page);
  await page.getByRole('button', { name: 'Убрать фото' }).click();
  for (const name of ['Заголовок', 'Текст', 'Кнопка'])
    await page.getByLabel(name, { exact: true }).fill('   ');
  await expect(section).toHaveText(/Добавьте фото или текст/);
});

test('section product survives catalog pagination', async ({ page }) => {
  const section = await add(page);
  await page.getByLabel('Добавить элемент').selectOption('product');
  const frame = page.frameLocator('iframe');
  const next = frame.getByRole('button', { name: 'Далее' });
  await next.scrollIntoViewIfNeeded();
  const pos = (await next.boundingBox())!;
  await page.mouse.click(pos.x + pos.width / 2, pos.y + pos.height / 2);
  await expect(frame.locator('.brand-page-products .product-tile h3').first()).toHaveText(
    'Парка «Лес»',
  );
  await expect(section.locator('.product-tile h3')).toHaveText('Плащ «Север»');
});

test('canvas handle, collapsed inspector and keyboard moves', async ({ page }) => {
  const section = await add(page);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByLabel('Заголовок', { exact: true }).fill('В пути');
  await page.getByLabel('Макет', { exact: true }).selectOption('50/50');
  await btn('Свернуть свойства').click();
  await page.locator('[data-handle-id="local:section"]').click();
  await expect(page.getByLabel('Макет', { exact: true })).toBeVisible();
  const order = () =>
    page
      .frameLocator('iframe')
      .locator('[data-block-id]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-block-id')));
  for (const down of [true, false]) {
    const grip = page.locator('[data-handle-id="local:section"]');
    await expect(grip).toBeVisible();
    const start = (await grip.boundingBox())!;
    const frame = (await page.locator('iframe').boundingBox())!;
    await page.mouse.move(start.x + 20, start.y + 16);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width / 2, frame.y + (down ? frame.height - 10 : 10), {
      steps: 10,
    });
    await expect(page.locator('.local-line')).toBeVisible();
    // The wider canvas needs edge scrolling to reach the next block's midpoint.
    await expect
      .poll(async () => {
        const products = (await page
          .frameLocator('iframe')
          .locator('[data-block-id=products]')
          .boundingBox())!;
        return products.y + products.height / 2 < frame.y + (down ? frame.height - 10 : 10);
      })
      .toBe(down);
    await page.mouse.up();
    await expect
      .poll(order)
      .toEqual(down ? ['products', 'local:section'] : ['local:section', 'products']);
    await expect(section.locator('h2')).toHaveText('В пути');
    await expect(section).toHaveAttribute('data-layout', '50/50');
  }
  await btn('Ниже').press('Enter');
  await expect.poll(order).toEqual(['products', 'local:section']);
  await btn('Выше').press('Space');
  await expect.poll(order).toEqual(['local:section', 'products']);
});

test('a tap away from the handle selects the section without moving it', async ({ page }) => {
  const section = await add(page);
  await page.getByRole('button', { name: 'Структура', exact: true }).click();
  await page.locator('[data-editor-id="products"] .studio-outline__select').click();
  await page.getByRole('button', { name: 'Свернуть свойства' }).click();
  await section.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  const photo = (await section.locator('.local-picture').boundingBox())!;
  await page.touchscreen.tap(photo.x + photo.width / 2, photo.y + photo.height / 2);
  await expect(page.getByLabel('Макет', { exact: true })).toBeVisible();
  await expect(page.locator('.local-line')).toHaveCount(0);
});

test('swiping the photo scrolls the phone preview', async ({ page, browserName }) => {
  const section = await add(page);
  await page.getByRole('button', { name: 'Телефон', exact: true }).click();
  await expect(section.locator('.local-picture')).toHaveCSS('width', '390px');
  const box = (await section.locator('.local-picture').boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height * 0.8;
  const scroll = () => section.evaluate((el) => el.ownerDocument.scrollingElement!.scrollTop);
  const start = await scroll();
  if (browserName === 'chromium') {
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++)
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y - i * 22 }],
      });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 150);
  }
  await expect.poll(scroll).toBeGreaterThan(start + 30);
  await expect(page.locator('.local-line')).toHaveCount(0);
  await expect(page.frameLocator('iframe').locator('[data-block-id]').first()).toHaveAttribute(
    'data-block-id',
    'local:section',
  );
});

async function collection(page: Page) {
  await page.getByRole('button', { name: 'Структура', exact: true }).click();
  await page.getByRole('button', { name: 'Добавить блок' }).click();
  await page.getByRole('button', { name: 'Добавить: Подборка товаров' }).click();
  await page.getByLabel('Заголовок подборки').fill('Для долгих прогулок');
  for (const id of ['1', '2', '3'])
    await page.getByLabel('Добавить товар', { exact: true }).selectOption(id);
  return page.frameLocator('iframe').locator('.local-collection');
}

test('collection keeps order, replacements and three brand cards across pages', async ({
  page,
}) => {
  await add(page);
  const picks = await collection(page);
  const names = picks.locator('.product-tile h3');
  await expect(picks.locator('h2')).toHaveText('Для долгих прогулок');
  await expect(names).toHaveText(['Плащ «Север»', 'Пальто «Берег»', 'Парка «Лес»']);
  await page.getByRole('button', { name: 'Товар 3 выше' }).press('Enter');
  await expect(names).toHaveText(['Плащ «Север»', 'Парка «Лес»', 'Пальто «Берег»']);
  await page.getByLabel('Товар 1', { exact: true }).selectOption('4');
  await page.getByRole('button', { name: 'Убрать товар 3' }).click();
  await expect(names).toHaveText(['Куртка «Линия»', 'Парка «Лес»']);
  await page.getByLabel('Добавить товар', { exact: true }).selectOption('1');
  const frame = page.frameLocator('iframe');
  const next = frame.getByRole('button', { name: 'Далее' });
  await next.scrollIntoViewIfNeeded();
  const box = (await next.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(frame.locator('.brand-page-products .product-tile h3').first()).toHaveText(
    'Парка «Лес»',
  );
  await expect(names).toHaveText(['Куртка «Линия»', 'Парка «Лес»', 'Плащ «Север»']);
  await expect(frame.locator('.local-section h2')).toHaveText('Полевые заметки');
  for (const width of [1440, 390]) {
    if (width === 390) await page.getByRole('button', { name: 'Телефон', exact: true }).click();
    await expect
      .poll(() => picks.evaluate((el) => el.ownerDocument.documentElement.scrollWidth))
      .toBe(width);
    const rows = await picks
      .locator('.product-tile')
      .evaluateAll((items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size);
    expect(rows).toBe(width === 390 ? 3 : 1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Заголовок подборки')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('collection excludes other brands and hidden products', async ({ page }) => {
  await page.route('**/api/products?**', async (route) => {
    const response = await route.fetch();
    const items = await response.json();
    items[0].brand_id = 99;
    items[1].status = 'hidden';
    await route.fulfill({ response, json: items });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Добавить блок' }).click();
  await page.getByRole('button', { name: 'Добавить: Подборка товаров' }).click();
  await expect(page.getByLabel('Добавить товар', { exact: true }).locator('option')).toHaveText([
    'Выберите вещь',
    'Парка «Лес»',
    'Куртка «Линия»',
  ]);
});
