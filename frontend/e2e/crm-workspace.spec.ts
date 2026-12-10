import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { account, login, requireMVP, suffix } from './mvp-fixtures';

const token = '00000000-0000-0000-0000-00000000f170';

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

function requireCRMFixture(baseURL?: string) {
  test.skip(process.env.SREZ_CRM_E2E !== '1', 'Run with the isolated CRM workspace fixture');
  if (
    !baseURL ||
    !/^http:\/\/localhost:\d{1,5}$/.test(baseURL) ||
    baseURL !== (process.env.SREZ_CRM_FIXTURE_ORIGIN ?? 'http://localhost:5176')
  )
    throw new Error('CRM E2E requires the local fixture frontend.');
}

async function loginToCRMFixture(page: Page, username: string) {
  await page.goto('/login');
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill(username);
  await page.getByLabel('Пароль', { exact: true }).fill('Local CRM fixture 2026!');
  const session = page.waitForResponse('**/api/auth/login');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  const response = await session;
  expect(response.status()).toBe(200);
  await expect(page.locator('.account-link')).toContainText(username);
  return { Authorization: 'Bearer ' + (await response.json()).access_token };
}

for (const { username, status } of [
  { username: 'crm_staff', status: 403 },
  { username: 'crm_foreign', status: 404 },
]) {
  test(`${username} cannot open CRM or call its API when CRM is enabled`, async ({
    page,
    request,
    baseURL,
  }) => {
    requireCRMFixture(baseURL);
    const headers = await loginToCRMFixture(page, username);
    await page.goto('/studio/brands/1?tab=integrations');
    const nav = page.getByRole('navigation', { name: 'Разделы кабинета' });
    if (status === 403) {
      await expect(nav.getByRole('link', { name: 'Обзор', exact: true })).toBeVisible();
      await expect(page.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Интеграции', exact: true })).toHaveCount(0);
    } else {
      await expect(page.getByRole('link', { name: 'Все мои бренды' })).toBeVisible();
      await expect(nav).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: 'Подключить МойСклад' })).toHaveCount(0);
    const root = '/api/workspace/brands/1/crm';
    expect((await request.get(root + '/connections', { headers })).status()).toBe(status);
    expect(
      (
        await request.post(root + '/discovery', { headers, data: { provider: 'moysklad', token } })
      ).status(),
    ).toBe(status);
  });
}

test('owner synchronizes MoySklad, resolves prices, and imports drafts on the local fixture', async ({
  page,
  baseURL,
}) => {
  requireCRMFixture(baseURL);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const errors: string[] = [];
  page.on('console', (message) => errors.push(message.text()));
  await loginToCRMFixture(page, 'crm_owner');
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
    page.getByText('Снимок отражает данные МойСклад на момент синхронизации.'),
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
  const importer = page.getByRole('region', { name: 'Импорт товаров', exact: true });
  await importer.getByRole('button', { name: 'Подготовить импорт' }).click();
  await expect(importer.getByText('Товар в архиве.')).toBeVisible();
  await expect(importer.getByRole('checkbox', { name: 'Шёлковый платок' })).toBeDisabled();
  await importer.getByRole('checkbox', { name: 'Льняная рубашка' }).check();
  await expect(importer.getByText('Найдены разные цены.', { exact: false })).toBeVisible();
  await importer.getByLabel('Категория').selectOption('tshirt');
  await importer.getByLabel('Цена в рублях').fill('6799,50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (screenshots) {
    await page.setViewportSize({ width: 390, height: 980 });
    await importer.screenshot({ path: join(screenshots, 'import-preview-mobile.png') });
  }
  await page.setViewportSize({ width: 1440, height: 1100 });
  await importer.getByRole('button', { name: 'Импортировать', exact: true }).click();
  await expect(importer.getByText('6 799,50 ₽', { exact: false })).toBeVisible();
  if (screenshots) await importer.screenshot({ path: join(screenshots, 'import-confirm.png') });
  await importer.getByRole('button', { name: 'Подтвердить создание черновиков' }).click();
  await expect(importer.getByRole('status')).toContainText('Импорт завершён', { timeout: 20000 });
  await expect(importer.getByText('Создан черновик')).toBeVisible();
  if (screenshots) await importer.screenshot({ path: join(screenshots, 'import-result.png') });
  await importer.getByRole('link', { name: 'Открыть товар' }).click();
  await expect(page).toHaveURL(/\/studio\/brands\/1\/products\/\d+$/);
  await expect(page.getByText('Черновик', { exact: true }).first()).toBeVisible();
  await page.goBack();
  await importer.getByRole('button', { name: 'Подготовить импорт' }).click();
  await expect(importer.getByText('Уже импортирован', { exact: true })).toBeVisible();
  await expect(importer.getByRole('checkbox', { name: 'Льняная рубашка' })).toBeDisabled();
  const persisted = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(persisted).not.toContain(token);
  expect(errors.join('\n')).not.toContain(token);
  expect(errors.join('\n')).not.toContain('Encountered two children with the same key');
  await page.getByRole('button', { name: 'Отозвать токен', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Отозвать токен', exact: true })
    .click();
  await expect(page.getByText('Токен отозван', { exact: true })).toBeVisible();
  await expect(table).toHaveCount(0);
});
