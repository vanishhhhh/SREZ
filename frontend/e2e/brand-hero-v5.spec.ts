import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { propertyPanel } from './studio-fixtures';

const heroSelector = '[data-block-id="hero"]';
const computed = (hero: Locator) =>
  hero.evaluate((section) => {
    const title = section.querySelector('h1')!;
    const link = section.querySelector('.campaign-hero__cta')!;
    const copy = getComputedStyle(section.querySelector('.campaign-hero__copy')!);
    return [
      copy.alignContent,
      copy.justifyItems,
      copy.textAlign,
      getComputedStyle(title).fontFamily,
      getComputedStyle(title).fontSize,
      getComputedStyle(link).backgroundColor,
    ];
  });

test('V5 Hero styles, overrides and catalog CTA match on desktop and phone', async ({
  page,
  browser,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'hero');
  const { brand } = await seedCatalog(request, owner, 1);
  const headers = owner.headers;
  const { media_id } = await uploadFixture(request, owner.token, {
    purpose: 'brand_editorial_image',
    brand_id: brand.id,
  });
  const endpoint = `/api/brands/${brand.id}/page`;
  const studio = `/studio/brands/${brand.id}?tab=page`;
  const read = async () => (await request.get(endpoint + '/manage', { headers })).json();
  const initial = await read();
  expect(initial.max_write_version).toBe(5);
  const product = initial.draft.blocks.find((block: { type: string }) => block.type === 'products');
  const config = {
    ...initial.draft,
    schema_version: 5,
    style: { button: 'outline' },
    typography: { preset: 'classic', size: 'small' },
    logo: { mode: 'text', text: { value: 'Линия Atelier' } },
  };
  const draft = async (hero: object) => {
    const { revision } = await read();
    return request.put(endpoint + '/draft', {
      headers,
      data: { revision, config: { ...config, blocks: [hero, product] } },
    });
  };
  const publish = async () => {
    const { revision } = await read();
    expect(
      (await request.post(endpoint + '/publish', { headers, data: { revision } })).status(),
    ).toBe(200);
  };
  const photo = {
    id: 'hero',
    type: 'hero',
    layout: 'full-width',
    content: { source: 'campaign', size: 'medium' },
    campaign: {
      heading: 'custom',
      title: 'Архитектура формы',
      desktop_media_id: media_id,
      desktop_crop: { x: 0.21, y: 0.47 },
      mobile_crop: { x: 0.72, y: 0.36 },
      overlay: 45,
      horizontal: 'start',
      vertical: 'bottom',
      direction: {
        cta: 'Смотреть коллекцию',
        desktop: { align: 'start', font: 'mono', size: 'large', overlay_color: '#283448' },
        mobile: {
          horizontal: 'end',
          vertical: 'top',
          align: 'end',
          size: 'small',
          overlay: 0,
          button: 'soft',
        },
      },
    },
  };
  expect(
    (
      await draft({
        ...photo,
        campaign: { ...photo.campaign, direction: { cta: 'Каталог', url: 'https://example.test' } },
      })
    ).status(),
  ).toBe(400);
  expect((await draft(photo)).status()).toBe(200);
  await publish();
  await login(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(studio);
  await page.locator('#studio-select-hero').click();
  const props = propertyPanel(page);
  await props.getByText('Мобильное оформление', { exact: true }).click();
  await props.getByLabel('Размер заголовка на телефоне').selectOption('');
  await expect(props.getByLabel('Стиль кнопки на телефоне')).toHaveValue('soft');
  await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect
    .poll(async () => (await read()).draft.blocks[0].campaign.direction.mobile.size || '')
    .toBe('');
  expect((await read()).published.blocks[0].campaign.direction.mobile.size).toBe('small');
  expect((await read()).draft.blocks[0].campaign.direction.mobile.overlay).toBe(0);

  const variants = [
    ['photo', photo],
    [
      'split',
      {
        ...photo,
        layout: 'split-right',
        campaign: {
          ...photo.campaign,
          heading: 'brand',
          title: undefined,
          horizontal: 'center',
          vertical: 'center',
          direction: {
            cta: 'Смотреть коллекцию',
            desktop: { button: 'filled' },
            mobile: { align: 'start' },
          },
        },
      },
    ],
    [
      'logo',
      {
        id: 'hero',
        type: 'hero',
        layout: 'typographic',
        content: { source: 'campaign', size: 'medium' },
        campaign: {
          heading: 'logo',
          vertical: 'top',
          direction: {
            cta: 'Смотреть коллекцию',
            desktop: { button: 'soft', cta_align: 'end' },
            mobile: { cta_align: 'center' },
          },
        },
      },
    ],
  ] as const;
  const frame = page.frameLocator('iframe[title="Предпросмотр витрины"]');
  for (const [name, hero] of variants) {
    expect((await draft(hero)).status()).toBe(200);
    await publish();
    await page.reload();
    for (const [device, width, height] of [
      ['Компьютер', 1440, 900],
      ['Телефон', 390, 844],
    ] as const) {
      const guest = await browser.newPage({ viewport: { width, height } });
      try {
        await guest.goto('/brands/' + brand.slug);
        await page.getByRole('button', { name: device, exact: true }).click();
        const heroLive = guest.locator(heroSelector);
        const heroPreview = frame.locator(heroSelector);
        await expect(heroPreview.locator('.campaign-hero__cta')).toHaveCount(1);
        await expect(heroPreview.getByRole('link', { name: 'Смотреть коллекцию' })).toHaveCount(0);
        const cta = heroLive.getByRole('link', { name: 'Смотреть коллекцию' });
        await expect(cta).toHaveAttribute('href', '#brand-products');
        if (name === 'photo') {
          const image = heroLive.locator('.campaign-hero__media img');
          await expect
            .poll(() =>
              image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
            )
            .toBe(true);
          await expect(image).toHaveCSS('object-position', width === 390 ? '72% 36%' : '21% 47%');
          if (width === 1440) {
            await expect(heroLive.locator('.campaign-hero__copy')).toHaveCSS(
              'align-content',
              'end',
            );
            await expect(heroLive.locator('h1')).toHaveCSS('font-family', /Courier/);
            await expect(cta).toHaveAttribute('data-button', 'outline');
          }
        }
        await expect.poll(() => computed(heroPreview)).toEqual(await computed(heroLive));
        expect(
          await guest.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await guest.screenshot({ path: info.outputPath(`hero-${name}-${width}.png`) });
        await cta.focus();
        await cta.press('Enter');
        await expect(guest).toHaveURL(/#brand-products$/);
        await expect(guest.locator('#brand-products')).toBeFocused();
      } finally {
        await guest.close();
      }
    }
  }
});
