import { expect, type Page } from '@playwright/test';

export function workspaceNavigation(page: Page) {
  return page.getByRole('navigation', { name: 'Разделы кабинета', exact: true });
}

// A brand heading alone is shared by every section, including the default overview.
export async function expectWorkspaceTab(
  page: Page,
  brand: { id: number; name: string },
  tab: string,
) {
  await expect(
    page.getByRole('heading', { level: 1, name: brand.name, exact: true }),
  ).toBeVisible();
  const active = workspaceNavigation(page).locator('a[aria-current="page"]');
  await expect(active).toHaveAttribute('href', '/studio/brands/' + brand.id + '?tab=' + tab);
  await expect(active).toBeVisible();
}

export async function expectWorkspaceProduct(
  page: Page,
  brand: { id: number; name: string },
  product: { id: number; name: string },
) {
  await expectWorkspaceTab(page, brand, 'products');
  const row = page.getByRole('link').filter({ has: page.getByText(product.name, { exact: true }) });
  await expect(row).toHaveAttribute(
    'href',
    '/studio/brands/' + brand.id + '/products/' + product.id,
  );
  await expect(row).toBeVisible();
}
