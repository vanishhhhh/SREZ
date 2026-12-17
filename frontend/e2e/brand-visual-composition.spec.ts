import { propertyPanel, stylePanel } from './studio-fixtures';
import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';

test('V4 art direction survives save and publish, mirrors desktop photos and preserves mobile order', async ({
  page,
  browser,
  playwright,
  baseURL,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const visitor = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const owner = await account(api, 'art');
    const { brand, headers, products } = await seedCatalog(api, owner, 1);
    const endpoint = '/api/brands/' + brand.id + '/page';
    const publicPath = '/brands/' + brand.slug;
    const publicSnapshot = async () => (await (await api.get('/api' + publicPath)).json()).page;

    // Real PNG uploads through the same brand-logo endpoint, with transparent edges
    // and source proportions distinct from the presentation container.
    async function uploadLogo(width: number, height: number, light: boolean) {
      const source = await page.evaluate(
        ([width, height, light]) => {
          const canvas = document.createElement('canvas');
          canvas.width = Number(width);
          canvas.height = Number(height);
          const context = canvas.getContext('2d')!;
          context.fillStyle = light ? '#fbfaf2' : '#242223';
          context.fillRect(8, 8, canvas.width - 16, canvas.height - 16);
          return canvas.toDataURL().split(',')[1];
        },
        [width, height, light] as const,
      );
      const bytes = Buffer.from(source, 'base64');
      const ticket = await api.post('/api/media/uploads', {
        headers,
        data: {
          purpose: 'brand_logo',
          brand_id: brand.id,
          content_type: 'image/png',
          size_bytes: bytes.length,
        },
      });
      expect(ticket.status()).toBe(201);
      const pending = await ticket.json();
      const uploaded = await api.put('/api' + pending.content_url, {
        headers: { ...headers, 'Content-Type': 'image/png' },
        data: bytes,
      });
      expect(uploaded.status()).toBe(200);
      const response = await uploaded.json();
      expect(response.asset.content_type).toBe('image/png');
    }

    for (const [width, height, light] of [
      [84, 192, true],
      [132, 132, false],
      [240, 72, false],
    ] as const) {
      await uploadLogo(width, height, light);
      await visitor.goto(publicPath);
      const logo = visitor.locator('header .brand-wordmark img');
      await expect
        .poll(() => logo.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]))
        .toEqual([width, height]);
      await expect(logo).toHaveCSS('object-fit', 'contain');
    }

    const ids = [];
    for (const tone of [30, 90, 140]) {
      const photo = await uploadFixture(
        api,
        owner.token,
        { purpose: 'brand_editorial_image', brand_id: brand.id },
        tone,
      );
      ids.push(photo.media_id);
    }
    const initial = await (await api.get(endpoint + '/manage', { headers })).json();
    const draft = {
      ...initial.draft,
      schema_version: 4,
      blocks: [
        {
          id: 'hero',
          type: 'hero',
          layout: 'typographic',
          content: { source: 'campaign' },
          campaign: { heading: 'logo' },
        },
        {
          id: 'two',
          type: 'editorial-grid',
          layout: 'unequal',
          content: {
            source: 'editorial',
            title: 'ФОТОГРАФИИ · КОЛЛЕКЦИЯ',
            images: [
              { media_id: ids[0], ratio: 'portrait' },
              { media_id: ids[1], ratio: 'landscape' },
            ],
          },
        },
        {
          id: 'three',
          type: 'editorial-grid',
          layout: 'asymmetric',
          content: {
            source: 'editorial',
            title: 'Три образа',
            images: ids.map((media_id, index) => ({
              media_id,
              ratio: ['portrait', 'landscape', 'square'][index],
            })),
          },
        },
        ...initial.draft.blocks.filter((block: { type: string }) => block.type === 'products'),
      ],
    };
    const saved = await api.put(endpoint + '/draft', {
      headers,
      data: { revision: initial.revision, config: draft },
    });
    expect(saved.status()).toBe(200);
    expect(
      (
        await api.post(endpoint + '/publish', {
          headers,
          data: { revision: (await saved.json()).revision },
        })
      ).status(),
    ).toBe(200);
    const previous = await publicSnapshot();

    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/studio/brands/${brand.id}?tab=page`);
    const frame = page.frameLocator('iframe[title="Предпросмотр витрины"]');
    const choose = (name: string) => page.getByRole('combobox', { name, exact: true });
    await expect(frame.locator('.brand-page-content')).not.toHaveAttribute('data-typography');
    await stylePanel(page);
    await page.getByText('Логотип шапки', { exact: true }).click();
    await choose('Форма логотипа шапки').selectOption('circle');
    await choose('Размер логотипа шапки').selectOption('small');
    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-block=hero]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await page.getByText('Логотип обложки', { exact: true }).click();
    await choose('Форма логотипа обложки').selectOption('wide');
    await choose('Рамка логотипа обложки').selectOption('custom');
    await page.getByLabel('Цвет рамки логотипа обложки', { exact: true }).fill('#665544');
    await stylePanel(page);
    await choose('Пресет типографики').selectOption('classic');
    await choose('Размер заголовков').selectOption('small');
    await expect(frame.locator('header .brand-logo-artwork')).toHaveCSS('border-radius', '50%');
    await expect(frame.locator('main .brand-logo-artwork img')).toHaveCSS('object-fit', 'contain');
    await expect(frame.locator('main .brand-logo-artwork')).toHaveCSS(
      'border-top-color',
      'rgb(102, 85, 68)',
    );
    await expect(frame.locator('[data-block-id="two"] h2')).toHaveCSS('font-family', /Georgia/);

    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-id="two"]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    const pairEditor = propertyPanel(page);
    await pairEditor.getByRole('button', { name: '65 / 35', exact: true }).click();
    await pairEditor.getByLabel('Зеркально на компьютере').check();
    await pairEditor.getByRole('combobox', { name: 'Выравнивание кадров' }).selectOption('top');
    await pairEditor.getByRole('combobox', { name: 'Ступень между фото' }).selectOption('second');
    await pairEditor.getByText('Оформление секции', { exact: true }).click();
    await pairEditor.getByRole('combobox', { name: 'Цвета секции' }).selectOption('custom');
    await pairEditor.getByLabel('Фон секции', { exact: true }).fill('#212022');
    await pairEditor.getByLabel('Цвет текста секции', { exact: true }).fill('#ffffff');
    await pairEditor.getByRole('combobox', { name: 'Ширина содержимого' }).selectOption('full');
    await pairEditor.getByRole('combobox', { name: 'Внешние поля секции' }).selectOption('wide');

    await page.getByRole('button', { name: 'Структура', exact: true }).click();
    await page
      .locator('[data-editor-id="three"]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    const tripleEditor = propertyPanel(page);
    await tripleEditor.getByRole('button', { name: '55 / 45', exact: true }).click();
    await tripleEditor.getByLabel('Зеркально на компьютере').check();
    const pair = frame.locator('[data-block-id="two"]');
    await expect(pair.locator('h2')).toHaveCSS('color', 'rgb(255, 255, 255)');
    const positions = () =>
      pair.locator('.editorial-photo').evaluateAll((items) =>
        items.map((item) => {
          const r = item.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width };
        }),
      );
    const desktop = await positions();
    expect(desktop[1].x).toBeLessThan(desktop[0].x);
    expect(desktop[1].width / (desktop[0].width + desktop[1].width)).toBeCloseTo(0.65, 2);
    expect(desktop[1].y).toBeGreaterThan(desktop[0].y);
    const triple = frame.locator('[data-block-id="three"] .editorial-photo');
    await expect(triple).toHaveCount(3);
    const trio = await triple.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect()),
    );
    expect(trio[1].left).toBeLessThan(trio[0].left);
    expect(trio[1].width / (trio[0].width + trio[1].width)).toBeCloseTo(0.55, 2);
    await page.getByRole('button', { name: 'Телефон', exact: true }).click();
    const mobile = await positions();
    expect(mobile[1].y).toBeGreaterThan(mobile[0].y);
    expect(mobile[1].width).toBeCloseTo(mobile[0].width);

    await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
    await expect(page.getByText('Черновик сохранён', { exact: true })).toBeVisible();
    expect(await publicSnapshot()).toEqual(previous);
    await page.getByRole('button', { name: 'Опубликовать оформление', exact: true }).click();
    await expect(page.getByText('Оформление опубликовано.', { exact: true })).toBeVisible();

    const longProductName = 'Пальто с поясом из плотной шерсти с длинным названием';
    expect(
      (
        await api.patch('/api/products/' + products[0].id, {
          headers,
          data: { name: longProductName },
        })
      ).status(),
    ).toBe(200);
    const catalogData = await (await api.get('/api/products?brand_id=' + brand.id)).json();
    await visitor.route(
      (url) =>
        url.pathname === '/api/products' && url.searchParams.get('brand_id') === String(brand.id),
      async (route) => {
        const requested = new URL(route.request().url());
        await route.fulfill({
          json: catalogData,
          headers: {
            'X-Total-Count': '13',
            'X-Page': requested.searchParams.get('page') || '1',
            'X-Limit': '12',
            'X-Total-Pages': '2',
          },
        });
      },
    );
    await visitor.goto(publicPath);
    await expect(visitor.locator('.brand-section-art')).toHaveCSS(
      'background-color',
      'rgb(33, 32, 34)',
    );
    await expect(visitor.locator('header .brand-logo-artwork')).toHaveAttribute(
      'data-logo-shape',
      'circle',
    );
    await expect(visitor.locator('main .brand-logo-artwork')).toHaveAttribute(
      'data-logo-shape',
      'wide',
    );
    const pagination = visitor.getByRole('navigation', { name: 'Страницы каталога' });
    await pagination.getByRole('button', { name: 'Далее' }).click();
    await expect(visitor).toHaveURL(/page=2/);
    await expect(pagination).toContainText('2 / 2');
    await expect(visitor.locator('.product-tile__favorite')).toBeEnabled();
    await visitor.setViewportSize({ width: 320, height: 844 });
    await expect(visitor.getByRole('heading', { name: longProductName })).toBeVisible();
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await visitor.goto('/catalog');
    await expect(visitor.locator('.brand-page-content')).toHaveCount(0);
    await expect(visitor.locator('header .brand-logo-artwork')).toHaveCount(0);
  } finally {
    await visitor.close();
    await api.dispose();
  }
});
