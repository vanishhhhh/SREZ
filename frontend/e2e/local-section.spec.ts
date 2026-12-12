import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { defaultBrandPage } from '../src/lib/brand-page';
import { chooseStudioPhoto } from './studio-fixtures';

test.beforeEach(async ({ baseURL, page }) => {
  test.skip(baseURL !== 'http://127.0.0.1:5196', 'Run node scripts/section.mjs on loopback');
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
  await page.getByRole('button', { name: 'Открыть предпросмотр' }).click();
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
      await page.locator('[data-editor-id="products"] .studio-outline__select').click();
    }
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
