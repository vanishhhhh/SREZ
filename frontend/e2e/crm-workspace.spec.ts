import { expectIdentity } from './mvp-fixtures';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { checkHistory, checkMissingStore } from './crm-history';

const token = '00000000-0000-0000-0000-00000000f170';

// The server enforces a 20s connection cooldown. Start the clock after the
// accepted response (after enqueue) and keep the existing 1s safety margin.
const manualSyncGuardMs = 21_000;

async function startManualSync(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/jobs'),
    ),
    page.getByRole('button', { name: 'Запустить синхронизацию' }).click(),
  ]);
  expect(response.status()).toBe(202);
  const acceptedAt = performance.now();
  return { job: await response.json(), acceptedAt };
}

async function waitForRemainingCooldown(page: Page, acceptedAt: number) {
  const remainingMs = Math.ceil(acceptedAt + manualSyncGuardMs - performance.now());
  if (remainingMs > 0) await page.waitForTimeout(remainingMs);
}

// Hold the next jobs response until the real worker succeeds. The UI must see
// succeeded -> succeeded, without a pending/running response masking the bug.
async function syncBetweenPolls(page: Page, previous: number) {
  const jobs = '**/crm/connections/*/jobs';
  await page.route(jobs, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await expect
      .poll(
        async () => {
          const response = await route.fetch();
          const latest = (await response.json()).jobs[0];
          await response.dispose();
          return latest?.id > previous && latest.state === 'succeeded';
        },
        { timeout: 25000 },
      )
      .toBe(true);
    await route.continue();
  });
  try {
    const updated = page.waitForResponse('**/crm/connections/*/snapshots', { timeout: 30000 });
    const { job, acceptedAt } = await startManualSync(page);
    expect(job.id).toBeGreaterThan(previous);
    const list = await updated;
    const newest = (await list.json()).snapshots[0];
    expect(newest.job_id).toBe(job.id);
    return { snapshot: newest, acceptedAt };
  } finally {
    await page.unroute(jobs);
  }
}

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
  await expectIdentity(page, username);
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
  // Only the chosen UUID belongs in the 4 KiB create request, even for large accounts.
  await page.route(
    '**/crm/discovery',
    async (route) => {
      const response = await route.fetch();
      const options = await response.json();
      for (let n = 0; n < 60; n++)
        options.stores.push({
          id: `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
          name: `Дополнительный склад ${n}`,
        });
      await route.fulfill({ response, json: options });
    },
    { times: 1 },
  );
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
  const createRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/crm/connections'),
  );
  await page.getByRole('button', { name: 'Сохранить подключение' }).click();
  expect(Object.keys((await createRequest).postDataJSON()).sort()).toEqual([
    'provider',
    'settings',
    'token',
  ]);
  await expect(page.getByRole('heading', { name: 'Управление МойСклад' })).toBeVisible();
  await expect(page.getByText('Снимков пока нет.', { exact: false })).toBeVisible();
  const firstList = page.waitForResponse('**/crm/connections/*/snapshots', { timeout: 30000 });
  const firstSync = await startManualSync(page);
  const first = (await (await firstList).json()).snapshots[0];
  expect(first.job_id).toBe(firstSync.job.id);
  await expect(page.getByText('Последнее задание · Завершено')).toBeVisible({ timeout: 30000 });
  const table = page.getByRole('table');
  await expect(table).toContainText('Льняная рубашка');
  await expect(table).toContainText('LINEN-S');
  await expect(table).toContainText('Голубой');
  await expect(table).toContainText('6 499');
  await expect(table).toContainText('<em>Песочный</em>');
  await expect(table.locator('em')).toHaveCount(0);
  await expect(
    table.getByRole('columnheader', { name: 'Доступные остатки (free stock)' }),
  ).toBeVisible();
  await expect(table).toContainText('Основной склад · 7');
  await expect(table).toContainText('Основной склад · 4');
  await expect(table).toContainText('Нет данных');
  await expect(table).toContainText('В архиве');
  await expect(
    page.getByText('Снимок отражает данные МойСклад на момент синхронизации.'),
  ).toBeVisible();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, 'crm-desktop.png'), fullPage: true });
  const selector = page.getByLabel('Снимок для просмотра');
  await expect(selector).toHaveValue(String(first.id));
  await waitForRemainingCooldown(page, firstSync.acceptedAt);
  const secondSync = await syncBetweenPolls(page, first.job_id);
  const second = secondSync.snapshot;
  expect(second.id).not.toBe(first.id);
  await expect(selector.locator('option')).toHaveCount(2);
  await expect(selector).toHaveValue(String(second.id));
  await expect(table).toContainText('Основной склад · 14');
  await expect(table).toContainText('Основной склад · 8');
  await selector.selectOption(String(first.id));
  await expect(table).toContainText('Основной склад · 7');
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
  await waitForRemainingCooldown(page, secondSync.acceptedAt);
  const { snapshot: third } = await syncBetweenPolls(page, second.job_id);
  await expect(selector.locator('option')).toHaveCount(3);
  await expect(selector).toHaveValue(String(first.id));
  await expect(importer.getByText('6 799,50 ₽', { exact: false })).toBeVisible();
  const confirmation = page.waitForResponse('**/imports/*/confirm');
  await importer.getByRole('button', { name: 'Подтвердить создание черновиков' }).click();
  expect((await confirmation).url()).toContain(`/snapshots/${first.id}/imports/`);
  await expect(importer.getByRole('status')).toContainText('Импорт завершён', { timeout: 20000 });
  await expect(importer.getByText('Создан черновик')).toBeVisible();
  await expect(selector).toHaveValue(String(first.id));
  await page.getByRole('button', { name: /К последним снимкам/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Отмена' }).click();
  await expect(importer.getByText('Создан черновик')).toBeVisible();
  if (screenshots) await importer.screenshot({ path: join(screenshots, 'import-result.png') });
  await importer.getByRole('link', { name: 'Открыть товар' }).click();
  await expect(page).toHaveURL(/\/studio\/brands\/1\/products\/\d+$/);
  await expect(page.getByText('Черновик', { exact: true }).first()).toBeVisible();
  await page.goBack();
  await expect(selector.locator('option')).toHaveCount(3);
  await expect(selector).toHaveValue(String(third.id));
  await importer.getByRole('button', { name: 'Подготовить импорт' }).click();
  await expect(importer.getByText('Уже импортирован', { exact: true })).toBeVisible();
  await expect(importer.getByRole('checkbox', { name: 'Льняная рубашка' })).toBeDisabled();
  const persisted = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(persisted).not.toContain(token);
  expect(errors.join('\n')).not.toContain(token);
  expect(errors.join('\n')).not.toContain('Encountered two children with the same key');
  await test.step('preserve the selected snapshot beyond the first history page', () =>
    checkHistory(page));
  await test.step('keep missing stores selected until explicitly removed', () =>
    checkMissingStore(page));
  await page.getByRole('button', { name: 'Отозвать токен', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Отозвать токен', exact: true })
    .click();
  await expect(page.getByText('Токен отозван', { exact: true })).toBeVisible();
  await expect(table).toHaveCount(0);
  let requests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/options')) requests++;
  });
  await page.reload();
  await expect(page.getByText('Токен отозван', { exact: true })).toBeVisible();
  expect(requests).toBe(0);
});
