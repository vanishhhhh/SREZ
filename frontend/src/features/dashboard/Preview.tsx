import { useState } from 'react';
import { DashboardReport, PeriodPicker, previousPeriod, type Overview } from './Dashboard';
import { recentRange, shiftDay } from './dates';
import { WorkspaceHeader } from './Navigation';
import { Checklist } from './Setup';

const today = '2026-11-28';
const products = [
  [
    'Пальто из шерсти · графит',
    9200,
    'M14 5L6 10 2 28l5 2 4-12-3 23h24l-3-23 4 12 5-2-4-18-8-5-6 9z',
    '#494a4d',
  ],
  [
    'Рубашка из поплина · молочный',
    4800,
    'M14 5L5 10 2 33l6 1 3-14-1 18h20l-1-18 3 14 6-1-3-23-9-5-6 8z',
    '#fffdf4',
  ],
  ['Брюки со складками · чёрный', 5600, 'M10 5h20l3 37H22l-2-25-2 25H7z', '#262625'],
  [
    'Джемпер из мериноса · песок',
    6400,
    'M14 6Q20 14 26 6l9 5 4 22-6 1-4-14 1 17H10l1-17-4 14-6-1 4-22z',
    '#b19c81',
  ],
] as const;
function sample(range: Pick<Overview, 'from' | 'until'>) {
  const days = (Date.parse(range.until) - Date.parse(range.from)) / 86400000;
  const counts = products.map(() => 0);
  const trend = Array.from({ length: days }, (_, i) => {
    const day = shiftDay(range.from, i);
    const offset = (Date.parse(today) - Date.parse(day)) / 86400000;
    const paid = 12 + ((offset * 13) % 9) + (offset < 30 ? 5 : 0);
    const net = paid * ((offset < 30 ? 584000 : 652000) + (offset % 4) * 12000);
    products.forEach((_, rank) => {
      counts[rank] += 4 - rank + ((offset + rank) % 2);
    });
    return {
      day,
      orders: paid + 1,
      paid,
      net_kopecks: String(net),
      discount_kopecks: String(paid * 15000),
      gross_kopecks: String(net + paid * 15000),
    };
  });
  const paid = trend.reduce((sum, row) => sum + row.paid, 0);
  const net = trend.reduce((sum, row) => sum + Number(row.net_kopecks), 0);
  const data: Overview = {
    ...range,
    finance: {
      commercial: null,
      demo: {
        orders: paid + days,
        paid,
        trend,
        net_kopecks: String(net),
        discount_kopecks: String(paid * 15000),
        gross_kopecks: String(net + paid * 15000),
        unallocated_refund_orders: 0,
      },
    },
    catalog: { followers: 3672, published: 89, draft: 6, hidden: 12 },
    inventory: { variants: 328, low_stock: 14, unavailable: 9, active: 325, unreconciled: 3 },
    fulfillment: [
      { demo: true, state: 'ready', orders: 2 },
      { demo: true, state: 'ready_for_shipment', orders: 4 },
      { demo: true, state: 'delivered', orders: paid - 6 },
    ],
  };
  return { data, counts };
}
function Popular({ counts }: { counts: number[] }) {
  return (
    <section className="panel popular">
      <h3>Популярные товары · демо</h3>
      <ol>
        {products.map(([name, price, path, color], index) => (
          <li key={name}>
            <span>{index + 1}</span>
            <div className="rank-thumb" aria-hidden="true">
              {path ? (
                <svg width="52" height="52" viewBox="0 0 40 48">
                  <path d={path} fill={color} stroke="#0003" />
                </svg>
              ) : (
                <span>—</span>
              )}
            </div>
            <div className="rank-name">
              {name}
              <div className="rank-track">
                <div style={{ width: (100 * counts[index]) / counts[0] + '%' }} />
              </div>
            </div>
            <span>{counts[index]} шт.</span>
            <strong>{(price * counts[index]).toLocaleString('ru-RU')} ₽</strong>
          </li>
        ))}
      </ol>
    </section>
  );
}
export function Preview() {
  const [range, setRange] = useState(recentRange(today, 30));
  const [error, setError] = useState(false);
  const { data, counts } = sample(range);
  return (
    <>
      <WorkspaceHeader username="Демо" />
      <div className="dashboard-shell--admin">
        <main className="dashboard-main">
          <div className="container">
            <section className="workspace-dashboard">
              <h1>Обзор · локальная демонстрация</h1>
              <p>
                Все данные вымышлены. Продажи и заказы тестовые. Суммы до возвратов. Дата
                демонстрации — 28 ноября 2026 года.
              </p>
              <PeriodPicker
                {...range}
                today={today}
                onChange={(next) => {
                  const days = (Date.parse(next.until) - Date.parse(next.from)) / 86400000;
                  const invalid =
                    !(days >= 1 && days <= 90) ||
                    next.until > shiftDay(today, 1) ||
                    next.from < '2026-01-01';
                  setError(invalid);
                  if (!invalid) setRange(next);
                }}
              />
              {error && (
                <p role="alert">
                  Выберите от 1 до 90 дней с января по 28 ноября 2026 года. Показан предыдущий
                  выбор.
                </p>
              )}
              <DashboardReport data={data} previous={sample(previousPeriod(data)).data}>
                <Checklist
                  preview
                  canReconcile
                  brand={{
                    name: 'Демо',
                    slug: 'demo',
                    description: 'Демонстрационная коллекция',
                    logo_url: 'demo-logo',
                    status: 'active',
                  }}
                  sections={['settings', 'products', 'page', 'inventory']}
                  data={data}
                  revision={0}
                />
                <Popular counts={counts} />
              </DashboardReport>
            </section>
          </div>
        </main>
      </div>
    </>
  );
}
