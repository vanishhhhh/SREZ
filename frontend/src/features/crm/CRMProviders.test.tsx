import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { hasCatalog, type CRMConnection } from './api';
import { Connections } from './CRMWorkspace';

const base = {
  state: 'active' as const,
  last_checked_at: '2026-12-16T00:00:00Z',
  last_synced_at: null,
  last_product_count: null,
  diagnostic: 'ok',
};
const portal: CRMConnection = {
  ...base,
  id: 2,
  provider: 'bitrix24',
  diagnostic: 'account_mismatch',
  capabilities: { check: false, discovery: false, catalog: false, import: false, deals: false },
};
const legacy: CRMConnection = {
  ...base,
  id: 1,
  provider: 'moysklad',
  settings: { store_ids: ['abc'], price_type_id: 'price', currency_id: 'rub', currency: 'RUB' },
};

function render(...connections: CRMConnection[]) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <Connections connections={connections} />
    </MemoryRouter>,
  );
}

describe('Возможности CRM', () => {
  it('показывает подключение без складских настроек и чужих сообщений', () => {
    expect(hasCatalog(portal)).toBe(false);
    const html = render(portal);
    expect(html).toContain('Битрикс24');
    expect(html).toContain('Реальные сделки не создаются.');
    expect(html).toContain('сохранённому порталу');
    expect(html).not.toContain('МойСклад');
    expect(html).not.toContain('Товаров получено');
  });
  it('сохраняет каталог в ответе прежнего сервера', () => {
    expect(hasCatalog(legacy)).toBe(true);
    const html = render(legacy, portal);
    expect(html).toContain('МойСклад');
    expect(html).toContain('Битрикс24');
    expect(html).toContain('Реальные сделки не создаются.');
    expect(html.match(/Товаров получено/g)).toHaveLength(1);
  });
});
