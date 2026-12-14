import { test, expect } from '@playwright/test';
import { account, requireMVP, seedCatalog } from './mvp-fixtures';
test('guest returns to brand, follows once and removes from directory', async ({
  request,
  page,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  const owner = await account(request, 'fol');
  const buyer = await account(request, 'buyer');
  const { brand } = await seedCatalog(request, owner, 1);
  const endpoint = '/api/me/follows/' + brand.id;
  expect((await request.put(endpoint)).status()).toBe(401);
  await page.goto('/brands/' + brand.slug);
  await page.getByRole('button', { name: 'Подписаться', exact: true }).click();
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill(buyer.username);
  await page.getByLabel('Пароль', { exact: true }).fill(buyer.password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/brands/' + brand.slug + '$'));
  await page.getByRole('button', { name: 'Подписаться', exact: true }).click();
  await expect(page.getByText('1 подписчик', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Вы подписаны' })).toBeVisible();
  const other = await request.get(endpoint, { headers: owner.headers });
  expect((await other.json()).items[0].following).toBe(false);
  await page.screenshot({ path: info.outputPath('brand.png') });
  await page.goto('/');
  await expect(page.getByText('Новинки твоих брендов')).toBeVisible();
  await page.getByText('Все подписки', { exact: true }).click();
  await expect(page.getByText('Подписки (1)', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('subscriptions.png') });
  await page.getByRole('button', { name: 'Вы подписаны' }).click();
  await expect(page.getByText('Пока нет подписок')).toBeVisible();
});
