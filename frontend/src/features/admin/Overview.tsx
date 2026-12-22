import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Notice } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { rub } from '../../lib/pricing';
import { Metrics, PeriodPicker, Trend } from '../dashboard/Dashboard';
import { dayMs, presetRange, shiftDay } from '../dashboard/dates';
import {
  average,
  type Brand,
  query,
  read,
  sales,
  type Order,
  type Page,
  type Summary,
} from './api';
import { BrandFilter } from './BrandFilter';
import { Data, Heading, Panel, Recent } from './Shared';

export function Overview() {
  const [params, setParams] = useSearchParams();
  const [today] = useState(() =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date()),
  );
  const defaults = presetRange(30, today);
  const from = params.get('from') || defaults.from,
    until = params.get('until') || defaults.until;
  const days = (Date.parse(until) - Date.parse(from)) / dayMs;
  const valid = Number.isInteger(days) && days > 0 && days <= 90;
  const brand_id = params.get('brand_id') || '';
  const source = params.get('source');
  const selected: Record<string, string> =
    source === 'simulation' || source === 'test_capture' ? { source } : {};
  const period = { from, until };
  const scoped = { ...period, brand_id };
  const filter = query(scoped);
  const load = useLoad(
    async (signal) => {
      if (!valid) return null;
      const [summary, brands, latest, review] = await Promise.all([
        read<Summary>('dashboard' + filter, signal),
        read<Page<Brand>>('brands' + query({ ...scoped, limit: 5, sort: 'activity' }), signal),
        read<Page<Order>>('orders' + query({ ...scoped, limit: 5 }), signal),
        read<Page<Order>>(
          'orders' + query({ ...scoped, limit: 3, payment_state: 'manual_review' }),
          signal,
        ),
      ]);
      return { summary, brands: brands.items, latest, review };
    },
    [filter, valid],
  );
  return (
    <>
      <Heading title="Обзор" />
      <div className="workspace-dashboard pa-dashboard">
        <div className="pa-period">
          <PeriodPicker
            moscow
            today={today}
            from={from}
            until={until}
            onChange={(p) => setParams({ ...p, ...selected, ...(brand_id ? { brand_id } : {}) })}
          />
          <BrandFilter
            value={brand_id}
            onChange={(value) =>
              setParams({ ...period, ...selected, ...(value ? { brand_id: value } : {}) })
            }
          />
        </div>
        {!valid ? (
          <Notice error>
            Выберите период от 1 до 90 дней.{' '}
            <Link className="text-link" to="/admin">
              Сбросить
            </Link>
          </Notice>
        ) : (
          <Data load={load}>
            {({ summary: s, brands, latest, review }) => {
              const sim =
                source === 'simulation' || (source !== 'test_capture' && s.simulated_payments > 0);
              const mixed = sim ? s.confirmed_test_payments > 0 : s.simulated_payments > 0;
              const { total, paid } = sales(s, sim);
              const paidURL =
                '/admin/orders' +
                query({ ...scoped, capture: sim ? 'simulation' : 'test_capture' });
              const context = query({ ...period, source: sim ? 'simulation' : 'test_capture' });
              const brandURL = (brand_id ? '/admin/brands/' + brand_id : '/admin/brands') + context;
              const activity = brands
                .filter((b) => !brand_id || String(b.id) === brand_id)
                .sort((a, b) => b.orders - a.orders);
              const daily = new Map(s.trend.map((d) => [d.date, d]));
              const series = Array.from({ length: days }, (_, i) => {
                const row = daily.get(shiftDay(from, i));
                if (!row) return undefined;
                const v = sales(row, sim);
                return { orders: row.orders, paid: v.paid, net_kopecks: v.total };
              });
              return (
                <>
                  <div className="pa-caption">
                    {mixed && (
                      <div className="metric-options">
                        {[
                          ['simulation', 'Симуляции'],
                          ['test_capture', 'Тест ЮKassa'],
                        ].map(([value, label]) => (
                          <button
                            type="button"
                            key={value}
                            aria-pressed={(value === 'simulation') === sim}
                            onClick={() => setParams({ ...scoped, source: value })}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    <span>
                      {sim ? 'Показаны симуляции оплат.' : 'Показаны тестовые оплаты ЮKassa.'}{' '}
                      Подтверждено в ЮKassa — {s.confirmed_test_payments}. Заказы по дате создания,
                      оборот по дате оплаты. Время московское.
                    </span>
                  </div>
                  {brand_id && (
                    <p className="pa-muted">
                      Оборот и средний чек рассчитаны по товарам выбранного бренда. В списках
                      указаны суммы общих заказов.
                    </p>
                  )}
                  <div className="overview-totals">
                    <Metrics
                      entries={[
                        ['Оборот до возвратов', rub(total)],
                        ['Оплаченные заказы', paid],
                        ['Средний чек', average(total, paid)],
                        ['Бренды', s.brands],
                      ]}
                      filters={[paidURL, paidURL, paidURL, brandURL]}
                    />
                  </div>
                  <div className="overview-summary">
                    <Trend current={series} before={[]} from={from} until={until} demo />
                    <Panel title="Активность брендов" to={brandURL}>
                      <p className="pa-muted">Заказы и оборот до возвратов</p>
                      {activity.slice(0, 5).map((b) => (
                        <Link className="pa-row" key={b.id} to={'/admin/brands/' + b.id + context}>
                          <div>
                            <b>{b.name}</b>
                            <small>Заказов · {b.orders}</small>
                          </div>
                          <b>{rub(sales(b, sim).total)}</b>
                        </Link>
                      ))}
                      {!activity.length && <p>Нет брендов</p>}
                    </Panel>
                  </div>
                  <div className="pa-columns">
                    <Recent items={latest.items} to={'/admin/orders' + filter} />
                    <Recent
                      review
                      items={review.items}
                      to={'/admin/orders' + query({ ...scoped, payment_state: 'manual_review' })}
                    />
                  </div>
                </>
              );
            }}
          </Data>
        )}
      </div>
    </>
  );
}
