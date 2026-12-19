import { expect, test } from '@playwright/test';
import { account, login, seedCatalog, requireMVP, noOverflow } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { studioSwipe, addStudioBlock, chooseStudioPhoto } from './studio-fixtures';
import { money } from '../src/lib/format';

test.use({ hasTouch: true });
test('photo-first look, canvas pins and explicit publication', async ({
  page,
  browser,
  browserName,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const guest = await browser.newPage({ baseURL, hasTouch: true });
  try {
    const owner = await account(api, 'look');
    const { brand, products, headers } = await seedCatalog(api, owner, 2);
    const { media_id } = await uploadFixture(
      api,
      owner.token,
      { purpose: 'brand_editorial_image', brand_id: brand.id },
      85,
    );
    const path = '/api/brands/' + brand.id + '/page';
    const read = async () => (await api.get(path + '/manage', { headers })).json();
    const media = '/api/media/assets/' + media_id + '/content';
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await addStudioBlock(page, 'shop-look');
    await chooseStudioPhoto(
      page,
      page.getByRole('button', { name: /^(Добавить|Заменить) фото$/ }),
      media_id,
    );
    const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    await expect(preview.locator('.shop-look .look-photo img')).toBeVisible();
    await expect(preview.getByText('Выберите хотя бы одну вещь')).toBeVisible();
    const save = async () => {
      await page.getByRole('button', { name: 'Сохранить черновик' }).click();
      await expect(
        page.getByText('Черновик сохранён. Витрина не изменилась', { exact: true }),
      ).toBeVisible();
    };
    const publish = page.getByRole('button', { name: 'Опубликовать оформление' });
    await save();
    await expect(publish).toBeDisabled();
    const state = await read();
    expect(
      (await api.post(path + '/publish', { headers, data: { revision: state.revision } })).status(),
    ).toBe(400);
    await page.reload();
    await expect(preview.locator('.shop-look .look-photo img')).toBeVisible();
    expect((await guest.request.get(media)).status()).toBe(404);
    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-block=shop-look]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    for (const product of products) {
      await page.getByLabel('Добавить товар', { exact: true }).selectOption(String(product.id));
      const place = page.getByRole('button', { name: 'Поставить метку на фото' });
      await expect(place.locator('img')).toBeVisible();
      const box = (await place.boundingBox())!;
      const fraction = product === products[0] ? 0.54 : 0.32;
      await place.click({ position: { x: box.width * fraction, y: box.height * fraction } });
    }
    await page.getByLabel('Кадр на телефоне').selectOption('1:1');
    const pins = page.locator('.shop-pins button');
    await expect(pins.first()).toBeVisible();
    const a = (await pins.first().boundingBox())!;
    await page.mouse.move(a.x + 20, a.y + 20);
    await page.mouse.down();
    await page.mouse.move(a.x + 55, a.y + 20, { steps: 5 });
    await page.mouse.up();
    await pins.first().press('ArrowRight');
    await expect(pins.first()).toContainText(products[0].name);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByRole('button', { name: 'Холст' }).tap();
    await page.getByRole('button', { name: 'Телефон', exact: true }).tap();
    const photo = preview.locator('.shop-look .look-photo img');
    await photo.scrollIntoViewIfNeeded();
    await expect(pins.nth(1)).toBeVisible();
    const swipe = studioSwipe(page, browserName);
    const pin = (await pins.nth(1).boundingBox())!;
    await swipe(pin.x + 20, pin.y + 20, pin.x - 18, pin.y + 20);
    await expect(pins.nth(1)).toContainText(products[1].name);
    const rect = (await photo.boundingBox())!;
    const scroll = () => photo.evaluate((el) => el.ownerDocument.scrollingElement!.scrollTop);
    const before = await scroll();
    const x = rect.x + rect.width * 0.8,
      y = rect.y + rect.height * 0.7;
    await swipe(x, y, x, y - 85);
    await expect.poll(scroll).toBeGreaterThan(before);
    await page.getByRole('button', { name: 'Настройки' }).tap();
    await page.setViewportSize({ width: 1440, height: 940 });
    await save();
    const saved = await read();
    const look = saved.draft.blocks.find((b: { type: string }) => b.type === 'shop-look').look;
    expect(look.pins[0].x).toBeGreaterThan(0.55);
    expect(look.pins[1].x).toBeLessThan(0.45);
    expect(saved.published).toBeNull();
    await page.reload();
    await expect(preview.locator('.shop-look .look-photo img')).toBeVisible();
    expect((await guest.request.get(media)).status()).toBe(404);
    await publish.click();
    await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    expect((await read()).published).toEqual(saved.draft);
    await guest.goto('/brands/' + brand.slug);
    const item = guest.locator('.shop-look');
    const targets = item.locator('.shop-pins button');
    for (const width of [1440, 390]) {
      await guest.setViewportSize({ width, height: 900 });
      await expect(targets.nth(1)).toBeVisible();
      await targets.nth(1).tap();
      await expect(targets.nth(1)).toContainText(products[1].name);
      await expect(targets.nth(1)).toContainText(money(products[1].price_kopecks));
      await targets.first().focus();
      await expect(targets.first()).toContainText(products[0].name);
      await expect(item.locator('li:visible')).toHaveCount(width === 390 ? 1 : 2);
      await expect
        .poll(async () => {
          const r = (await item.locator('.look-photo img').boundingBox())!;
          const b = (await targets.first().boundingBox())!;
          return Math.abs((b.x + b.width / 2 - r.x) / r.width - look.pins[0].x);
        })
        .toBeLessThan(0.01);
      await expect
        .poll(async () => {
          const r = (await item.locator('.look-photo img').boundingBox())!;
          const b = (await targets.nth(1).boundingBox())!;
          // The fixture is 4:5. A square cover crop removes equal strips at top and bottom.
          const expected = r.height / 2 + (look.pins[1].y - 0.5) * r.width * 1.25;
          return Math.abs(b.y + b.height / 2 - r.y - expected);
        })
        .toBeLessThan(2);
      await noOverflow(guest);
    }
    expect(
      (
        await api.post('/api/products/' + products[0].id + '/unpublish', { headers, data: {} })
      ).ok(),
    ).toBe(true);
    await guest.reload();
    await expect(targets).toHaveCount(1);
    await expect(item).toContainText(products[1].name);
    await expect(item).not.toContainText(products[0].name);
    await expect(guest.locator('[data-brand-block=products]')).toBeVisible();

    // The catalog changed while Studio was open. Save a different block.
    await addStudioBlock(page, 'text');
    const copy = 'Новая заметка в черновике';
    await page.getByLabel('Текст', { exact: true }).fill(copy);
    await save();
    const warning = page.getByText(/Уберите или замените недоступный товар/);
    await expect(warning).toBeVisible();
    await expect(publish).toBeDisabled();
    await page.reload();
    await expect(warning).toBeVisible();
    await expect(preview.getByText(copy)).toBeVisible();
    const retained = await read();
    expect(
      retained.draft.blocks.find((b: { type: string }) => b.type === 'shop-look').look,
    ).toEqual(look);
    expect(retained.published).toEqual(saved.draft);
    expect(
      (
        await api.post(path + '/publish', { headers, data: { revision: retained.revision } })
      ).status(),
    ).toBe(400);
    expect((await read()).published).toEqual(saved.draft);
    await guest.reload();
    await expect(targets).toHaveCount(1);
    await expect(guest.getByText(copy)).toHaveCount(0);
    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-block=shop-look]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await expect(page.getByLabel('Товар 1', { exact: true }).locator('option:checked')).toHaveText(
      'Товар недоступен',
    );
    await page.getByRole('button', { name: 'Убрать товар 1', exact: true }).click();
    await save();
    await expect(warning).toHaveCount(0);
    await publish.click();
    await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.getByText(copy)).toBeVisible();
    await expect(targets).toHaveCount(1);
  } finally {
    await guest.close();
    await api.dispose();
  }
});
