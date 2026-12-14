import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { stylePanel } from './studio-fixtures';

test('V5 logo keeps its settings, media and frame through mode changes and publication', async ({
  page,
  request,
  baseURL,
  browser,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'logo');
  const { brand } = await seedCatalog(request, owner, 1);
  const headers = owner.headers;
  const endpoint = `/api/brands/${brand.id}/page`;
  const livePath = '/brands/' + brand.slug;
  const read = async () => (await request.get(endpoint + '/manage', { headers })).json();
  const initial = await read();
  expect(initial.max_write_version).toBe(5);
  const config = {
    ...initial.draft,
    schema_version: 5,
    blocks: [
      {
        id: 'hero',
        type: 'hero',
        layout: 'typographic',
        content: { source: 'campaign' },
        campaign: { heading: 'logo' },
      },
      initial.draft.blocks.find((block: { type: string }) => block.type === 'products'),
    ],
    logo: { mode: 'image', frame: { shape: 'wide', border: 'auto' } },
  };
  const saveConfig = async (value: object, status = 200) => {
    const { revision } = await read();
    const res = await request.put(endpoint + '/draft', {
      headers,
      data: { config: value, revision },
    });
    expect(res.status()).toBe(status);
  };
  const publish = async () => {
    const { revision } = await read();
    expect(
      (await request.post(endpoint + '/publish', { headers, data: { revision } })).status(),
    ).toBe(200);
  };
  await saveConfig({ ...config, logo: { mode: 'image', media_id: 1 } }, 400);
  await saveConfig(config);
  await publish();

  await login(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/studio/brands/${brand.id}?tab=page`);
  await stylePanel(page);
  const props = page.getByRole('complementary', { name: 'Стиль страницы' });
  const canvas = page.frameLocator('iframe[title="Предпросмотр витрины"]');
  const header = canvas.locator('.brand-logo-artwork--header');
  const mode = props.getByLabel('Режим логотипа');
  await expect(header.locator('img')).toHaveAttribute('alt', brand.name);
  await mode.selectOption('text');
  await expect(header.locator('.brand-logo-text')).toHaveText(brand.name);
  await props.getByLabel('Текст логотипа').fill('Линия Atelier');
  await expect(header.locator('.brand-logo-text')).toHaveText('Линия Atelier');
  await mode.selectOption('image');
  await expect(header.locator('img')).toHaveAttribute('alt', brand.name);
  await mode.selectOption('text');
  await expect(props.getByLabel('Текст логотипа')).toHaveValue('Линия Atelier');
  await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect.poll(async () => (await read()).draft.logo.text?.value).toBe('Линия Atelier');
  expect((await read()).published.logo.mode).toBe('image');
  expect((await read()).draft.logo.frame.shape).toBe('wide');

  const wide = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await wide.route(/\/media\/assets\/\d+\/content/, (route) => route.fulfill({ status: 404 }));
    await wide.goto(livePath);
    const fallback = wide.locator('.brand-logo-artwork--header');
    await expect(fallback).toHaveAttribute('data-logo-shape', 'wide');
    await expect(fallback.locator('.brand-logo-text')).toHaveText(brand.name);
    await wide.unrouteAll();
    let logoRequests = 0;
    const logoPath = new URL(
      (await (await request.get('/api/brands/' + brand.slug)).json()).logo_url,
      baseURL,
    ).pathname;
    await wide.route('**/api' + logoPath, (route) =>
      ++logoRequests === 1 ? route.fulfill({ status: 500 }) : route.continue(),
    );
    await wide.reload();
    await expect(fallback.locator('.brand-logo-text')).toHaveText(brand.name);
    await expect
      .poll(() => fallback.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
    expect(logoRequests).toBe(2);
    await wide.unrouteAll();
    for (const [name, textLogo, frame] of [
      ['frameless', { value: 'СЕВЕР atelier', font: 'serif', weight: 'regular' }, undefined],
      [
        'circle',
        { value: 'КРУГ', font: 'mono', color: '#ffffff', tracking: 'wide' },
        { shape: 'circle', background: '#23293f', size: 'large' },
      ],
      [
        'wide',
        {
          value: 'Длинное имя коллекции Декабрь Atelier Nord',
          font: 'sans',
          case: 'upper',
          align: 'start',
        },
        { shape: 'wide', border: 'auto', padding: 'small' },
      ],
    ] as const) {
      await saveConfig({ ...config, logo: { mode: 'text', text: textLogo, frame } });
      await publish();
      await page.reload();
      for (const [target, width, device] of [
        [wide, 1440, 'Компьютер'],
        [narrow, 390, 'Телефон'],
      ] as const) {
        await target.goto(livePath);
        await page.getByRole('button', { name: device, exact: true }).click();
        const artwork = target.locator('.brand-logo-artwork--header');
        await expect(artwork).toHaveAttribute('data-logo-shape', frame?.shape || 'native');
        await expect(artwork.locator('.brand-logo-text')).toHaveText(textLogo.value, {
          useInnerText: false,
        });
        await expect(header.locator('.brand-logo-text')).toHaveText(textLogo.value, {
          useInnerText: false,
        });
        await expect(target.locator('.brand-logo-artwork--hero .brand-logo-text')).toHaveText(
          textLogo.value,
          { useInnerText: false },
        );
        await expect(artwork.locator('.brand-logo-text')).toHaveCSS(
          'font-family',
          await header
            .locator('.brand-logo-text')
            .evaluate((node) => getComputedStyle(node).fontFamily),
        );
        expect(
          await target.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await expect
          .poll(() =>
            artwork
              .locator('.brand-logo-text')
              .evaluate(
                (node) =>
                  node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth,
              ),
          )
          .toBe(true);
        await target.getByRole('link', { name: brand.name + ' — главная' }).focus();
        await expect(target.getByRole('link', { name: brand.name + ' — главная' })).toBeFocused();
        await target.screenshot({ path: info.outputPath(`logo-${name}-${width}.png`) });
      }
    }
  } finally {
    await Promise.all([wide.close(), narrow.close()]);
  }
});
