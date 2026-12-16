import { expect, test, vi } from 'vitest';
import { api } from '../../lib/api';
import { sectionProducts } from './LocalSection';

test('section cards batch distinct IDs and ignore missing, draft and foreign products', async () => {
  const card = (id: number, brand_id = 7, status = 'published') => ({ id, brand_id, status });
  const products = vi
    .spyOn(api, 'products')
    .mockResolvedValueOnce({
      items: [card(1), card(3)],
      pages: 99,
    } as Awaited<ReturnType<typeof api.products>>)
    .mockResolvedValueOnce({
      items: [card(4, 8), card(5, 7, 'draft'), card(6)],
      pages: 99,
    } as Awaited<ReturnType<typeof api.products>>);
  try {
    const result = await sectionProducts(7, new AbortController().signal, [3, 2, 1, 3, 4, 5, 6]);
    expect(products.mock.calls.map(([params]) => params.toString())).toEqual([
      'brand_id=7&product_ids=3%2C2%2C1',
      'brand_id=7&product_ids=4%2C5%2C6',
    ]);
    expect(result.map((item) => item.id)).toEqual([3, 1, 6]);
  } finally {
    products.mockRestore();
  }
});
