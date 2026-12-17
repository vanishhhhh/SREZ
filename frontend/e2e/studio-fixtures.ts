import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { brandPageBlocks } from '../src/lib/brand-page';
import type { BlockType } from '../src/lib/brand-page';
import { fixturePNG } from './media-fixture';

export async function addStudioBlock(page: Page, type: BlockType) {
  const structure = page.getByRole('button', { name: 'Структура', exact: true });
  if (await structure.isVisible()) await structure.click();
  const showStructure = page.getByRole('button', { name: 'Показать структуру', exact: true });
  if (await showStructure.isVisible()) await showStructure.click();
  await page.getByRole('button', { name: 'Добавить блок', exact: true }).click();
  await page
    .getByRole('button', { name: 'Добавить: ' + brandPageBlocks[type].label, exact: true })
    .click();
}

export async function openStudioBlockActions(row: Locator) {
  await row.page().getByRole('button', { name: 'Структура', exact: true }).click();
  const closed = row.locator('.studio-outline__menu:not([open]) > summary');
  if (await closed.count()) await closed.click();
}

export async function stylePanel(page: Page) {
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await page.getByRole('button', { name: 'Стиль страницы', exact: true }).click();
}

export function propertyPanel(page: Page) {
  return page.getByRole('complementary', { name: 'Свойства блока' });
}

export async function chooseStudioPhoto(page: Page, button: Locator, id: number) {
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Медиабиблиотека' });
  const tile = dialog.locator(`button[data-media-id="${id}"]`);
  if (!(await tile.isVisible())) {
    const earlier = dialog.getByRole('button', { name: 'Предыдущая страница фотографий' });
    const later = dialog.getByRole('button', { name: 'Следующая страница фотографий' });
    while (await earlier.isEnabled()) await earlier.click();
    while (!(await tile.isVisible()) && (await later.isEnabled())) await later.click();
  }
  await tile.click();
  await dialog.getByRole('button', { name: 'Использовать фото' }).click();
  await expect(button).toHaveAttribute('data-current-media-id', String(id));
}

export async function startStudioUpload(page: Page, button: Locator, tone: number) {
  const dialog = page.getByRole('dialog', { name: 'Медиабиблиотека' });
  if (!(await dialog.isVisible())) await button.click();
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'studio-photo.png',
    mimeType: 'image/png',
    buffer: fixturePNG(tone),
  });
  await expect(dialog.getByAltText('Предпросмотр выбранной фотографии')).toBeVisible();
  await dialog.getByRole('button', { name: 'Загрузить фотографию' }).click();
  return dialog;
}

export async function finishStudioUpload(dialog: Locator, button: Locator, previous?: string) {
  const selected = dialog.locator('button[data-media-id][aria-pressed="true"]');
  await expect(selected).toHaveCount(1);
  if (previous) await expect(selected).not.toHaveAttribute('data-media-id', previous);
  const id = await selected.getAttribute('data-media-id');
  await dialog.getByRole('button', { name: 'Использовать фото' }).click();
  await expect(button).toHaveAttribute('data-current-media-id', id!);
  return Number(id);
}
