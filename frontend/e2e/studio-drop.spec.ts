import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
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
        const { brand, headers, products } = await seedCatalog(api, owner, 1);
        for (const tone of [55, 91])
          await uploadFixture(
            api,
            owner.token,
            { purpose: 'brand_editorial_image', brand_id: brand.id },
            tone,
          );
        const read = async () =>
          (await api.get('/api/brands/' + brand.id + '/page/manage', { headers })).json();
        const before = await read();
        await login(page, owner);
        await page.setViewportSize({ width: 1440, height: 940 });
        await page.goto('/studio/brands/' + brand.id + '?tab=page');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const add = button('Добавить блок');
        const starter = button(
          'Добавить шаблон: Дроп: вступление + ' + (type === 'collection' ? 'подборка' : 'образ'),
        );
        const rows = page.locator('[data-editor-block]');
        const original = before.draft.blocks.map((block: { type: string }) => block.type);
        const order = () =>
          rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-editor-block')));
        const insert = async () => {
          await add.click();
          await page
            .getByRole('combobox', { name: 'Вставить', exact: true })
            .selectOption(before.draft.blocks[0].id);
          await starter.click();
          await expect
            .poll(order)
            .toEqual([original[0], 'custom-section', type, ...original.slice(1)]);
        };
        await insert();
        await button('Отменить последнее действие').click();
        await expect.poll(order).toEqual(original);
        await insert();
        await add.click();
        await expect(starter).toBeDisabled();
        await expect(starter).toHaveAccessibleDescription(/уже есть «Своя секция»/);
        await page.keyboard.press('Escape');
        await button('Сохранить черновик').click();
        await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
        const saved = await read();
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
        await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();
        expect((await read()).published).toEqual(saved.draft);
        await guest.reload();
        await expect(guest.getByText('Новый дроп')).toBeVisible();
        if (type === 'collection') {
          await expect(guest.getByText('Вещи дропа')).toBeVisible();
          expect(saved.draft.blocks[2].content.product_ids).toEqual([products[0].id]);
        } else {
          await expect(guest.locator('[data-brand-block=shop-look]')).toBeVisible();
          expect(saved.draft.blocks[2].look.pins[0].product_id).toBe(products[0].id);
        }
      } finally {
        await guest.close();
        await api.dispose();
      }
    },
  );
}
