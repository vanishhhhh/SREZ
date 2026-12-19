import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { stylePanel } from './studio-fixtures';
import { uploadFixture } from './media-fixture';

test('legacy storefront, draft glass, publication and explicit reset', async ({
  request,
  page,
  baseURL,
  browser,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'glass');
  const { brand, headers } = await seedCatalog(request, owner, 1);
  await uploadFixture(request, owner.token, { purpose: 'brand_banner', brand_id: brand.id }, 83);
  expect(
    (
      await request.patch('/api/brands/' + brand.id, { headers, data: { name: 'Тихая линия' } })
    ).ok(),
  ).toBe(true);
  const path = '/api/brands/' + brand.id + '/page';
  const read = async () => (await request.get(path + '/manage', { headers })).json();
  const initial = await read();
  expect(initial.draft.surface).toBeUndefined();
  const put = (revision: number, config: unknown) =>
    request.put(path + '/draft', { headers, data: { revision, config } });
  for (const surface of [null, '', 'glass', 'LIQUID', false, {}])
    expect((await put(initial.revision, { ...initial.draft, surface })).status()).toBe(400);
  const legacy = await put(initial.revision, initial.draft);
  expect(legacy.status()).toBe(200);
  expect(
    (
      await request.post(path + '/publish', {
        headers,
        data: { revision: (await legacy.json()).revision },
      })
    ).ok(),
  ).toBe(true);
  const visitor = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const preview = page
      .frameLocator('iframe[title="Предпросмотр витрины"]')
      .locator('.brand-page-content');
    const guest = async (glass: boolean) => {
      await visitor.goto('/brands/' + brand.slug);
      for (const selector of ['.brand-page-content', '.header--site']) {
        const target = visitor.locator(selector);
        await expect(target).toBeVisible();
        if (glass) await expect(target).toHaveAttribute('data-surface', 'liquid-glass');
        else await expect(target).not.toHaveAttribute('data-surface', 'liquid-glass');
      }
    };
    const write = async (publish = false) => {
      const done = page.waitForResponse((r) =>
        r.url().endsWith(path + (publish ? '/publish' : '/draft')),
      );
      await button(publish ? 'Опубликовать оформление' : 'Сохранить черновик').click();
      const response = await done;
      expect(response.status()).toBe(200);
      return response.json();
    };
    await guest(false);
    await stylePanel(page);
    await expect(button('Обычный')).toHaveAttribute('aria-pressed', 'true');
    await button('Liquid Glass').click();
    await expect(preview).toHaveAttribute('data-surface', 'liquid-glass');
    await page.screenshot({ path: info.outputPath('studio.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await stylePanel(page);
    await expect(button('Liquid Glass')).toBeVisible();
    await page.screenshot({ path: info.outputPath('studio-phone.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    const saved = await write();
    expect(saved.draft.surface).toBe('liquid-glass');
    const stale = await put(saved.revision, initial.draft);
    expect(stale.status()).toBe(409);
    expect((await stale.json()).error).toBe('brand page surface required');
    expect((await read()).revision).toBe(saved.revision);
    await page.reload();
    await stylePanel(page);
    await expect(button('Liquid Glass')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('textbox', { name: 'Фон', exact: true }).fill('#eceae4');
    expect((await write()).draft.surface).toBe('liquid-glass');
    await guest(false);
    await write(true);
    await guest(true);
    const capture = async (mode: string) => {
      for (const width of [1440, 390]) {
        await visitor.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await visitor
          .locator('.brand-hero img')
          .first()
          .evaluate((img: HTMLImageElement) => img.decode());
        await visitor.screenshot({ path: info.outputPath(mode + '-' + width + '.png') });
        expect(
          await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        ).toBe(true);
      }
    };
    await capture('glass');
    await button('Обычный').click();
    await expect(preview).toHaveAttribute('data-surface', 'standard');
    expect((await write()).draft.surface).toBe('standard');
    await page.reload();
    await stylePanel(page);
    await expect(button('Обычный')).toHaveAttribute('aria-pressed', 'true');
    await guest(true);
    await write(true);
    await guest(false);
    await capture('standard');
    const reset = await read();
    expect(reset.published.surface).toBe('standard');
    expect((await put(reset.revision, initial.draft)).status()).toBe(200);
  } finally {
    await visitor.close();
  }
});
