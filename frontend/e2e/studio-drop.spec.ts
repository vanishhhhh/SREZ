import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { chooseStudioPhoto } from './studio-fixtures';
import { uploadFixture } from './media-fixture';

for (const type of ['collection', 'shop-look']) {
  test(
    'editorial Drop inserts and publishes a pair with ' + type,
    async ({ page, browser, playwright, baseURL }) => {
      requireMVP(baseURL);
      const api = await playwright.request.newContext({ baseURL });
      const guest = await browser.newPage({ baseURL });
      try {
        const owner = await account(api, 'starter');
        const { brand, headers, products } = await seedCatalog(api, owner, 3);
        const photos: number[] = [];
        for (const tone of [55, 91, 123])
          photos.push(
            (
              await uploadFixture(
                api,
                owner.token,
                { purpose: 'brand_editorial_image', brand_id: brand.id },
                tone,
              )
            ).media_id,
          );
        const read = async () =>
          (await api.get('/api/brands/' + brand.id + '/page/manage', { headers })).json();
        const before = await read();
        await login(page, owner);
        await page.setViewportSize({ width: 1440, height: 940 });
        await page.goto('/studio/brands/' + brand.id + '?tab=page');
        await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const add = button('Добавить блок');
        const starter = button(
          type === 'collection'
            ? 'С подборкой — добавить шаблон “Дроп”'
            : 'С образом — добавить шаблон “Дроп”',
        );
        const rows = page.locator('[data-editor-block]');
        const original = before.draft.blocks.map((block: { type: string }) => block.type);
        const order = () =>
          rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-editor-block')));
        const insert = async () => {
          await button('Структура').click();
          await add.click();
          await page
            .getByRole('combobox', { name: 'Куда вставить', exact: true })
            .selectOption(before.draft.blocks[0].id);
          await starter.click();
          await expect
            .poll(order)
            .toEqual([original[0], 'custom-section', type, ...original.slice(1)]);
        };
        await insert();
        await button('Структура').click();
        await button('Отменить последнее действие').click();
        await expect.poll(order).toEqual(original);
        await insert();
        await button('Структура').click();
        await add.click();
        await expect(starter).toBeDisabled();
        await expect(starter).toHaveAccessibleDescription(/уже есть «Своя секция»/);
        await page.keyboard.press('Escape');
        await button('Сохранить черновик').click();
        await expect(
          page.getByText('Черновик сохранён. Витрина не изменилась', { exact: true }),
        ).toBeVisible();
        const empty = await read();
        expect(empty.draft.blocks[1].custom.photo).toBeFalsy();
        const feature = empty.draft.blocks[2];
        expect(feature.content.product_ids ?? []).toEqual([]);
        if (type === 'shop-look') {
          expect(feature.look.photo).toBeFalsy();
          expect(feature.look.pins).toEqual([]);
          await expect(button('Опубликовать оформление')).toBeDisabled();
        }
        await button('Настройки').click();
        await chooseStudioPhoto(
          page,
          page.getByRole('button', { name: /^(Выбрать|Заменить) фото$/ }),
          photos[1],
        );
        await page.getByRole('button', { name: 'Структура', exact: true }).click();
        await page
          .locator('[data-editor-block=' + type + ']')
          .getByRole('button', { name: /Настроить/ })
          .click();
        if (type === 'shop-look') {
          await chooseStudioPhoto(
            page,
            page.getByRole('button', { name: /^(Выбрать|Заменить) фото$/ }),
            photos[2],
          );
          const frame = page.frameLocator('iframe[title="Предпросмотр витрины"]');
          await expect(frame.locator('.shop-look .look-photo img')).toBeVisible();
          await expect(frame.getByText('Выберите хотя бы одну вещь')).toBeVisible();
          await button('Сохранить черновик').click();
          await expect.poll(async () => (await read()).draft.blocks[2].look.photo).toBe(photos[2]);
          await expect(button('Опубликовать оформление')).toBeDisabled();
        }
        const pick = page.getByLabel('Добавить товар', { exact: true });
        await pick.selectOption(String(products[1].id));
        if (type === 'shop-look') {
          const place = button('Поставить метку на фото');
          await expect(place).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(button('Опубликовать оформление')).toBeDisabled();
          await pick.selectOption(String(products[1].id));
          await place.press('ArrowRight');
        }
        await button('Сохранить черновик').click();
        await expect
          .poll(async () => {
            const block = (await read()).draft.blocks[2];
            return type === 'shop-look'
              ? block.look.pins[0]?.product_id
              : block.content.product_ids?.[0];
          })
          .toBe(products[1].id);
        const saved = await read();
        expect(saved.draft.blocks[1].custom.photo).toBe(photos[1]);
        if (type === 'shop-look')
          expect(saved.draft.blocks[2].look.pins).toEqual([
            { product_id: products[1].id, x: 0.51, y: 0.5 },
          ]);
        expect(saved.draft.blocks.map((block: { type: string }) => block.type)).toEqual(
          await order(),
        );
        expect(saved.published).toEqual(before.published);
        await guest.goto('/brands/' + brand.slug);
        await expect(guest.locator('[data-brand-block=products]')).toBeVisible();
        await expect(guest.getByText('Новый дроп')).toHaveCount(0);
        await page.reload();
        await expect
          .poll(order)
          .toEqual([original[0], 'custom-section', type, ...original.slice(1)]);
        await button('Опубликовать оформление').click();
        await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
        expect((await read()).published).toEqual(saved.draft);
        await guest.reload();
        await expect(guest.getByText('Новый дроп')).toBeVisible();
        if (type === 'collection') {
          await expect(guest.getByText('Вещи дропа')).toBeVisible();
          expect(saved.draft.blocks[2].content.product_ids).toEqual([products[1].id]);
        } else {
          await expect(guest.locator('[data-brand-block=shop-look]')).toBeVisible();
          expect(saved.draft.blocks[2].look.pins[0].product_id).toBe(products[1].id);
        }
      } finally {
        await guest.close();
        await api.dispose();
      }
    },
  );
}
