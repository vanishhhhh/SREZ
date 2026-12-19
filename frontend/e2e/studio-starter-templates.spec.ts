import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { chooseStudioPhoto } from './studio-fixtures';

const templates = [
  { name: 'Минимал', types: ['hero', 'products', 'contacts'] },
  { name: 'Каталог', types: ['products', 'hero', 'contacts'] },
  { name: 'История бренда', types: ['hero', 'story', 'products', 'contacts'] },
];

for (const template of templates) {
  test(
    'starter template: ' + template.name,
    async ({ page, browser, playwright, baseURL }, info) => {
      requireMVP(baseURL);
      const api = await playwright.request.newContext({ baseURL });
      const guest = await browser.newPage({ baseURL });
      try {
        const owner = await account(api, 'theme');
        // New disposable brands exercise both a real catalog and its empty state.
        const { brand, headers } = await seedCatalog(
          api,
          owner,
          template.name === 'Каталог' ? 1 : 0,
        );
        expect(
          (
            await api.patch('/api/brands/' + brand.id, {
              headers,
              data: {
                name: '15000',
                contacts: {
                  email: owner.username + '@example.test',
                  website_url: '',
                  telegram_url: '',
                },
              },
            })
          ).status(),
        ).toBe(200);
        await uploadFixture(api, owner.token, { purpose: 'brand_banner', brand_id: brand.id }, 87);
        const storyPhoto =
          template.name === 'История бренда'
            ? (
                await uploadFixture(
                  api,
                  owner.token,
                  { purpose: 'brand_editorial_image', brand_id: brand.id },
                  120,
                )
              ).media_id
            : undefined;
        const path = '/api/brands/' + brand.id + '/page';
        const read = async () => (await api.get(path + '/manage', { headers })).json();
        const initial = await read();
        const publicBlocks = guest.locator('.brand-page-content [data-brand-block]');
        const publicIDs = () =>
          publicBlocks.evaluateAll((items) =>
            items.map((item) => item.getAttribute('data-block-id')),
          );
        await guest.goto('/brands/' + brand.slug);
        await expect(publicBlocks.first()).toBeVisible();
        const before = await publicIDs();
        await login(page, owner);
        await page.setViewportSize({ width: 1440, height: 940 });
        await page.goto('/studio/brands/' + brand.id + '?tab=page');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const picker = page.getByRole('dialog', { name: 'Шаблоны страницы' });
        const rows = page.locator('[data-editor-block]');
        const order = () =>
          rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-editor-block')));
        const writes: string[] = [];
        page.on('request', (request) => {
          if (request.url().includes(path) && ['PUT', 'POST'].includes(request.method()))
            writes.push(request.url());
        });
        const open = async () => {
          await button('Выбрать шаблон').click();
          await picker
            .getByRole('button', { name: 'Предпросмотр шаблона «' + template.name + '»' })
            .click();
        };
        const notice = page.getByRole('heading', { name: 'С чего начнём?' });
        await expect(
          page.getByRole('heading', { name: 'Студия бренда 15000', exact: true }),
        ).toBeVisible();
        await expect(notice).toBeVisible();
        await expect(page.locator('iframe')).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'Вернуться в кабинет' })).toBeVisible();
        await page.screenshot({ path: info.outputPath('notice-desktop.png') });
        await open();
        const preview = picker.frameLocator('iframe[title="Предпросмотр витрины"]');
        const previewBlocks = preview.locator('[data-brand-block]');
        await expect
          .poll(() =>
            previewBlocks.evaluateAll((items) =>
              items.map((item) => item.getAttribute('data-brand-block')),
            ),
          )
          .toEqual(template.types);
        await expect(preview.getByRole('banner', { name: 'Шапка витрины' })).toBeVisible();
        await page.screenshot({ path: info.outputPath('picker-desktop.png'), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        await picker.getByRole('button', { name: 'Телефон', exact: true }).click();
        await expect(picker.locator('.brand-builder__frame--mobile')).toBeVisible();
        expect(
          await picker.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1),
        ).toBe(true);
        await page.screenshot({ path: info.outputPath('picker-phone.png'), fullPage: true });
        await picker.getByRole('button', { name: 'Назад', exact: true }).click();
        await expect(picker).toHaveCount(0);
        expect(await read()).toEqual(initial);
        expect(writes).toEqual([]);
        await page.setViewportSize({ width: 1440, height: 940 });
        await expect(notice).toBeVisible();
        await expect(page.locator('iframe')).toHaveCount(0);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({ path: info.outputPath('notice-phone.png') });
        await open();
        await expect(picker.locator('.brand-builder__frame--mobile')).toBeVisible();
        await expect(picker.getByRole('button', { name: 'Применить шаблон' })).toBeInViewport({
          ratio: 1,
        });
        await picker.getByRole('button', { name: 'Закрыть' }).click();
        await expect(notice).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 940 });
        // Explicit apply is a local editor mutation, not a save or publish.
        await open();
        await picker.getByRole('button', { name: 'Применить шаблон', exact: true }).click();
        await button('Структура').click();
        await expect.poll(order).toEqual(template.types);
        expect(await read()).toEqual(initial);
        expect(writes).toEqual([]);
        await expect(button('Выбрать шаблон')).toHaveCount(0);

        await button('Отменить последнее действие').click();
        await expect(notice).toBeVisible();
        await open();
        await picker.getByRole('button', { name: 'Применить шаблон', exact: true }).click();
        await button('Структура').click();
        await expect.poll(order).toEqual(template.types);

        // Ordinary settings and ordering remain editable after applying every starter.
        await rows.locator('button[aria-label^="Настроить"]').first().click();
        await page.getByRole('combobox', { name: 'Позиция блока', exact: true }).selectOption('1');
        await button('Структура').click();
        const hero = page.locator('[data-editor-block="hero"]');
        await hero.getByRole('button', { name: /Настроить/ }).click();
        await page
          .getByRole('combobox', { name: 'Высота обложки', exact: true })
          .selectOption('medium');
        if (storyPhoto) {
          await button('Структура').click();
          await page
            .locator('[data-editor-block="story"]')
            .getByRole('button', { name: /Настроить/ })
            .click();
          await chooseStudioPhoto(
            page,
            page.getByRole('button', { name: /^Библиотека фото 1,/ }),
            storyPhoto,
          );
        }
        await button('Сохранить черновик').click();
        await expect(
          page.getByText('Черновик сохранён. Витрина не изменилась', { exact: true }),
        ).toBeVisible();
        const saved = await read();
        expect(saved.revision).toBe(1);
        expect(saved.published).toBeNull();
        expect(
          saved.draft.blocks.find((b: { type: string }) => b.type === 'hero').content.size,
        ).toBe('medium');
        expect(saved.draft.blocks[1].type).toBe(template.types[0]);
        if (storyPhoto)
          expect(
            saved.draft.blocks.find((b: { type: string }) => b.type === 'story').content.images[0]
              .media_id,
          ).toBe(storyPhoto);
        expect(
          saved.draft.blocks.every(
            (b: { content: { product_ids?: number[] } }) => !b.content.product_ids,
          ),
        ).toBe(true);
        await guest.reload();
        await expect.poll(publicIDs).toEqual(before);
        await page.reload();
        await expect(button('Выбрать шаблон')).toHaveCount(0);
        await expect(button('Опубликовать оформление')).toBeEnabled();
        expect((await read()).draft).toEqual(saved.draft);
        await button('Опубликовать оформление').click();
        await expect.poll(async () => (await read()).published_revision).toBe(saved.revision + 1);
        expect((await read()).published).toEqual(saved.draft);
        await guest.reload();
        await expect.poll(publicIDs).toEqual(saved.draft.blocks.map((b: { id: string }) => b.id));
        await guest.setViewportSize({ width: 390, height: 844 });
        await expect(publicBlocks.first()).toBeVisible();
        if (storyPhoto) {
          const image = guest.locator('.brand-story-section img');
          await expect(image).toBeVisible();
          await expect
            .poll(() =>
              image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
            )
            .toBe(true);
        }
        await guest.screenshot({ path: info.outputPath('published-phone.png'), fullPage: true });
      } finally {
        await guest.close();
        await api.dispose();
      }
    },
  );
}

test('blank start and Escape leave the draft intact; phone layouts are protected', async ({
  page,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  try {
    const owner = await account(api, 'blank');
    const { brand, headers } = await seedCatalog(api, owner, 0);
    const path = '/api/brands/' + brand.id + '/page';
    const read = async () => (await api.get(path + '/manage', { headers })).json();
    const initial = await read();
    await login(page, owner);
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    const choose = page.getByRole('button', { name: 'Выбрать шаблон', exact: true });
    await choose.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Шаблоны страницы' })).toHaveCount(0);
    await expect(choose).toBeFocused();
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await expect(page.locator('[data-editor-block]')).toHaveCount(initial.draft.blocks.length);
    await expect(choose).toHaveCount(0);
    expect(await read()).toEqual(initial);
    const config = {
      ...initial.draft,
      phone_layout: {
        mode: 'separate',
        block_ids: initial.draft.blocks.map((b: { id: string }) => b.id),
      },
    };
    expect(
      (await api.put(path + '/draft', { headers, data: { revision: 0, config } })).status(),
    ).toBe(200);
    await page.reload();
    await expect(page.locator('.studio-workspace__grid')).toBeVisible();
    await expect(choose).toHaveCount(0);
    expect((await read()).draft.phone_layout).toEqual(config.phone_layout);
  } finally {
    await api.dispose();
  }
});
