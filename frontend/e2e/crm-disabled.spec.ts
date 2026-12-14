import { expect, test } from '@playwright/test';
import { account, login, requireMVP, suffix } from './mvp-fixtures';

test('owner sees that CRM is disabled in the default QA workspace', async ({
  page,
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'crm');
  const brand = await request.post('/api/brands', {
    headers: owner.headers,
    data: { name: 'Мастерская без CRM', slug: 'no-crm-' + suffix() },
  });
  expect(brand.status()).toBe(201);
  const { id } = await brand.json();
  await login(page, owner);
  await page.goto(`/studio/brands/${id}`);
  const connections = page.waitForResponse(`**/brands/${id}/crm/connections`);
  await page.getByRole('link', { name: 'Интеграции', exact: true }).click();
  expect((await connections).status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Интеграции недоступны' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подключить МойСклад' })).toHaveCount(0);
});
