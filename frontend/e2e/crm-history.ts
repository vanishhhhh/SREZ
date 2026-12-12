import { expect, type Page } from '@playwright/test';

// Exercise the 30-row boundary without 31 provider syncs and their cooldowns.
// Only the history responses are synthetic. Restore the real connection afterwards.
export async function checkHistory(page: Page) {
  const pattern = '**/crm/connections/*/**';
  const date = '2026-01-01T10:00:00Z';
  let latest = 31;
  let failNextList = false;
  await page.route(pattern, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const end = Number(url.searchParams.get('before')) || latest + 1;
    const ids = Array.from({ length: Math.min(30, end - 1) }, (_, i) => end - 1 - i);
    const job = (id: number) => ({
      id,
      state: 'succeeded',
      created_at: date,
      attempts: 1,
      max_attempts: 5,
    });
    if (url.pathname.endsWith('/jobs')) {
      if (request.method() === 'POST') return route.fulfill({ status: 202, json: job(++latest) });
      return route.fulfill({ json: { jobs: ids.map(job) } });
    }
    if (url.pathname.endsWith('/snapshots') && failNextList) {
      failNextList = false;
      return route.fulfill({ status: 503, json: { error: 'storage_unavailable' } });
    }
    if (url.pathname.endsWith('/snapshots'))
      return route.fulfill({
        json: {
          snapshots: ids.map((id) => ({
            id,
            job_id: id,
            finished_at: date,
            started_at: date,
            product_count: 0,
            offer_count: 0,
          })),
        },
      });
    if (url.pathname.endsWith('/assortment'))
      return route.fulfill({ json: { items: [], stock: [], currency: 'RUB', next_page: false } });
    return route.continue();
  });
  const selector = page.getByLabel('Снимок для просмотра');
  const start = page.getByRole('button', { name: 'Запустить синхронизацию' });
  try {
    await page.reload();
    await expect(selector).toHaveValue('31');
    await selector.selectOption('2');
    await start.click();
    await expect(page.getByRole('button', { name: /К последним снимкам.*№32/ })).toBeVisible();
    await expect(selector).toHaveValue('2');
    await selector.selectOption('32');
    await start.click();
    await expect(selector).toHaveValue('33');
    const history = page.locator('section').filter({ has: selector }).last();
    await history.getByRole('button', { name: 'Более ранние' }).click();
    await expect(selector).toHaveValue('3');
    await start.click();
    const back = page.getByRole('button', { name: /К последним снимкам.*№34/ });
    await expect(back).toBeVisible();
    await expect(selector).toHaveValue('3');
    await back.click();
    await expect(selector).toHaveValue('34');
    failNextList = true;
    await start.click();
    await page.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect(selector).toHaveValue('35');
  } finally {
    await page.unroute(pattern);
  }
}

export async function checkMissingStore(page: Page) {
  const pattern = '**/crm/connections/*';
  const missing = '10000000-0000-0000-0000-000000000012';
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    const connection = await response.json();
    connection.settings.store_ids.push(missing);
    await route.fulfill({ response, json: connection });
  });
  try {
    await page.reload();
    await page.getByRole('button', { name: 'Изменить настройки' }).click();
    const checkbox = page.getByRole('checkbox', { name: new RegExp(missing) });
    await expect(checkbox).toBeChecked();
    const save = page.getByRole('button', { name: 'Сохранить настройки' });
    await expect(save).toBeDisabled();
    await checkbox.click();
    await expect(checkbox).toHaveCount(0);
    await expect(save).toBeEnabled();
  } finally {
    await page.unroute(pattern);
    await page.reload();
  }
}
