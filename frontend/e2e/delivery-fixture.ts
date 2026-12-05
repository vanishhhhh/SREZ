import type { Page } from '@playwright/test';

export const syntheticDelivery = {
  city: 'Тестовое село',
  no_street: true,
  house: '3',
  postal_code: '123456',
  recipient_name: 'Тест Покупатель',
  phone: '+70000000000',
};
export async function fillDelivery(page: Page) {
  await page.getByLabel('Город или населённый пункт').fill(syntheticDelivery.city);
  await page.getByLabel('В адресе нет улицы').check();
  await page.getByLabel('Дом', { exact: true }).fill(syntheticDelivery.house);
  await page.getByLabel('Индекс', { exact: true }).fill(syntheticDelivery.postal_code);
  await page.getByLabel('Имя получателя').fill(syntheticDelivery.recipient_name);
  await page.getByLabel('Телефон получателя').fill(syntheticDelivery.phone);
}
