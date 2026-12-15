import { expect, test } from '@playwright/test';

test('drop lifecycle and version conflict', async ({ page }) => {
  const brand = { id: 12, name: 'QA Atelier', slug: 'qa-atelier', status: 'active' };
  let staff = false;
  await page.route('**/api/**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/auth/csrf', (route) => route.fulfill({ json: { csrf_token: 'qa' } }));
  await page.route('**/api/auth/refresh', (route) =>
    route.fulfill({ json: { csrf_token: 'qa', access_token: 'qa' } }),
  );
  await page.route('**/api/profile', (route) =>
    route.fulfill({
      json: {
        id: staff ? 2 : 1,
        username: 'operator',
        display_name: 'Оператор',
        avatar_url: '',
        email: 'operator@example.test',
        email_verified_at: null,
        email_verification_required: false,
      },
    }),
  );
  await page.route('**/api/brands/12/manage', (route) => route.fulfill({ json: brand }));
  await page.route('**/api/me/brands', (route) =>
    route.fulfill({
      json: [
        {
          brand,
          role: staff ? 'editor' : 'owner',
          grants: staff ? ['support'] : [],
          permissions: ['products.manage'],
        },
      ],
    }),
  );
  const product = { id: 7, name: 'Пальто', status: 'draft', eligible: true };
  let version = 1,
    status = 'draft',
    title = '',
    ready = false,
    conflict = true;
  let release_at = '2035-01-01T10:00:00Z';
  await page.route('**/api/workspace/brands/12/drops**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith('/products'))
      return route.fulfill({
        json: {
          items: [
            product,
            {
              ...product,
              id: 8,
              name: 'Архив',
              eligible: false,
              unavailable_reason: 'publication_history_unverified',
            },
          ],
          has_more: false,
        },
      });
    if (req.method() === 'GET' && path.endsWith('/drops'))
      return route.fulfill({
        json: {
          items: title
            ? [
                {
                  id: 4,
                  title: 'Вторая капсула',
                  status: 'scheduled',
                  attempt_count: 2,
                  last_error: 'timeout',
                  next_attempt_at: '2035-01-01T10:00:00Z',
                  release_at: '2020-01-01T10:00:00Z',
                  product_ids: [7],
                },
              ]
            : [],
        },
      });
    if (req.method() !== 'GET') {
      const body = req.postDataJSON();
      if (!path.endsWith('/drops')) expect(body.version).toBe(version);
      if (req.method() === 'PUT' && conflict) {
        conflict = false;
        version++;
        title = 'Весна';
        return route.fulfill({ status: 409, json: { error: 'internal SQL' } });
      }
      if (body.title) {
        expect(body.product_ids).toEqual([7]);
        title = body.title;
      }
      if (body.release_at) release_at = body.release_at;
      if (path.endsWith('/schedule')) {
        status = 'scheduled';
        ready = false;
      }
      if (path.endsWith('/archive')) status = 'archived';
      if (path.endsWith('/cancel')) status = 'cancelled';
      version++;
    }
    return route.fulfill({
      json: {
        id: path.includes('/4') ? 4 : 3,
        title,
        slug: 'test',
        description: '',
        use_banner: false,
        release_at,
        status,
        version,
        brand_active: true,
        product_ids: [7],
        products: [{ ...product, publication_ready: ready }],
        publication_ready: ready,
        attempt_count: 0,
      },
    });
  });
  await page.goto('/studio/brands/12?tab=drops');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Создать дроп').click();
  await page.getByLabel('Название', { exact: true }).fill('Капсула');
  await page.getByLabel(/Slug ·/).fill('test');
  await page.getByLabel(/Дата и время ·/).fill('2035-01-01T12:00');
  await expect(page.getByText(/история неизвестна/)).toBeVisible();
  await button('Добавить').click();
  await button('Сохранить черновик').click();
  const publish = button('Опубликовать анонс');
  await expect(publish).toBeDisabled();
  const input = page.getByLabel('Название', { exact: true });
  await input.fill('Зима');
  await button('Сохранить черновик').click();
  await expect(page.getByText(/Конфликт/)).toBeVisible();
  await expect(input).toHaveValue('Зима');
  await expect(page.getByText(/internal SQL/)).toHaveCount(0);
  await button('Перенести мои правки').click();
  await expect(input).toHaveValue('Зима');
  ready = true;
  await button('Сохранить черновик').click();
  await expect(publish).toBeEnabled();
  async function confirm(name: string) {
    await button(name).click();
    await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
  }
  await confirm('Опубликовать анонс');
  await expect(page.getByText('Запланирован', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel(/Дата и время ·/).fill('2036-02-01T12:00');
  await expect(page.getByText(/Не готов ·/)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await confirm('Перенести релиз');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button('Перенести релиз')).toBeDisabled();
  await confirm('Отменить дроп');
  await expect(page.getByText('Отменён', { exact: true })).toBeVisible();

  await button('← Все дропы').click();
  await expect(page.getByText('Ожидает повторной попытки')).toBeVisible();
  await expect(page.getByText(/Истекло время операции · Попыток 2/)).toBeVisible();
  status = 'released';
  await button('Открыть').click();
  await confirm('Архивировать');
  await expect(page.getByText('В архиве', { exact: true })).toBeVisible();
});
