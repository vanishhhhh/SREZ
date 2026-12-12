import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CRMStock } from './api';
import { StockCell } from './CRMPreview';

const row: CRMStock = {
  offer_id: 'offer',
  store_id: '00000000-0000-0000-0000-000000000011',
  store_name: 'Южный склад',
  quantity_kind: 'free_stock',
  quantity: '0',
  state: 'observed',
};

function render(...rows: CRMStock[]) {
  return renderToStaticMarkup(<StockCell rows={rows} />).replace(/<[^>]+>/g, '');
}

describe('Свободный остаток по складам', () => {
  it('показывает имя из снимка, включая его HTML как обычный текст', () => {
    expect(render(row)).toContain('Южный склад · 0');
    expect(render({ ...row, store_name: '<b>Склад</b>' })).toContain('&lt;b&gt;Склад&lt;/b&gt;');
  });

  it('различает одноимённые склады и старые снимки по полным ID', () => {
    const second = { ...row, store_id: '10000000-0000-0000-0000-000000000011' };
    const text = render(row, second);
    for (const stock of [row, second]) {
      expect(text).toContain(stock.store_id);
      expect(render({ ...stock, store_name: undefined })).toContain(stock.store_id);
      expect(render({ ...stock, store_name: '' })).toContain(stock.store_id);
    }
    expect(
      render({ ...row, state: 'unallocated', store_id: 'unallocated', store_name: undefined }),
    ).toContain('Без привязки к складу');
  });

  it('не округляет, не превращает пропуск в ноль и сохраняет знак', () => {
    expect(render()).toBe('Нет данных');
    expect(render({ ...row, quantity: null, state: 'missing' })).toContain('· Нет данных');
    expect(render({ ...row, quantity: null, state: 'unavailable' })).toContain('· Недоступно');
    expect(render({ ...row, quantity: '9007199254740993.125' })).toContain('9007199254740993.125');
    expect(render({ ...row, quantity: '-0.125', state: 'negative' })).toContain(
      '-0.125 · Отрицательный остаток',
    );
  });

  it('не выдаёт другой показатель за свободный остаток', () => {
    const unknown = JSON.parse('{"quantity_kind":"on_hand","quantity":"12345"}');
    const text = render({ ...row, ...unknown });
    expect(text).toContain('Неизвестный вид остатка');
    expect(text).not.toContain('12345');
  });
});
