import { expect, test, type Locator } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';

async function order(pair: Locator) {
  return pair.evaluate((el) => {
    const photo = el.querySelector('.composition-pair__visual')!.getBoundingClientRect();
    const copy = el.querySelector('.composition-pair__copy')!.getBoundingClientRect();
    if (photo.right <= copy.left) return 'photo-left';
    if (copy.right <= photo.left) return 'photo-right';
    return photo.top < copy.top ? 'photo-first' : 'text-first';
  });
}

test('phone order inherits, overrides and resets independently of the published photo and text', async ({
  page,
  browser,
  baseURL,
  playwright,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 900 } });
  try {
    const owner = await account(api, 'order');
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
      layout: 'photo-right',
      content: {
        source: 'editorial',
        text: 'Текст рядом с фото',
        images: [{ media_id, ratio: 'square' }],
      },
      composition: { spacing: 'compact' },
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
    expect(
      (
        await api.post(path + '/publish', {
          headers,
          data: { revision: (await seeded.json()).revision },
        })
      ).status(),
    ).toBe(200);
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const selector = '[data-block-id=feature] .composition-pair';
    const preview = page.frameLocator('iframe[title="Предпросмотр витрины"]').locator(selector);
    const live = guest.locator(selector);
    const select = page.getByRole('combobox', { name: 'Порядок на телефоне' });
    const open = async () => {
      await button('Структура').click();
      await page
        .locator('[data-editor-id=feature]')
        .getByRole('button', { name: /Настроить/ })
        .click();
    };
    const write = async (publish = false) => {
      const done = page.waitForResponse((r) =>
        r.url().endsWith(path + (publish ? '/publish' : '/draft')),
      );
      await button(publish ? 'Опубликовать оформление' : 'Сохранить черновик').click();
      expect((await done).status()).toBe(200);
    };
    await guest.goto('/brands/' + brand.slug);
    await expect.poll(() => order(live)).toBe('photo-first');
    await open();
    await expect(select).toHaveCount(0);
    await expect.poll(() => order(preview)).toBe('photo-right');
    await button('Телефон').click();
    await expect(select).toHaveValue('');
    await expect.poll(() => order(preview)).toBe('photo-first');
    await select.selectOption('text-first');
    await expect.poll(() => order(preview)).toBe('text-first');
    await button('Компьютер').click();
    await expect.poll(() => order(preview)).toBe('photo-right');
    await write();
    await page.reload();
    await open();
    await button('Телефон').click();
    await expect(select).toHaveValue('text-first');
    await guest.reload();
    await expect.poll(() => order(live)).toBe('photo-first');
    await write(true);
    await guest.reload();
    await expect.poll(() => order(live)).toBe('text-first');
    await guest.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => order(live)).toBe('photo-right');
    await guest.setViewportSize({ width: 390, height: 900 });
    await select.selectOption('photo-first');
    await expect.poll(() => order(preview)).toBe('photo-first');
    await write();
    expect((await read()).draft.blocks[0].composition.mobile_order).toBe('photo-first');
    await select.selectOption({ label: 'Как на компьютере' });
    await write();
    expect((await read()).draft.blocks[0]).toEqual(pair);
    await page.reload();
    await open();
    await button('Телефон').click();
    await expect(select).toHaveValue('');
    await expect.poll(() => order(preview)).toBe('photo-first');
    await guest.reload();
    await expect.poll(() => order(live)).toBe('text-first');
    await write(true);
    await guest.reload();
    await expect.poll(() => order(live)).toBe('photo-first');

    await button('Компьютер').click();
    await page.getByRole('radio', { name: 'Текст сверху', exact: true }).check();
    await expect.poll(() => order(preview)).toBe('text-first');
    await button('Телефон').click();
    await expect.poll(() => order(preview)).toBe('text-first');
    await page.setViewportSize({ width: 390, height: 900 });
    await button('Настройки').click();
    await select.selectOption('photo-first');
    await button('Холст').click();
    await expect.poll(() => order(preview)).toBe('photo-first');
    await button('Настройки').click();
    await select.selectOption({ label: 'Как на компьютере' });
    await button('Холст').click();
    await expect.poll(() => order(preview)).toBe('text-first');
  } finally {
    await guest.close();
    await api.dispose();
  }
});
