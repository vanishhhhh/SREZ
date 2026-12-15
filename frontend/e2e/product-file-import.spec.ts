import { expectIdentity } from './mvp-fixtures';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

function requireFileFixture(baseURL?: string) {
  test.skip(process.env.SREZ_FILE_IMPORT_E2E !== '1', 'Run with the isolated file import fixture');
  const expected = process.env.SREZ_CRM_FIXTURE_ORIGIN ?? 'http://localhost:5186';
  if (!baseURL || !/^http:\/\/localhost:\d{1,5}$/.test(baseURL) || baseURL !== expected) {
    throw new Error('File import E2E requires the isolated localhost fixture.');
  }
}

async function openFileImport(page: Page, format: 'CSV' | 'Excel') {
  await page.goto('/login');
  await page.getByLabel('Email или имя пользователя', { exact: true }).fill('crm_owner');
  await page.getByLabel('Пароль', { exact: true }).fill('Local CRM fixture 2026!');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expectIdentity(page, 'crm_owner');
  const availability = page.waitForResponse('**/api/workspace/brands/1/file-imports');
  await page.goto('/studio/brands/1?tab=products');
  expect((await availability).status()).toBe(200);
  await page.getByText('Добавить товар', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Создать вручную' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Импортировать из CRM' })).toBeVisible();
  await page.getByRole('button', { name: `Импортировать из ${format}` }).click();
  return page.getByRole('region', { name: `Импорт из ${format}`, exact: true });
}

async function artifactFolder() {
  const folder = process.env.SREZ_FILE_IMPORT_SCREENSHOTS;
  if (folder) await mkdir(folder, { recursive: true });
  return folder;
}

test('desktop CSV maps custom columns, resolves a price conflict and downloads the report', async ({
  page,
  baseURL,
}) => {
  requireFileFixture(baseURL);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const wizard = await openFileImport(page, 'CSV');
  const folder = await artifactFolder();
  const csvDownload = page.waitForEvent('download');
  await wizard.getByRole('button', { name: 'Скачать шаблон CSV' }).click();
  const template = await csvDownload;
  expect(template.suggestedFilename()).toBe('srez-products.csv');
  if (folder) await template.saveAs(join(folder, template.suggestedFilename()));
  const data = [
    'Ассортимент',
    'ID товара;Изделие;Расценка;Валюта;Цвет;Размер;Артикул',
    'D001;Льняная футболка;3990,50;RUB;Белый;S;00042',
    'D001;Льняная футболка;4090;RUB;Чёрный;M;00043',
    'D002;Куртка с ошибкой;6000;EUR;;;',
  ].join('\n');
  await wizard.locator('input[type=file]').setInputFiles({
    name: 'assortment.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(data, 'utf8'),
  });
  await expect(wizard.getByRole('table')).toContainText('00042');
  await wizard.getByLabel('Строка заголовков').fill('2');
  await wizard.getByRole('button', { name: 'Сопоставить столбцы', exact: true }).click();
  await wizard.getByLabel('Группировка вариантов').selectOption('id');
  await wizard.getByLabel('Название товара (обязательное поле)').selectOption('1');
  await wizard.getByLabel('Цена (обязательное поле)').selectOption('2');
  if (folder) await wizard.screenshot({ path: join(folder, 'import-desktop-mapping.png') });
  await wizard.getByRole('button', { name: 'Подтвердить сопоставление и проверить' }).click();
  await expect(wizard.getByText('Товаров 2 · вариантов 2')).toBeVisible();
  await expect(wizard.getByRole('checkbox', { name: 'Куртка с ошибкой' })).toBeDisabled();
  await expect(wizard.getByText(/Строка 5 · Валюта/)).toBeVisible();
  await wizard.getByRole('checkbox', { name: 'Льняная футболка' }).check();
  await wizard.getByLabel('Цена в рублях').fill('3999,50');
  await wizard.getByRole('button', { name: 'Импортировать', exact: true }).click();
  await wizard.getByRole('button', { name: 'Подтвердить создание черновиков' }).click();
  await expect(wizard.getByRole('status')).toContainText('Импорт завершён');
  const completed = page.waitForEvent('download');
  await wizard.getByRole('button', { name: 'Скачать отчёт CSV' }).click();
  const report = await completed;
  const reportText = await readFile(await report.path(), 'utf8');
  expect(reportText).toContain('Льняная футболка;created');
  expect(reportText).toContain('Куртка с ошибкой;rejected');
  if (folder) await wizard.screenshot({ path: join(folder, 'import-desktop-report.png') });
  await wizard.getByRole('link', { name: 'Открыть товар' }).click();
  await expect(page.getByText('Черновик', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('validation-only preview offers a report without creating a job', async ({
  page,
  baseURL,
}) => {
  requireFileFixture(baseURL);
  const wizard = await openFileImport(page, 'CSV');
  await wizard.locator('input[type=file]').setInputFiles({
    name: 'invalid.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Название,Цена,Валюта\nТовар без верной валюты,100,EUR'),
  });
  await expect(wizard.getByRole('table')).toContainText('EUR');
  await wizard.getByRole('button', { name: 'Сопоставить столбцы', exact: true }).click();
  await wizard.getByLabel('Группировка вариантов').selectOption('row');
  await wizard.getByRole('button', { name: 'Подтвердить сопоставление и проверить' }).click();
  await expect(wizard.getByRole('checkbox', { name: 'Товар без верной валюты' })).toBeDisabled();
  const csv = page.waitForEvent('download');
  await wizard.getByRole('button', { name: 'Скачать отчёт CSV' }).click();
  expect(await readFile(await (await csv).path(), 'utf8')).toContain(
    'Товар без верной валюты;rejected',
  );
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('XLSX template groups three variants and creates a draft without CRM', async ({
    page,
    baseURL,
  }) => {
    requireFileFixture(baseURL);
    const wizard = await openFileImport(page, 'Excel');
    const folder = await artifactFolder();
    const xlsxDownload = page.waitForEvent('download');
    await wizard.getByRole('button', { name: 'Скачать шаблон Excel' }).click();
    const workbook = await xlsxDownload;
    expect(workbook.suggestedFilename()).toBe('srez-products.xlsx');
    if (folder) await workbook.saveAs(join(folder, workbook.suggestedFilename()));
    await wizard.locator('input[type=file]').setInputFiles({
      name: workbook.suggestedFilename(),
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await readFile(await workbook.path()),
    });
    await expect(wizard.getByLabel('Лист Excel')).toContainText('Товары');
    await wizard.getByRole('button', { name: 'Сопоставить столбцы', exact: true }).click();
    await wizard.getByLabel('Группировка вариантов').selectOption('id');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    if (folder) await wizard.screenshot({ path: join(folder, 'import-mobile-mapping.png') });
    await wizard.getByRole('button', { name: 'Подтвердить сопоставление и проверить' }).click();
    await expect(wizard.getByText('Товаров 1 · вариантов 3')).toBeVisible();
    await wizard.getByRole('checkbox', { name: 'Футболка Oversize' }).check();
    await wizard.getByRole('button', { name: 'Импортировать', exact: true }).click();
    await wizard.getByRole('button', { name: 'Подтвердить создание черновиков' }).click();
    await expect(wizard.getByRole('status')).toContainText('Импорт завершён');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    if (folder) await wizard.screenshot({ path: join(folder, 'import-mobile-report.png') });
    await wizard.getByRole('link', { name: 'Открыть товар' }).click();
    await expect(page.getByText('Черновик', { exact: true }).first()).toBeVisible();
    const crm = page.waitForResponse('**/api/workspace/brands/1/crm/connections');
    await page.goto('/studio/brands/1?tab=integrations');
    expect((await crm).status()).toBe(404);
  });
});
