import { orderFixture, quoteFixture } from './commerce-v2-fixture';
import { expect, test } from '@playwright/test';

test('sandbox checkout retries after cancellation and waits for verified status on return', async ({
  page,
}) => {
  const started = Date.now();
  const order = {
    id: 42,
    status: 'unpaid',
    total_kopecks: 10000,
    created_at: new Date(started).toISOString(),
    cancel_before: new Date(started + 15 * 60 * 1000).toISOString(),
    cancelled_at: null,
    expired_at: null,
    items: [
      {
        product_variant_id: 1,
        product_id: 1,
        brand_id: 1,
        product_name: 'Худи',
        color: 'Чёрный',
        size: 'M',
        quantity: 1,
        unit_price_kopecks: 10000,
        subtotal_kopecks: 10000,
      },
    ],
  };
  let payment = 'not_started';
  let posts = 0;
  let failNextRead = false;
  const paymentView = () => ({
    enabled: true,
    test: true,
    status: payment,
    can_pay: ['not_started', 'pending', 'canceled'].includes(payment),
    refund_pending: false,
    refund_failed: false,
    refunded_kopecks: 0,
    ...(payment === 'pending' ? { confirmation_url: 'https://yoomoney.ru/srez-payment-test' } : {}),
  });
  await page.route('https://yoomoney.ru/srez-payment-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Тестовая страница ЮKassa</title>' }),
  );
  await page.route('**/api/**', async (route) => {
    switch (new URL(route.request().url()).pathname.slice(4)) {
      case '/auth/csrf':
        return route.fulfill({ json: { csrf_token: 'fixture-csrf' } });
      case '/auth/refresh':
        return route.fulfill({
          json: { access_token: 'fixture-access', csrf_token: 'fixture-csrf' },
        });
      case '/profile':
        return route.fulfill({
          json: {
            id: 1,
            username: 'buyer',
            display_name: 'Покупатель',
            avatar_url: '',
            email: 'buyer@example.invalid',
            email_verified_at: order.created_at,
            email_verification_required: false,
          },
        });
      case '/v2/cart':
        return route.fulfill({ json: quoteFixture({ items: [], total_kopecks: 0 }) });
      case '/v2/checkout-operation':
        return route.fulfill({ json: { key: '' } });
      case '/v2/orders/42':
        return route.fulfill({
          json: orderFixture({ ...order, status: payment === 'succeeded' ? 'paid' : 'unpaid' }),
        });
      case '/orders/42/payment': {
        if (route.request().method() === 'POST') {
          posts++;
          expect(route.request().postDataJSON()).toEqual({});
          if (posts === 1) {
            payment = 'canceled';
            return route.fulfill({ json: paymentView() });
          }
          payment = 'pending';
        } else if (failNextRead) {
          failNextRead = false;
          return route.fulfill({ status: 503, json: { error: 'temporary failure' } });
        }
        return route.fulfill({ json: paymentView() });
      }
      default:
        return route.fulfill({ json: [] });
    }
  });

  await page.goto('/orders/42');
  const pay = page.getByRole('button', { name: 'Оплатить заказ', exact: true });
  await expect(pay).toBeVisible();
  await pay.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByRole('button', { name: 'Повторить оплату' })).toBeVisible();
  expect(posts).toBe(1);
  await page.getByRole('button', { name: 'Повторить оплату' }).click();
  await expect(page).toHaveURL('https://yoomoney.ru/srez-payment-test');
  expect(posts).toBe(2);

  await page.goto('/orders/42/payment?status=succeeded');
  await expect(page.getByText('Результат тестовой оплаты')).toBeVisible();
  await expect(page.getByText('Ждём подтверждение от ЮKassa.')).toBeVisible();
  failNextRead = true;
  await page.getByRole('button', { name: 'Проверить оплату' }).click();
  await expect(page.getByText('Ждём подтверждение от ЮKassa.')).toBeVisible();
  payment = 'succeeded';
  await expect(page.getByText('Тестовый платёж подтверждён.')).toBeVisible({ timeout: 12000 });
  await expect(page.getByText('Оплачен в тестовом режиме').first()).toBeVisible();
});
