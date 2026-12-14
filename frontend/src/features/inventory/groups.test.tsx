import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, test } from 'vitest';
import { status, type StockGroup, type Variant } from './groups';
import { GroupRow, SizeRows } from './Inventory';

function variant(id: number, fields: Partial<Variant> = {}): Variant {
  return {
    id,
    product_id: 7,
    product_name: 'Пальто',
    color: 'Графит',
    size: String(id),
    sku: 'SKU-' + id,
    available: 10,
    low_stock: false,
    on_hand: null,
    held: null,
    allocated: null,
    version: null,
    reconciliation: 'unreconciled',
    ...fields,
  };
}

const stock: StockGroup = {
  product_id: 7,
  product_color_id: 11,
  product_name: 'Пальто',
  color: 'Графит',
  revision: 'r1',
  available: '20',
  size_count: 2,
  active_count: 0,
  low_stock: false,
  has_zero: false,
};
test('availability prioritizes missing sizes independently of partial accounting', () => {
  expect(status(stock)).toMatchObject({
    availability: 'В наличии',
    accounting: 'Учёт не настроен',
  });
  expect(status({ ...stock, low_stock: true, active_count: 2 })).toMatchObject({
    availability: 'Некоторые размеры заканчиваются',
    accounting: 'Учёт активен',
  });
  expect(status({ ...stock, low_stock: true, has_zero: true, active_count: 1 })).toMatchObject({
    availability: 'Не все размеры в наличии',
    accounting: 'Учёт настроен частично',
  });
  expect(status({ ...stock, available: '0', has_zero: true, low_stock: true }).availability).toBe(
    'Нет в наличии',
  );
});
test('aggregate quantities keep exact decimal precision beyond safe integers', () => {
  expect(status({ ...stock, available: '9007199254740993' }).available).toBe(9007199254740993n);
});
test('collapsed disclosure exposes filtered scope without loading sizes', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <GroupRow
        params={new URLSearchParams()}
        path="/groups"
        queryString="q=SKU"
        refresh={() => undefined}
        filtered
        group={stock}
      />
    </MemoryRouter>,
  );
  expect(html).toContain('<details class="stock-group"><summary>');
  expect(html).toContain('Найдено размеров');
  expect(html).toContain('По фильтру');
  expect(html).not.toContain('inventory-row');
});
test('expanded sizes retain group cursor, filters and explicit unknown quantities', () => {
  const params = new URLSearchParams('tab=inventory&q=SKU&groupCursor=abc');
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <SizeRows items={[variant(12), variant(13)]} params={params} />
    </MemoryRouter>,
  );
  expect(html.match(/Неизвестно/g)).toHaveLength(6);
  for (const id of [12, 13]) expect(html).toContain('q=SKU&amp;groupCursor=abc&amp;variant=' + id);
});
