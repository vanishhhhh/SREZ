import { expect, test } from '@playwright/test';
import {
  expectWorkspaceTab,
  expectWorkspaceProduct,
  workspaceNavigation,
} from './workspace-fixture';

test('overview updates the period and renders only returned permission sections', async ({
  page,
}) => {
  const brand = { id: 12, name: 'QA Atelier', slug: 'qa-atelier', status: 'active' };
  const product = {
    id: 37,
    brand_id: brand.id,
    name: 'QA Hoodie',
    category: 'hoodie',
    status: 'published',
    price_kopecks: 12345,
  };
  const path = '**/api/workspace/brands/12/dashboard';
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
  await page.route('**/api/brands/12/products/manage', (route) =>
    route.fulfill({ json: [product] }),
  );
  await page.route('**/api/me/brands', (route) =>
    route.fulfill({
      json: [
        {
          brand,
          role: staff ? 'editor' : 'owner',
          grants: staff ? ['support'] : [],
          permissions: [
            'orders.read',
            'orders.fulfill',
            'inventory.read',
            'delivery.manage',
            ...(staff ? [] : ['products.manage']),
          ],
        },
      ],
    }),
  );
  await page.route(path + '*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('from') === '2026-01-01')
      return route.fulfill({ status: 400, json: { error: 'invalid value' } });
    return route.fulfill({
      json: {
        from: params.get('from') ?? '2026-09-01',
        until: params.get('until') ?? '2026-10-01',
        ...(staff
          ? {}
          : {
              finance: {
                commercial: null,
                demo: {
                  orders: 1,
                  paid: 1,
                  gross_kopecks: '12345',
                  discount_kopecks: '345',
                  net_kopecks: '12000',
                  unallocated_refund_orders: 1,
                  trend: [
                    {
                      day: '2026-09-01',
                      orders: 1,
                      paid: 1,
                      gross_kopecks: '12345',
                      discount_kopecks: '345',
                      net_kopecks: '12000',
                    },
                  ],
                },
              },
            }),
        fulfillment: [{ demo: true, state: 'exception', orders: 1 }],
        inventory: { variants: 5, low_stock: 2, unavailable: 0, active: 0, unreconciled: 5 },
      },
    });
  });

  await test.step('brand home opens overview, not the product list', async () => {
    await page.goto('/studio/brands/12');
    await expectWorkspaceTab(page, brand, 'overview');
    const nav = workspaceNavigation(page);
    await nav.getByRole('link', { name: 'Товары', exact: true }).click();
    await expectWorkspaceProduct(page, brand, product);
    await nav.getByRole('link', { name: 'Обзор', exact: true }).click();
    await expectWorkspaceTab(page, brand, 'overview');
  });
  await expect(page.getByText(/Коммерческие продажи недоступны/)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Заказы по дням' })).toBeVisible();
  await expect(page.getByText(/Суммы возвратов по брендам недоступны/)).toBeVisible();
  await page.getByLabel('Начало периода', { exact: true }).fill('2026-01-01');
  await page.getByRole('button', { name: 'Применить' }).click();
  await expect(page.getByText('Укажите период от 1 до 90 дней.')).toBeVisible();
  await page.getByRole('link', { name: 'Сбросить' }).click();
  await expect(page.getByRole('heading', { name: 'Продажи и заказы' })).toBeVisible();

  staff = true;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Обработка заказов' })).toBeVisible();
  await expect(page.getByText('Проблемы доставки', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Тестовые · Проблемы доставки', exact: true }),
  ).toHaveAttribute('href', '/studio/brands/12?tab=delivery');
  await expect(page.getByRole('heading', { name: 'Продажи и заказы' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'К доставке' })).toHaveAttribute(
    'href',
    /\?tab=delivery$/,
  );
});
