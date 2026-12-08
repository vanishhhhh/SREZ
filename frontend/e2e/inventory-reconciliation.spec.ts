import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { account, login, qaProject, requireMVP, seedCatalog } from './mvp-fixtures';

test('Owner activates an isolated variant, Editor adjusts stock, Support reads movements', async ({
  page,
  browser,
  request,
  baseURL,
}, info) => {
  requireMVP(baseURL);
  test.skip(
    process.env.SREZ_INVENTORY_QA_E2E !== '1',
    'Requires the disposable inventory QA overlay.',
  );
  expect([
    'srez-inventory-phase4b3-qa',
    'srez-phase8c-inventory-qa',
    'srez-browser-inventory-qa',
  ]).toContain(qaProject);
  const owner = await account(request, 'count');
  const editor = await account(request, 'editor');
  const support = await account(request, 'help');
  const { brand, products } = await seedCatalog(request, owner, 1);
  const variant = products[0].variant.id;
  const path = `/api/workspace/brands/${brand.id}/inventory/variants/${variant}`;
  const studio = `/studio/brands/${brand.id}?tab=inventory&variant=${variant}`;
  for (const [member, grant] of [
    [editor, 'editor'],
    [support, 'support'],
  ] as const) {
    expect(
      (
        await request.post(`/api/brands/${brand.id}/invitations`, {
          headers: owner.headers,
          data: { username: member.username, grants: [grant] },
        })
      ).status(),
    ).toBe(201);
    expect(
      (
        await request.post(`/api/brands/${brand.id}/invitations/accept`, {
          headers: member.headers,
          data: {},
        })
      ).status(),
    ).toBe(200);
  }

  await login(page, owner);
  await page.goto(studio);
  await page.getByRole('button', { name: 'Начать сверку' }).click();
  const approval = page.getByRole('dialog');
  await approval.getByLabel('Физический остаток', { exact: true }).fill('7');
  await approval.getByLabel('Причина', { exact: true }).selectOption('opening_adjustment');
  const firstConfirmation = approval.getByRole('checkbox', {
    name: 'Нет действующих старых резервов',
  });
  const nextConfirmation = approval.getByRole('checkbox', {
    name: 'Нет незакрытых обязательств по заказам',
  });
  await expect(firstConfirmation).toBeVisible();
  expect(
    await firstConfirmation.evaluate((input) => {
      const { width, height } = input.getBoundingClientRect();
      return { width, height, labelHeight: input.closest('label')!.getBoundingClientRect().height };
    }),
  ).toMatchObject({ width: 18, height: 18, labelHeight: expect.any(Number) });
  expect(
    await firstConfirmation.evaluate(
      (input) => input.closest('label')!.getBoundingClientRect().height,
    ),
  ).toBeGreaterThanOrEqual(44);
  await firstConfirmation.focus();
  await page.keyboard.press('Tab');
  await expect(nextConfirmation).toBeFocused();
  await expect(nextConfirmation).toHaveCSS('outline-width', '2px');
  await approval.getByLabel('Нет действующих старых резервов').check();
  await approval.getByLabel('Нет незакрытых обязательств по заказам').check();
  await approval.getByLabel('Подтверждаю физический остаток и расхождение').check();
  await expect(approval.getByText('Доступно по каталогу: 5. Расхождение: 2.')).toBeVisible();
  if (process.env.SREZ_VISUAL_CAPTURE === '1') {
    await approval.screenshot({
      path: info.outputPath('reconciliation.png'),
      animations: 'disabled',
    });
  }
  await approval.getByRole('button', { name: 'Подтвердить и активировать' }).click();
  await expect(approval).toHaveCount(0);
  await expect(page.getByText('Расхождение при начальной сверке: +2')).toBeVisible();

  const editorPage = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  await login(editorPage, editor);
  await editorPage.goto(studio);
  await editorPage.getByRole('button', { name: 'Пополнить остаток' }).click();
  const adjustment = editorPage.getByRole('dialog');
  await adjustment.getByLabel('Количество для пополнения').fill('2');
  await adjustment.getByLabel('Причина', { exact: true }).selectOption('supplier_receipt');
  await adjustment.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(adjustment).toHaveCount(0);
  await expect(editorPage.getByText('Поставка', { exact: true })).toBeVisible();
  expect(await (await request.get(path, { headers: owner.headers })).json()).toMatchObject({
    available: 9,
    on_hand: 9,
    held: 0,
    allocated: 0,
    version: 2,
  });

  await editorPage.getByRole('button', { name: 'Скорректировать остаток' }).click();
  await adjustment.getByLabel('Физический остаток', { exact: true }).fill('7');
  await adjustment.getByLabel('Причина', { exact: true }).selectOption('physical_count');
  const concurrent = await request.post(path + '/adjustments', {
    headers: { ...owner.headers, 'Idempotency-Key': randomUUID() },
    data: {
      action: 'replenishment',
      quantity: 1,
      expected_version: 2,
      reason_code: 'supplier_receipt',
    },
  });
  expect(concurrent.status()).toBe(200);
  await adjustment.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(adjustment.getByRole('alert')).toContainText('Состояние остатков изменилось');
  await adjustment.getByRole('button', { name: 'Обновить данные' }).click();
  await expect(adjustment).toHaveCount(0);

  await editorPage.getByRole('button', { name: 'Пополнить остаток' }).click();
  await adjustment.getByLabel('Количество для пополнения').fill('1');
  await adjustment.getByLabel('Причина', { exact: true }).selectOption('supplier_receipt');
  await editorPage.route(
    '**' + path + '/adjustments',
    async (route) => {
      const committed = await route.fetch();
      expect(committed.status()).toBe(200);
      await route.abort();
    },
    { times: 1 },
  );
  await adjustment.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await adjustment.getByRole('button', { name: 'Закрыть и проверить операцию' }).click();
  await editorPage.reload();
  await expect(editorPage.getByRole('button', { name: 'Пополнить остаток' })).toHaveCount(0);
  await editorPage.getByRole('button', { name: 'Повторить предыдущую операцию' }).click();
  await expect(editorPage.getByRole('button', { name: 'Пополнить остаток' })).toBeVisible();
  expect(await (await request.get(path, { headers: owner.headers })).json()).toMatchObject({
    available: 11,
    version: 4,
  });
  await editorPage.close();
  const supportPage = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  await login(supportPage, support);
  await supportPage.goto(studio);
  await expect(supportPage.getByRole('heading', { name: 'История движений' })).toBeVisible();
  await expect(supportPage.getByText('Поставка', { exact: true })).toHaveCount(3);
  await expect(supportPage.getByRole('button', { name: 'Пополнить остаток' })).toHaveCount(0);
  await expect(supportPage.getByRole('button', { name: 'Скорректировать остаток' })).toHaveCount(0);
  expect(
    await supportPage.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  if (process.env.SREZ_VISUAL_CAPTURE === '1') {
    await supportPage.screenshot({
      path: info.outputPath('inventory-history-mobile.png'),
      fullPage: true,
      animations: 'disabled',
    });
  }
  const denied = await request.post(path + '/adjustments', {
    headers: { ...support.headers, 'Idempotency-Key': randomUUID() },
    data: { action: 'correction', quantity: 0, expected_version: 4, reason_code: 'physical_count' },
  });
  expect(denied.status()).toBe(403);
  await supportPage.close();
});
