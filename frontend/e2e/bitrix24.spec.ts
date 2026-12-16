import { expect, test, type Page, type Request } from '@playwright/test';

const origin = 'http://localhost:5176';
const integrations = '/studio/brands/1?tab=integrations';
const sampleMoySkladToken = '00000000-0000-0000-0000-00000000f170';

function requireIsolatedBitrixFixture(baseURL?: string) {
  test.skip(process.env.SREZ_BITRIX24_E2E !== '1', 'Run the dedicated Bitrix24 simulator QA');
  if (
    process.env.SREZ_BITRIX24_SIMULATOR !== 'true' ||
    baseURL !== origin ||
    process.env.SREZ_CRM_FIXTURE_ORIGIN !== origin
  )
    throw new Error('Bitrix24 browser QA requires the explicitly enabled localhost:5176 fixture.');
}

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill('crm_owner');
  await page.getByLabel('Пароль', { exact: true }).fill('Local CRM fixture 2026!');
  const session = page.waitForResponse('**/api/auth/login');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  expect((await session).status()).toBe(200);
  await page.waitForURL((url) => url.pathname !== '/login');
  await page.goto(integrations);
}

async function submitAfterCooldown(page: Page, name: string, endpoint: RegExp) {
  const button = page.getByRole('button', { name, exact: true });
  const click = async () => {
    const response = page.waitForResponse(
      (candidate) =>
        ['POST', 'PUT'].includes(candidate.request().method()) &&
        endpoint.test(new URL(candidate.url()).pathname),
    );
    await button.click();
    return response;
  };
  const first = await click();
  if (first.status() !== 429) return first;
  // Let the real limit expire. Never disable it or reset database state.
  const seconds = Number(first.headers()['retry-after']);
  expect(seconds).toBe(20);
  await expect(
    page.getByRole('status').filter({ hasText: 'Повторите проверку через 20 секунд.' }),
  ).toBeVisible();
  await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000 + 500));
  return click();
}

async function choosePortal(page: Page) {
  await page.getByRole('button', { name: 'Подключить Битрикс24' }).click();
  await page.getByRole('button', { name: 'Подставить тестовый вебхук' }).click();
  expect((await submitAfterCooldown(page, 'Проверить вебхук', /\/crm\/discovery$/)).status()).toBe(
    200,
  );
  await page.getByLabel('Воронка').selectOption('7');
  await page.getByLabel('Начальная стадия').selectOption('C7:NEW');
  await page.getByLabel('Внешний ключ заказа').selectOption('UF_CRM_SREZ');
}

test('Bitrix24 desktop: coexistence, credential check and rotation, pause and resume', async ({
  page,
  baseURL,
}) => {
  requireIsolatedBitrixFixture(baseURL);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await page.getByRole('button', { name: 'Подключить МойСклад' }).click();
  await page.getByLabel('API-токен', { exact: true }).fill(sampleMoySkladToken);
  await page.getByRole('button', { name: 'Проверить подключение', exact: true }).click();
  await page.getByLabel('Основной склад').check();
  await page.getByLabel('Тип цены').selectOption({ label: 'Retail' });
  await page.getByRole('button', { name: 'Проверить настройки' }).click();
  await page.getByRole('button', { name: 'Сохранить подключение' }).click();
  await expect(page.getByRole('heading', { name: 'Управление МойСклад' })).toBeVisible();
  await page.getByRole('link', { name: 'К списку интеграций' }).click();

  const catalogRequests: string[] = [];
  const trackCatalog = (request: Request) => {
    if (/connections\/\d+\/(jobs|snapshots)/.test(request.url()))
      catalogRequests.push(request.url());
  };
  page.on('request', trackCatalog);
  await choosePortal(page);
  await page.getByLabel('ID ответственного (необязательно)').fill('42');
  await page.getByRole('button', { name: 'Сохранить подключение' }).click();
  await expect(
    page.getByText('Воронка №7 · C7:NEW · UF_CRM_SREZ · Ответственный №42'),
  ).toBeVisible();
  // The Go fixture runs the real queue after the owner creates the connection.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(/Заказ №1.*Сделка №1.*Состав и сумма подтверждены/)).toBeVisible({
      timeout: 2500,
    });
    await expect(
      page.getByText(/Заказ №2.*Без ID сделки.*Нужна ручная сверка.*возврат/),
    ).toBeVisible({
      timeout: 2500,
    });
  }).toPass({ timeout: 15000 });
  expect(
    (
      await submitAfterCooldown(page, 'Проверить доступ', /\/crm\/connections\/\d+\/check$/)
    ).status(),
  ).toBe(200);
  await expect(page.getByRole('status').filter({ hasText: 'Доступ проверен' })).toBeVisible();

  await page.getByRole('button', { name: 'Заменить вебхук' }).click();
  await page.getByRole('button', { name: 'Подставить тестовый вебхук' }).click();
  expect(
    (
      await submitAfterCooldown(
        page,
        'Проверить и заменить',
        /\/crm\/connections\/\d+\/credentials$/,
      )
    ).status(),
  ).toBe(200);
  await expect(page.getByRole('status').filter({ hasText: 'Доступ проверен' })).toBeVisible();
  await expect(page.getByLabel('Входящий вебхук')).toHaveCount(0);
  await expect(
    page.getByText('Воронка №7 · C7:NEW · UF_CRM_SREZ · Ответственный №42'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Приостановить' }).click();
  await expect(page.getByRole('button', { name: 'Возобновить' })).toBeVisible();
  expect(
    (await submitAfterCooldown(page, 'Возобновить', /\/crm\/connections\/\d+\/resume$/)).status(),
  ).toBe(200);
  await expect(page.getByRole('button', { name: 'Приостановить' })).toBeVisible();

  await page.getByRole('link', { name: 'К списку интеграций' }).click();
  const connections = page.getByRole('region', { name: 'Подключения CRM' });
  await expect(connections.getByRole('heading', { name: 'МойСклад' })).toBeVisible();
  await expect(connections.getByRole('heading', { name: 'Битрикс24' })).toBeVisible();
  await expect(connections.getByText('Товаров получено')).toHaveCount(1);
  await connections.getByRole('link', { name: 'Сведения о подключении' }).click();
  await page.getByRole('button', { name: 'Отозвать доступ' }).click();
  await page.getByRole('button', { name: 'Подтвердить удаление ключа' }).click();
  await expect(page.getByText('Доступ отозван', { exact: true })).toBeVisible();
  expect(catalogRequests).toEqual([]);

  page.off('request', trackCatalog);
  await page.getByRole('link', { name: 'К списку интеграций' }).click();
  await connections.getByRole('link', { name: 'Управлять подключением' }).click();
  await expect(page.getByRole('heading', { name: 'Управление МойСклад' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Запустить синхронизацию' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Bitrix24 mobile: invalid key, local discovery and cancel without saving', async ({
  page,
  baseURL,
}) => {
  requireIsolatedBitrixFixture(baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.getByRole('button', { name: 'Подключить Битрикс24' }).click();
  await page
    .getByLabel('Входящий вебхук')
    .fill('https://pilot.bitrix24.invalid/rest/1/srez_mock_denied/');
  expect((await submitAfterCooldown(page, 'Проверить вебхук', /\/crm\/discovery$/)).status()).toBe(
    422,
  );
  await expect(page.getByRole('status').filter({ hasText: 'Недостаточно прав' })).toBeVisible();
  await expect(page.getByLabel('Воронка')).toHaveCount(0);
  await page.getByRole('button', { name: 'Отменить' }).click();

  await choosePortal(page);
  await expect(page.getByRole('button', { name: 'Сохранить подключение' })).toBeVisible();
  await page.getByRole('button', { name: 'Отменить' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Подключить Битрикс24' })).toBeVisible();
  const fits = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
  expect(fits).toBe(true);
});
