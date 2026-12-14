import { expect, test } from '@playwright/test';

test('Delivery shares the order detail, retries the same command, and clears revoked recipient access', async ({
  page,
}) => {
  const brand = { id: 12, name: 'QA Atelier', slug: 'qa-atelier', status: 'active' };
  const order = {
    id: 31,
    created_at: '2026-10-01T10:00:00Z',
    lifecycle: 'paid',
    payment_state: 'paid',
    gross_kopecks: '10000',
    discount_kopecks: '0',
    net_kopecks: '10000',
  };
  const orders = '**/api/workspace/brands/12/orders';
  const detail = orders + '/31';
  const v2Orders = '**/api/v2/workspace/brands/12/orders';
  const v2Detail = v2Orders + '/31';
  const keys: string[] = [];
  let shipped = false;
  let revoked = false;
  let conflict = false;
  await page.route('**/api/**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/auth/csrf', (route) => route.fulfill({ json: { csrf_token: 'qa' } }));
  await page.route('**/api/auth/refresh', (route) =>
    route.fulfill({ json: { csrf_token: 'qa', access_token: 'qa' } }),
  );
  await page.route('**/api/profile', (route) =>
    route.fulfill({
      json: {
        id: 1,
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
          role: 'editor',
          grants: ['support'],
          permissions: ['delivery.manage', 'orders.read', 'orders.fulfill'],
        },
      ],
    }),
  );
  await page.route(v2Orders + '*', (route) =>
    route.fulfill({ json: { orders: [order], next_cursor: '' } }),
  );
  await page.route(v2Detail, (route) =>
    route.fulfill({ json: { order, items: [], next_item: 0 } }),
  );
  await page.route(detail + '/fulfillment', (route) =>
    route.fulfill({
      json: {
        state: 'picking',
        version: 2,
        returned: false,
        can_set_shipment: true,
        can_access_recipient: !revoked,
        can_resolve_legacy: false,
        actions: shipped && !conflict ? ['pack'] : [],
        shipment: shipped ? { carrier: 'postal', tracking: 'QA-TRACK', version: 1 } : null,
        events: [],
      },
    }),
  );
  await page.route(detail + '/shipment', (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    expect(route.request().postDataJSON()).toEqual({
      carrier: 'postal',
      tracking: 'QA-TRACK',
      expected_version: 0,
    });
    if (!shipped) {
      shipped = true;
      return route.abort();
    }
    return route.fulfill({ json: { applied: false } });
  });
  await page.route(detail + '/fulfillment/transitions', (route) => {
    conflict = true;
    return route.fulfill({ status: 409, json: { error: 'conflict' } });
  });
  await page.route(detail + '/recipient-access', (route) =>
    route.fulfill({ json: { authorized: true } }),
  );
  await page.route(detail + '/recipient', (route) =>
    revoked
      ? route.fulfill({ status: 403, json: { error: 'forbidden' } })
      : route.fulfill({
          json: { name: 'Синтетический получатель', phone: '+70000000000', city: 'Тестовый город' },
        }),
  );
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/studio/brands/12?tab=delivery');
  await page.getByRole('link', { name: /Заказ №31/ }).click();
  await expect(page.getByRole('link', { name: 'Доставка' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByText('На сборке', { exact: true })).toBeVisible();
  await expect(page.getByText('Разрешить историческое обязательство')).toHaveCount(0);
  await page.getByLabel('Трек-номер (ввод вручную)').fill('QA-TRACK');
  await page.getByRole('button', { name: 'Сохранить отгрузку' }).click();
  await expect(page.getByText('Ответ не получен.', { exact: false })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Повторить ту же команду' }).click();
  await expect(page.getByText('Почта · QA-TRACK (внесено вручную)')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(keys[0]).toBe(keys[1]);
  await page.getByRole('button', { name: 'Подтвердить упаковку' }).click();
  await expect(page.getByText(/Состояние заказа изменилось/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подтвердить упаковку' })).toHaveCount(0);
  await page.clock.install();
  await page.getByRole('button', { name: 'Открыть данные получателя' }).click();
  await expect(page.getByText(/Синтетический получатель/)).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
    ),
  ).not.toContain('70000000000');
  revoked = true;
  await page.clock.fastForward(11_000);
  await expect(page.getByText(/Синтетический получатель/)).toHaveCount(0);
  await page.getByRole('link', { name: 'К списку заказов' }).click();
  await expect(page.getByRole('heading', { name: 'Доставка' })).toBeVisible();
});
