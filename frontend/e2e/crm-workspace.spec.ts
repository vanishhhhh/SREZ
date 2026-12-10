import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const token = '00000000-0000-0000-0000-00000000f170';

test('owner connects a local MoySklad fixture and previews an atomic snapshot on desktop and mobile', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.SREZ_CRM_E2E !== '1', 'Run with the isolated CRM workspace fixture');
  if (baseURL !== 'http://localhost:5176')
    throw new Error('CRM E2E requires the local fixture frontend.');
  await page.setViewportSize({ width: 1440, height: 1100 });
  const errors: string[] = [];
  page.on('console', (message) => errors.push(message.text()));
  await page.goto('/login');
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill('crm_owner');
  await page.getByLabel('Пароль', { exact: true }).fill('Local CRM fixture 2026!');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('.account-link')).toContainText('crm_owner');
  await page.goto('/studio/brands/1');
  await page.getByRole('link', { name: 'Интеграции', exact: true }).click();
  await page.getByRole('button', { name: 'Подключить МойСклад' }).click();
  await page.getByLabel('API-токен', { exact: true }).fill(token);
  const discovery = page.waitForResponse('**/crm/discovery');
  await page.getByRole('button', { name: 'Проверить подключение', exact: true }).click();
  expect((await discovery).status()).toBe(200);
  await page.getByLabel('Основной склад').check();
  await page.getByLabel('Тип цены').selectOption({ label: 'Retail' });
  await page.getByRole('button', { name: 'Проверить настройки' }).click();
  const screenshots = process.env.SREZ_CRM_SCREENSHOTS;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, 'crm-connect.png'), fullPage: true });
  }
  await page.getByRole('button', { name: 'Сохранить подключение' }).click();
  await expect(page.getByRole('heading', { name: 'Управление МойСклад' })).toBeVisible();
  await expect(page.getByText('Снимков пока нет.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Запустить синхронизацию' }).click();
  await expect(page.getByText('Последнее задание · Завершено')).toBeVisible({ timeout: 30000 });
  const table = page.getByRole('table');
  await expect(table).toContainText('Льняная рубашка');
  await expect(table).toContainText('LINEN-S');
  await expect(table).toContainText('Голубой');
  await expect(table).toContainText('6 499');
  await expect(table).toContainText('<em>Песочный</em>');
  await expect(table.locator('em')).toHaveCount(0);
  await expect(table).toContainText('Склад 1 · 7');
  await expect(table).toContainText('Нет данных');
  await expect(table).toContainText('В архиве');
  await expect(
    page.getByText('Данные получены из МойСклад и ещё не импортированы в каталог SREZ.'),
  ).toBeVisible();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, 'crm-desktop.png'), fullPage: true });
  await page.getByLabel('Название или SKU').fill('LINEN-S');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByLabel('Архивный статус').selectOption('archived');
  await expect(page.getByText('Товары не найдены')).toBeVisible();
  await page.getByLabel('Название или SKU').clear();
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(table).toContainText('Шёлковый платок');
  await page.getByLabel('Архивный статус').selectOption('');
  await expect(table).toContainText('Льняная рубашка');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(table).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const region = page
    .getByRole('region', { name: 'Предпросмотр ассортимента', exact: true })
    .last();
  await expect(region).toBeVisible();
  await region.focus();
  expect(await region.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  if (screenshots)
    await page.screenshot({ path: join(screenshots, 'crm-mobile.png'), fullPage: true });
  const persisted = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(persisted).not.toContain(token);
  expect(errors.join('\n')).not.toContain(token);
  await page.getByRole('button', { name: 'Отозвать токен', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Отозвать токен', exact: true })
    .click();
  await expect(page.getByText('Токен отозван', { exact: true })).toBeVisible();
  await expect(table).toHaveCount(0);
});
