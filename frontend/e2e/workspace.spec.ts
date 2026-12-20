import { expect, test } from '@playwright/test';
import { addStudioBlock } from './studio-fixtures';
import { account, login, requireMVP, suffix } from './mvp-fixtures';

test('workspace switches brands and shows the effective sections for all staff sets', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  requireMVP(baseURL);
  const owner = await account(request, 'owner');
  const employee = await account(request, 'staff');
  const foreign = await account(request, 'other');
  const makeBrand = async (label: string, headers: Record<string, string>) => {
    const slug = 'wp-' + suffix();
    const response = await request.post('/api/brands', { headers, data: { name: label, slug } });
    expect(response.status()).toBe(201);
    return (await response.json()).id as number;
  };
  const id = await makeBrand('Ателье Линия', owner.headers);
  const next = await makeBrand('Дом Форма', owner.headers);
  const other = await makeBrand('Чужой бренд', foreign.headers);
  const path = '/studio/brands/' + id;
  const grant = await request.post(`/api/brands/${id}/invitations`, {
    headers: owner.headers,
    data: { username: employee.username, grants: ['support'] },
  });
  expect(grant.status()).toBe(201);
  const target = (await grant.json()).user_id;
  const changeGrants = async (grants: string[]) => {
    const response = await request.put(`/api/brands/${id}/members/${target}/grants`, {
      headers: owner.headers,
      data: { grants },
    });
    expect(response.status()).toBe(204);
  };
  await login(page, owner);
  await page.goto(path + '?tab=overview');
  const nav = page.getByRole('navigation', { name: 'Разделы кабинета' });
  await expect(nav.getByRole('link')).toHaveText([
    'Обзор',
    'Товары',
    'Дропы',
    'Склад',
    'Заказы',
    'Доставка',
    'Промокоды',
    'QR-коды',
    'Studio',
    'Интеграции',
    'Команда',
    'Настройки бренда',
  ]);
  await page.getByLabel('Активный бренд').selectOption(String(next));
  await expect(page.getByRole('heading', { name: 'Дом Форма' })).toBeVisible();
  await page.goto(path + '?tab=overview');
  await expect(page.getByRole('heading', { name: 'Ателье Линия' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('workspace-desktop.png'), fullPage: true });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  try {
    const staffPage = await context.newPage();
    await login(staffPage, employee);
    const expectNoAccess = async (brand: number, name: string) => {
      const response = staffPage.waitForResponse(
        (res) => new URL(res.url()).pathname === '/api/brands/' + brand + '/manage',
      );
      await staffPage.goto('/studio/brands/' + brand);
      expect((await response).status()).toBe(404);
      await expect(
        staffPage.getByText('Объект не найден или у вас больше нет доступа к нему.'),
      ).toBeVisible();
      await expect(staffPage.getByRole('heading', { name })).toHaveCount(0);
    };
    await expectNoAccess(id, 'Ателье Линия');
    const accepted = await request.post(`/api/brands/${id}/invitations/accept`, {
      headers: employee.headers,
      data: {},
    });
    expect(accepted.status()).toBe(200);
    await staffPage.goto(path + '?tab=orders');
    const staffNav = staffPage.getByRole('navigation', { name: 'Разделы кабинета' });
    await expect(staffNav.getByRole('link', { name: 'Заказы' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const staffLinks = staffNav.getByRole('link');
    await expect(staffLinks).toHaveText(['Обзор', 'Склад', 'Заказы', 'Доставка']);
    await expect(staffPage.getByText('Заказов пока нет')).toBeVisible();
    await staffPage.screenshot({
      path: test.info().outputPath('workspace-mobile.png'),
      fullPage: true,
    });
    await staffPage.goto(path + '?tab=qr');
    await expect(staffPage.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
    await expect(staffPage.getByRole('button', { name: 'Создать QR-код' })).toHaveCount(0);
    await staffPage.goto(path + '?tab=drops');
    await expect(staffPage.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
    await staffPage.goto(path + '?tab=integrations');
    await expect(staffPage.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
    await expect(staffPage.getByRole('button', { name: 'Подключить МойСклад' })).toHaveCount(0);
    await staffPage.goto(path + '/products/new');
    await expect(staffPage.getByText('Этот раздел недоступен для вашей роли.')).toBeVisible();
    await expectNoAccess(other, 'Чужой бренд');
    await changeGrants(['editor']);
    await staffPage.goto(path);
    await expect(staffLinks).toHaveText(['Обзор', 'Товары', 'Дропы', 'Склад', 'QR-коды', 'Studio']);
    await expect(staffNav.getByRole('link', { name: 'Дропы', exact: true })).toHaveAttribute(
      'href',
      path + '?tab=drops',
    );
    await changeGrants(['editor', 'support']);
    await staffPage.goto(path);
    await expect(staffLinks).toHaveText([
      'Обзор',
      'Товары',
      'Дропы',
      'Склад',
      'Заказы',
      'Доставка',
      'QR-коды',
      'Studio',
    ]);
    await staffNav.getByRole('link', { name: 'Studio' }).click();
    const publish = staffPage.getByRole('button', { name: /^Опубликовать( оформление)?$/ });
    await expect(staffPage.locator('.dashboard-sidebar')).toHaveCount(0);
    await expect(
      staffPage.getByRole('heading', { name: 'С чего начнём?', exact: true }),
    ).toBeVisible();
    await expect(publish).toHaveCount(0);
    await staffPage.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await expect(staffPage.getByRole('button', { name: 'Холст', exact: true })).toBeVisible();
    await expect(publish).toHaveCount(0);
    await addStudioBlock(staffPage, 'text');
    const copy = 'Текст редактора ' + suffix();
    await staffPage.getByLabel('Текст', { exact: true }).fill(copy);
    const save = staffPage.getByRole('button', { name: 'Сохранить', exact: true });
    await expect(save).toBeVisible();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(staffPage.getByText('Черновик сохранён. Витрина не изменилась')).toBeVisible();
    await expect(publish).toHaveCount(0);
    const endpoint = '/api/brands/' + id + '/page';
    const draft = await request.get(endpoint + '/manage', { headers: employee.headers });
    expect(draft.ok()).toBe(true);
    const { revision } = await draft.json();
    const denied = await request.post(endpoint + '/publish', {
      headers: employee.headers,
      data: { revision },
    });
    expect(denied.status()).toBe(403);
    await staffPage.reload();
    await expect(
      staffPage
        .frameLocator('iframe[title="Предпросмотр витрины"]')
        .getByText(copy, { exact: true }),
    ).toBeVisible();
    await expect(publish).toHaveCount(0);
  } finally {
    await context.close();
  }
});
