import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { propertyPanel, stylePanel } from './studio-fixtures';

const selector = (id: string) => `[data-block-id="${id}"]`;

async function blockAppearance(block: Locator) {
  return block.evaluate((node) => {
    const css = getComputedStyle(node);
    const heading = node.querySelector('h1,h2');
    const text = node.querySelector('p');
    const button = node.querySelector<HTMLButtonElement>('.brand-editorial__heading .button');
    const headingStyle = heading && getComputedStyle(heading);
    const textStyle = text && getComputedStyle(text);
    const buttonStyle = button && getComputedStyle(button);
    return {
      top: css.paddingTop,
      bottom: css.paddingBottom,
      background: css.backgroundColor,
      heading: headingStyle?.fontFamily,
      text: textStyle?.fontFamily,
      buttonBackground: buttonStyle?.backgroundColor,
      buttonColor: buttonStyle?.color,
    };
  });
}

test('V5 conversion preserves rendering and style overrides inherit and reset', async ({
  page,
  request,
  baseURL,
  browser,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'style');
  const { brand } = await seedCatalog(request, owner, 1);
  const headers = owner.headers;
  const { media_id } = await uploadFixture(request, owner.token, {
    purpose: 'brand_editorial_image',
    brand_id: brand.id,
  });
  const endpoint = `/api/brands/${brand.id}/page`;
  const studio = `/studio/brands/${brand.id}?tab=page`;
  const publicURL = '/brands/' + brand.slug;
  const read = async () => (await request.get(endpoint + '/manage', { headers })).json();
  const initial = await read();
  expect(initial.max_write_version).toBe(5);
  const v4 = {
    ...initial.draft,
    schema_version: 4,
    typography: { preset: 'editorial', heading_font: 'serif', body_font: 'sans' },
    blocks: [
      {
        id: 'hero',
        type: 'hero',
        layout: 'full-width',
        content: { source: 'campaign', size: 'compact' },
        campaign: { heading: 'brand', desktop_media_id: media_id },
      },
      {
        id: 'note',
        type: 'text',
        layout: 'text',
        content: {
          source: 'editorial',
          title: 'Палитра коллекции',
          text: 'Текст редакционной подборки',
        },
        composition: { spacing: 'compact' },
      },
      {
        id: 'gallery',
        type: 'horizontal-gallery',
        layout: 'carousel',
        content: {
          source: 'editorial',
          title: 'Детали коллекции',
          images: [{ media_id }, { media_id }],
        },
      },
      initial.draft.blocks.find((block: { type: string }) => block.type === 'products'),
    ],
  };
  const draft = await request.put(endpoint + '/draft', {
    headers,
    data: { config: v4, revision: initial.revision },
  });
  expect(draft.status()).toBe(200);
  expect(
    (
      await request.post(endpoint + '/publish', {
        headers,
        data: { revision: (await draft.json()).revision },
      })
    ).status(),
  ).toBe(200);
  const before = await read();
  const wide = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const appearance = async (target: Page) =>
    Promise.all(
      ['hero', 'note', 'gallery', 'products'].map((id) =>
        blockAppearance(target.locator(selector(id))),
      ),
    );
  const waitImage = async (image: Locator) => {
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
  };
  try {
    await Promise.all([wide.goto(publicURL), narrow.goto(publicURL)]);
    await Promise.all(
      [wide, narrow].map((target) => waitImage(target.locator(selector('hero') + ' img'))),
    );
    const baseline = await Promise.all([appearance(wide), appearance(narrow)]);

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(studio);
    const iframe = page.locator('iframe[title="Предпросмотр витрины"]');
    const canvas = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    const save = page.getByRole('button', { name: 'Сохранить черновик', exact: true });
    const publish = page.getByRole('button', { name: 'Опубликовать оформление', exact: true });
    await page.getByRole('button', { name: 'Обновить черновик до V5', exact: true }).click();
    await save.click();
    await expect.poll(async () => (await read()).draft.schema_version).toBe(5);
    const converted = await read();
    expect(converted.draft).toEqual({ ...before.draft, schema_version: 5 });
    expect(converted.published_revision).toBe(before.published_revision);
    expect(converted.published).toEqual(before.published);
    await publish.click();
    await expect.poll(async () => (await read()).published.schema_version).toBe(5);
    await Promise.all([wide.reload(), narrow.reload()]);
    await Promise.all(
      [wide, narrow].map((target) => waitImage(target.locator(selector('hero') + ' img'))),
    );
    expect(await Promise.all([appearance(wide), appearance(narrow)])).toEqual(baseline);

    const scope = page.getByRole('complementary', { name: 'Стиль страницы' });
    await stylePanel(page);
    await scope.getByRole('textbox', { name: 'Фон', exact: true }).fill('#e3dace');
    await scope.getByLabel('Шрифт заголовков').selectOption('mono');
    await scope.getByLabel('Шрифт редакционного текста').selectOption('serif');
    await scope.getByLabel('Общие отступы секций').selectOption('spacious');
    await scope.getByLabel('Общий вид кнопок').selectOption('filled');
    const gallery = canvas.locator(selector('gallery'));
    const note = canvas.locator(selector('note'));
    await expect(gallery).toHaveAttribute('data-spacing', 'spacious');
    await expect(gallery).toHaveAttribute('data-button-style', 'filled');
    await expect(note).toHaveAttribute('data-spacing', 'compact');

    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page.locator('#studio-select-gallery').click();
    const props = propertyPanel(page);
    const desktop = props.getByLabel('Вид кнопок блока', { exact: true });
    await desktop.selectOption('outline');
    await expect(gallery).toHaveAttribute('data-button-style', 'outline');
    await desktop.selectOption('');
    await expect(gallery).toHaveAttribute('data-button-style', 'filled');
    await props.getByText('На телефоне · Как на компьютере', { exact: true }).click();
    const mobileButton = props.getByLabel('Вид кнопок на телефоне', { exact: true });
    const mobileSpacing = props.getByLabel('Отступы на телефоне', { exact: true });
    await mobileButton.selectOption('soft');
    await mobileSpacing.selectOption('default');
    await expect(gallery).toHaveAttribute('data-mobile-button-style', 'soft');
    await expect(gallery).toHaveAttribute('data-mobile-spacing', 'default');
    await mobileSpacing.selectOption('');
    await expect(gallery).not.toHaveAttribute('data-mobile-spacing', /.+/);
    await expect(gallery).toHaveAttribute('data-mobile-button-style', 'soft');
    await mobileSpacing.selectOption('compact');

    await save.click();
    await expect
      .poll(async () => (await read()).draft.style)
      .toEqual({ spacing: 'spacious', button: 'filled' });
    const styled = await read();
    const invalid = { ...styled.draft, style: { spacing: '40px' } };
    expect(
      (
        await request.put(endpoint + '/draft', {
          headers,
          data: { config: invalid, revision: styled.revision },
        })
      ).status(),
    ).toBe(400);
    expect(styled.published.style).toBeUndefined();
    await publish.click();
    await expect
      .poll(async () => (await read()).published.style)
      .toEqual({ spacing: 'spacious', button: 'filled' });

    await page.getByRole('button', { name: 'На весь экран', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Предпросмотр витрины', exact: true });
    await expect(preview).toBeVisible();
    const rendered = [];
    for (const [target, device, width, file] of [
      [wide, 'Компьютер', 1440, 'studio-v5-desktop.png'],
      [narrow, 'Телефон', 390, 'studio-v5-mobile.png'],
    ] as const) {
      await preview.getByRole('button', { name: device, exact: true }).click();
      await expect(iframe).toHaveCSS('width', width + 'px');
      await target.reload();
      await waitImage(target.locator(selector('hero') + ' img'));
      await waitImage(canvas.locator(selector('hero') + ' img'));
      const publicGallery = await blockAppearance(target.locator(selector('gallery')));
      await expect.poll(() => blockAppearance(gallery)).toEqual(publicGallery);
      rendered.push(publicGallery);
      expect(await blockAppearance(note)).toEqual(
        await blockAppearance(target.locator(selector('note'))),
      );
      expect(await target.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await target.screenshot({ path: info.outputPath(file), fullPage: true });
    }
    expect(rendered[0].buttonBackground).not.toBe(rendered[1].buttonBackground);
    expect(parseFloat(rendered[0].top)).toBeGreaterThan(parseFloat(rendered[1].top));
  } finally {
    await Promise.all([wide.close(), narrow.close()]);
  }
});
