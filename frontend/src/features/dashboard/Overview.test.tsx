import { presetRange, recentRange, apiPeriod, inclusiveEnd, displayDay } from './dates';
import { MemoryRouter } from 'react-router-dom';
import { Preview } from './Preview';
import {
  MyBrandsLink,
  WorkspaceHeader,
  brandHome,
  sectionFor,
  isWorkspace,
  BrandNavigation,
  availableSections,
} from './Navigation';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { Checklist, QuickActions } from './Setup';
import { StockMetrics, change, previousPeriod, OverviewHighlights } from './Dashboard';

const period = { from: '2026-09-01', until: '2026-09-04' };
test('only shows returned scopes and counts all catalog states', () => {
  const html = renderToStaticMarkup(
    <OverviewHighlights
      data={{ ...period, catalog: { published: 5, draft: 2, hidden: 1, followers: 9 } }}
    />,
  );
  expect(html).toContain('<dt>Товары</dt><dd>8</dd>');
  expect(html).toContain('Черновики товаров');
  expect(html).not.toContain('оборот');
  expect(html).not.toContain('Динамика');
  expect(renderToStaticMarkup(<OverviewHighlights data={period} />)).toBe('');
});
test('keeps test sales distinct and places orders on calendar days', () => {
  const sales = {
    orders: 2,
    paid: 1,
    gross_kopecks: '100',
    discount_kopecks: '20',
    net_kopecks: '80',
  };
  const html = renderToStaticMarkup(
    <OverviewHighlights
      data={{
        ...period,
        finance: {
          commercial: null,
          demo: {
            ...sales,
            unallocated_refund_orders: 0,
            trend: [{ ...sales, day: '2026-09-03' }],
          },
        },
        fulfillment: [{ state: 'ready_for_shipment', orders: 1, demo: true }],
      }}
    />,
  );
  expect(html).toContain('Тестовый оборот до возвратов');
  expect(html).toContain('0,80 ₽');
  expect(html).toContain('grid-column:3');
  expect(html).toContain('Тестовые · Ожидают передачи');
});

test('keeps owner-only integrations and suspended brand restrictions', () => {
  const permissions = ['promocodes.manage', 'studio.edit'];
  const brand = { status: 'active' } as const;
  expect(availableSections({ brand, permissions, role: 'editor' }).map((s) => s.id)).toEqual([
    'overview',
    'promocodes',
    'qr',
    'page',
  ]);
  expect(availableSections({ brand, permissions: [], role: 'owner' }).map((s) => s.id)).toEqual([
    'overview',
    'integrations',
  ]);
  expect(
    availableSections({ brand: { status: 'suspended' }, permissions, role: 'owner' }).map(
      (s) => s.id,
    ),
  ).toEqual(['overview', 'promocodes']);
});

test('brand selection and switching use overview, explicit sections survive reload', () => {
  for (const id of [12, '74']) {
    const url = new URL(brandHome(id), 'https://example.test');
    expect(url.pathname).toBe('/studio/brands/' + id);
    expect(sectionFor(url.searchParams.get('tab'))).toBe('overview');
  }
  expect(sectionFor('delivery', '9')).toBe('delivery');
  expect(sectionFor(null, '9')).toBe('orders');
  const sections = availableSections({
    brand: { status: 'active' },
    role: 'editor',
    permissions: ['products.manage', 'promocodes.manage'],
  });
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BrandNavigation sections={sections} tab={sectionFor('products')} brandPath={brandHome(12)} />
    </MemoryRouter>,
  );
  expect(html).toContain('/studio/brands/12?tab=products');
  expect(html).toContain('/studio/brands/12?tab=promocodes');
  expect(html).not.toContain('tab=team');
});
test('workspace header is scoped to authenticated workspace and links back to brand selection', () => {
  expect(isWorkspace([{ handle: 'storefront' }], 'authenticated')).toBe(false);
  expect(isWorkspace([{ handle: 'workspace' }], 'anonymous')).toBe(false);
  expect(isWorkspace([{ handle: 'workspace' }], 'authenticated')).toBe(true);
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <WorkspaceHeader username="owner" />
    </MemoryRouter>,
  );
  expect(html).toContain('href="/studio"');
  expect(html).toContain('href="/account"');
  expect(html).toContain('href="/catalog"');
});
test('previous range uses UTC and a zero or absent baseline never yields growth', () => {
  expect(previousPeriod({ from: '2024-03-01', until: '2024-03-03' })).toEqual({
    from: '2024-02-28',
    until: '2024-03-01',
  });
  expect(change(2n, 0n)).toBeNull();
  expect(change(2n)).toBeNull();
  expect(change(0n, 2n)?.label).toBe('↓ 100 %');
});
test('preview is explicitly marked and normal API content has no fixture fallback', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <Preview />
    </MemoryRouter>,
  );
  expect(html).toContain('Все данные вымышлены');
  expect(html).toContain('Пальто из шерсти');
  expect(html).toContain('data-direction="down"');
  expect(html).toContain('data-direction="up"');
  expect(
    renderToStaticMarkup(<OverviewHighlights data={{ ...period, fulfillment: [] }} />),
  ).not.toContain('Популярные товары');
});

test('Мои бренды clears selected brand and section', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/studio/brands/74?tab=inventory']}>
      <MyBrandsLink />
    </MemoryRouter>,
  );
  expect(html).toContain('href="/studio"');
  expect(html).toContain('Мои бренды');
  expect(html).not.toContain('aria-current');
});

test('inventory links expose supported filters but no fake out-of-stock filter', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <StockMetrics
        interactive
        stock={{ variants: 12, low_stock: 2, unavailable: 1, active: 10, unreconciled: 2 }}
      />
    </MemoryRouter>,
  );
  expect(html).toContain('low_stock=true');
  expect(html).toContain('reconciliation=active');
  expect(html).toContain('reconciliation=unreconciled');
  expect(html).toContain('<dt>Нет в наличии</dt><dd>1</dd>');
});

test('quick periods include today in UTC and exclude the following midnight', () => {
  expect(recentRange('2024-03-01', 7)).toEqual({ from: '2024-02-24', until: '2024-03-02' });
  for (const days of [7, 30, 90]) {
    const range = recentRange('2026-01-01', days);
    expect(Date.parse(range.until) - Date.parse(range.from)).toBe(days * 86400000);
  }
});
test('empty financial periods keep chart axes and keyboard targets without inventing sales', () => {
  const zero = {
    orders: 0,
    paid: 0,
    net_kopecks: '0',
    gross_kopecks: '0',
    discount_kopecks: '0',
    trend: [],
    unallocated_refund_orders: 0,
  };
  const html = renderToStaticMarkup(
    <OverviewHighlights
      data={{ ...period, finance: { commercial: null, demo: zero } }}
      previous={{ ...previousPeriod(period), finance: { commercial: null, demo: zero } }}
    />,
  );
  expect(html).toContain('Нет заказов за период');
  expect(html).toContain('overview-bars');
  expect(html).toContain(displayDay('2026-09-03') + ' · 0');
  expect(html).toContain('В прошлом периоде — 0');
  expect(html).toContain('Средний чек');
  expect(html).not.toContain('data-direction=');
  expect(html).not.toContain('NaN');
});
test('quick actions follow section access and suspension', () => {
  const render = (sections: string[], status: 'suspended' | 'active') =>
    renderToStaticMarkup(
      <MemoryRouter>
        <QuickActions sections={sections} brand={{ id: 12, status }} />
      </MemoryRouter>,
    );
  const all = ['orders', 'products', 'promocodes', 'page'];
  expect(render(all, 'active')).toContain('/studio/brands/12/products/new');
  expect(render(all, 'active')).toContain('tab=promocodes&amp;create=1');
  expect(render(all, 'active')).toContain('tab=page');
  expect(render(['orders'], 'active')).not.toContain('промокод');
  expect(render(all, 'suspended')).toBe(render(['orders'], 'active'));
  expect(render([], 'active')).toBe('');
});
test('setup uses saved revisions, actual catalog counts and reconciliation rights', () => {
  const brand = {
    status: 'active' as const,
    name: 'Aster',
    slug: 'aster',
    description: 'Коллекция',
    logo_url: '/logo',
  };
  const data = {
    ...period,
    catalog: { published: 0, draft: 1, hidden: 0, followers: 0 },
    inventory: { variants: 1, active: 0, unreconciled: 1, low_stock: 0, unavailable: 0 },
  };
  const render = (canReconcile: boolean, revision: number) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <Checklist
          canReconcile={canReconcile}
          brand={brand}
          data={data}
          sections={['settings', 'products', 'inventory', 'page']}
          revision={revision}
        />
      </MemoryRouter>,
    );
  expect(render(false, 1)).toBe('');
  expect(render(false, 0)).toContain('tab=page');
  expect(render(false, 0)).not.toContain('tab=inventory');
  expect(render(true, 1)).toContain('reconciliation=unreconciled');
  expect(render(true, 1)).toContain('необязательно');
  expect(render(true, 1)).not.toContain('href="?tab=settings"');
});

test('inclusive date fields convert to the next UTC midnight across month and year boundaries', () => {
  for (const [end, until] of [
    ['2024-02-29', '2024-03-01'],
    ['2026-04-30', '2026-05-01'],
    ['2026-12-31', '2027-01-01'],
  ]) {
    expect(apiPeriod(end, end)).toEqual({ from: end, until });
    expect(inclusiveEnd(until)).toBe(end);
    expect(previousPeriod(apiPeriod(end, end)).until).toBe(end);
  }
  expect(inclusiveEnd('invalid')).toBe('');
  expect(displayDay('2024-02-29')).toContain('29 февр');
});
test('draft setup starts expanded, published recommendations start collapsed', () => {
  const render = (status: 'draft' | 'active') =>
    renderToStaticMarkup(
      <MemoryRouter>
        <Checklist
          canReconcile={false}
          brand={{ status, name: 'Brand', description: '', logo_url: '', slug: 'brand' }}
          sections={['settings', 'page']}
          data={period}
          revision={0}
        />
      </MemoryRouter>,
    );
  expect(render('draft')).toContain('open=""');
  expect(render('draft')).toContain('Опубликовать бренд');
  expect(render('active')).not.toContain('open=""');
  expect(render('active')).not.toContain('Опубликовать бренд');
  expect(render('active')).toContain('Рекомендации');
});

test('selecting a preset after UTC midnight uses the new date but preview stays fixed', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2024-02-29T23:59:59Z'));
    const select = () => presetRange(7);
    expect(select().until).toBe('2024-03-01');
    vi.advanceTimersByTime(1000);
    expect(select()).toEqual({ from: '2024-02-24', until: '2024-03-02' });
    expect(presetRange(7, '2026-11-28').until).toBe('2026-11-29');
  } finally {
    vi.useRealTimers();
  }
});

test('drops require product management and a non-suspended brand', () => {
  const visible = (status: 'active' | 'draft' | 'suspended', permissions: string[]) =>
    availableSections({ brand: { status }, role: 'editor', permissions }).some(
      ({ id }) => id === 'drops',
    );
  expect(visible('active', [])).toBe(false);
  expect(visible('suspended', ['products.manage'])).toBe(false);
  expect(visible('draft', ['products.manage'])).toBe(true);
  expect(visible('active', ['products.manage'])).toBe(true);
});
