import { expect, test, type Locator } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';

const ids = (nodes: Locator, attr = 'data-block-id') =>
  nodes.evaluateAll((items, key) => items.map((item) => item.getAttribute(key)), attr);
test.use({ hasTouch: true });

test('shared layout opens on phone with a hint that focuses layout settings', async ({
  page,
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'hint');
  const { brand } = await seedCatalog(request, owner, 0);
  await login(page, owner);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/studio/brands/' + brand.id + '?tab=page');
  await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const hint = button('К настройкам макета');
  await expect(button('Телефон')).toHaveAttribute('aria-pressed', 'true');
  await expect(hint).toBeVisible();
  await hint.tap();
  await expect(button('Настройки')).toHaveAttribute('aria-pressed', 'true');
  const layout = page.getByRole('radiogroup', { name: 'Макет', exact: true });
  await expect(layout.getByRole('radio', { name: 'Отдельно для телефона' })).toBeFocused();
  await expect(layout.getByRole('radio', { name: 'Общий' })).toBeChecked();
  await button('Холст').tap();
  await expect(button('Телефон')).toBeVisible();
  await expect(hint).toHaveCount(0);
});

for (const empty of [false, true]) {
  test(
    'separate phone structure from ' + (empty ? 'empty' : 'desktop'),
    async ({ page, browser, baseURL, playwright }) => {
      requireMVP(baseURL);
      const api = await playwright.request.newContext({ baseURL });
      const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 900 } });
      try {
        const owner = await account(api, 'layout');
        const { brand, headers } = await seedCatalog(api, owner, 1);
        const path = '/api/brands/' + brand.id + '/page';
        const read = async () => (await api.get(path + '/manage', { headers })).json();
        const initial = await read();
        const { media_id } = await uploadFixture(
          api,
          owner.token,
          { purpose: 'brand_editorial_image', brand_id: brand.id },
          79,
        );
        const pair = {
          id: 'feature',
          type: 'photo-text',
          layout: 'photo-left',
          content: {
            source: 'editorial',
            text: 'Телефон',
            images: [{ media_id, ratio: 'square' }],
          },
          composition: { spacing: 'compact', mobile_order: 'text-first' },
        };
        const config = {
          ...initial.draft,
          schema_version: 4,
          blocks: [pair, initial.draft.blocks.find((b: { type: string }) => b.type === 'products')],
        };
        const seeded = await api.put(path + '/draft', {
          headers,
          data: { revision: initial.revision, config },
        });
        expect(seeded.status()).toBe(200);
        const publish = (revision: number) =>
          api.post(path + '/publish', { headers, data: { revision } });
        expect((await publish((await seeded.json()).revision)).status()).toBe(200);
        const original = ['feature', 'products'],
          reversed = ['products', 'feature'];
        await guest.goto('/brands/' + brand.slug);
        const publicBlocks = guest.locator('.brand-page-content [data-brand-block]');
        await expect.poll(() => ids(publicBlocks)).toEqual(original);
        await login(page, owner);
        await page.setViewportSize({ width: empty ? 390 : 1440, height: 940 });
        await page.goto('/studio/brands/' + brand.id + '?tab=page');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const rows = page.locator('[data-editor-id]');
        const structure = () => ids(rows, 'data-editor-id');
        const preview = page
          .frameLocator('iframe[title="Предпросмотр витрины"]')
          .locator('.brand-page-content [data-brand-block]');
        const open = async () => {
          if (!empty) await button('Телефон').click();
          await button('Структура').click();
        };
        const mode = (separate: boolean) =>
          page.getByRole('radio', {
            name: separate ? 'Отдельно для телефона' : 'Общий',
            exact: true,
          });
        const change = async (separate: boolean, start?: string) => {
          if (empty) await button('Настройки').click();
          await mode(separate).locator('..').click();
          if (start)
            await page
              .getByRole('dialog', { name: 'Отдельный макет для телефона' })
              .getByRole('button', { name: start, exact: true })
              .click();
          await expect(mode(start === 'Отмена' ? false : separate)).toBeChecked();
          if (empty) await button('Структура').click();
        };
        const write = async (live = false) => {
          const done = page.waitForResponse((r) =>
            r.url().endsWith(path + (live ? '/publish' : '/draft')),
          );
          await button(
            live
              ? empty
                ? 'Опубликовать'
                : 'Опубликовать оформление'
              : empty
                ? 'Сохранить'
                : 'Сохранить черновик',
          ).click();
          const response = await done;
          expect(response.status()).toBe(200);
          return response.json();
        };
        await open();
        if (!empty) {
          await expect(button('Закрыть подсказку')).toBeVisible();
          await button('Закрыть подсказку').click();
          await button('Компьютер').click();
          await button('Телефон').click();
          await expect(button('Закрыть подсказку')).toHaveCount(0);
        }
        const start = empty ? 'Начать с пустого макета' : 'Начать с версии компьютера';
        await change(true, 'Отмена');
        await expect.poll(structure).toEqual(original);
        await expect(button(start)).toHaveCount(0);
        expect((await read()).draft.phone_layout).toBeUndefined();
        await change(true, start);
        if (empty) {
          await expect(rows).toHaveCount(0);
          const state = await write();
          expect(state.draft.blocks).toEqual(config.blocks);
          expect(state.draft.phone_layout.block_ids).toEqual([]);
          expect((await publish(state.revision)).status()).toBe(400);
          await page.reload();
          await open();
          await expect(rows).toHaveCount(0);
          const add = page.getByRole('combobox', { name: 'Добавить на телефон' });
          await add.selectOption('feature');
          const feature = page.locator('[data-editor-id=feature]');
          await feature.locator('summary').click();
          await feature.getByRole('button', { name: /Убрать с телефона/ }).click();
          await expect(rows).toHaveCount(0);
          await add.selectOption('products');
          await add.selectOption('feature');
        } else {
          await expect.poll(structure).toEqual(original);
          const row = page.locator('[data-editor-id=feature]');
          await row.locator('summary').click();
          await row.locator('[data-move=down]').click();
          await expect.poll(() => ids(preview)).toEqual(reversed);
          await button('Компьютер').click();
          await expect.poll(() => ids(preview)).toEqual(original);
          await button('Телефон').click();
        }
        await expect.poll(structure).toEqual(reversed);
        const saved = await write();
        expect(saved.draft.blocks).toEqual(config.blocks);
        expect(saved.published).toEqual(config);
        await change(false);
        await expect.poll(structure).toEqual(original);
        const shared = await write();
        expect(shared.draft.phone_layout).toEqual({ mode: 'shared', block_ids: reversed });
        await page.reload();
        await open();
        await expect(button(start)).toHaveCount(0);
        await expect(
          page.getByRole('dialog', { name: 'Отдельный макет для телефона' }),
        ).toHaveCount(0);
        await expect.poll(structure).toEqual(original);
        await change(true);
        await expect.poll(structure).toEqual(reversed);
        await page
          .locator('[data-editor-id=feature]')
          .getByRole('button', { name: /Настроить/ })
          .click();
        const order = page.getByRole('combobox', { name: 'Порядок на телефоне' });
        await expect(order).toHaveValue('text-first');
        await order.selectOption({ label: 'Как на компьютере' });
        const reset = await write();
        expect(reset.draft.blocks[0].composition).toEqual({ spacing: 'compact' });
        expect(reset.draft.blocks[0].content).toEqual(pair.content);
        await page.reload();
        await open();
        await expect.poll(structure).toEqual(reversed);
        await guest.reload();
        await expect.poll(() => ids(publicBlocks)).toEqual(original);
        await write(true);
        await guest.reload();
        await expect.poll(() => ids(publicBlocks)).toEqual(reversed);
        for (const width of [551, 550, 551, 550]) {
          await guest.setViewportSize({ width, height: 900 });
          await expect.poll(() => ids(publicBlocks)).toEqual(width === 550 ? reversed : original);
        }
        await guest.setViewportSize({ width: 1440, height: 900 });
        await expect.poll(() => ids(publicBlocks)).toEqual(original);
        await guest.setViewportSize({ width: 390, height: 900 });
        await expect.poll(() => ids(publicBlocks)).toEqual(reversed);
        await change(false);
        await write();
        await guest.reload();
        await expect.poll(() => ids(publicBlocks)).toEqual(reversed);
        await write(true);
        await guest.reload();
        await expect.poll(() => ids(publicBlocks)).toEqual(original);
        await page.reload();
        await open();
        await change(true);
        await expect.poll(structure).toEqual(reversed);
      } finally {
        await guest.close();
        await api.dispose();
      }
    },
  );
}
