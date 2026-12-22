import { apiPeriod, dayMs, displayDay, inclusiveEnd, presetRange, shiftDay } from './dates';
import { QuickActions, Setup } from './Setup';
import type { Brand } from '../../lib/types';
import { useState, useId, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Empty, Field, Loading, LoadError, Notice } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import './dashboard.css';

type SalesDay = {
  day: string;
  orders: number;
  paid: number;
  discount_kopecks: string;
  net_kopecks: string;
  gross_kopecks: string;
};
type Sales = Omit<SalesDay, 'day'> & { unallocated_refund_orders: number; trend: SalesDay[] };
type Workload = { demo: boolean; state: string; orders: number };
export type Overview = {
  from: string;
  until: string;
  finance?: { commercial: Sales | null; demo: Sales };
  catalog?: { followers: number; published: number; draft: number; hidden: number };
  inventory?: {
    variants: number;
    low_stock: number;
    unavailable: number;
    unreconciled: number;
    active: number;
  };
  fulfillment?: Workload[];
};

const states: Record<string, string> = {
  ready: 'Ожидают сборки',
  picking: 'На сборке',
  ready_for_shipment: 'Ожидают передачи',
  handed_over: 'Переданы перевозчику',
  delivered: 'Доставлены',
  exception: 'Проблемы доставки',
  cancelled: 'Исполнение отменено',
  returned: 'Физический возврат получен',
};

function amount(kopecks: string): string {
  const value = BigInt(kopecks);
  return `${(value / 100n).toLocaleString('ru-RU')},${String(value % 100n).padStart(2, '0')} ₽`;
}

export function Metrics({
  entries,
  filters,
}: {
  entries: [string, string | number][];
  filters?: (string | undefined)[];
}) {
  return (
    <dl className="workspace-metrics">
      {entries.map(([label, value], i) => (
        <div key={label}>
          <dt>{filters?.[i] ? <Link to={filters[i]}>{label}</Link> : label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type PeriodProps = {
  moscow?: boolean;
  from: string;
  until: string;
  today?: string;
  onChange: (period: Pick<Overview, 'from' | 'until'>) => void;
  reset?: boolean;
};
export function PeriodPicker(props: PeriodProps) {
  return <PeriodForm key={props.from + props.until} {...props} />;
}
function PeriodForm({ from, until, today, onChange, reset, moscow }: PeriodProps) {
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(inclusiveEnd(until));

  return (
    <form
      className="workspace-range dashboard-period"

      onSubmit={(event) => {
        event.preventDefault();
        onChange(apiPeriod(start, end));
      }}
    >
      <div className="period-presets">
        {[7, 30, 90].map((days) => {
          const range = presetRange(days, today);
          return (
            <button
              type="button"
              key={days}
              aria-pressed={start === range.from && end === inclusiveEnd(range.until)}
              onClick={() => {
                const selected = presetRange(days, today);
                setStart(selected.from);
                setEnd(inclusiveEnd(selected.until));
                onChange(selected);
              }}
            >
              {days} дней
            </button>
          );
        })}
      </div>
      <Field label="Начало периода">
        <input
          name="from"
          type="date"
          value={start}
          onChange={(event) => setStart(event.target.value)}
          required
        />
      </Field>
      <Field label="Конец периода">
        <input
          name="end"
          type="date"
          value={end}
          onChange={(event) => setEnd(event.target.value)}
          required
        />
      </Field>
      <Button type="submit">Применить</Button>
      <details className="period-help">
        <summary>Как считаются дни?</summary>
        <p>
          Обе даты входят в период. Сутки отсчитываются{' '}
          {moscow ? 'по московскому времени' : 'по UTC'}.
        </p>
      </details>
      {reset && (
        <Link className="text-link" to="?tab=overview">
          Сбросить
        </Link>
      )}
    </form>
  );
}

export function previousPeriod({ from, until }: Overview) {
  return {
    from: new Date(2 * Date.parse(from) - Date.parse(until)).toISOString().slice(0, 10),
    until: from,
  };
}
function average(sales: Pick<Sales, 'paid' | 'net_kopecks'>) {
  return sales.paid
    ? (BigInt(sales.net_kopecks) + BigInt(Math.floor(sales.paid / 2))) / BigInt(sales.paid)
    : undefined;
}
export function change(value: bigint, base?: bigint) {
  if (base === undefined || base === 0n) return null;
  const delta = value - base;
  const magnitude = ((delta < 0n ? -delta : delta) * 1000n + base / 2n) / base;
  return {
    direction: delta > 0n ? 'up' : delta < 0n ? 'down' : 'flat',
    label:
      (delta > 0n ? '↑ ' : delta < 0n ? '↓ ' : '') +
      (delta !== 0n && !magnitude ? '<0,1' : (Number(magnitude) / 10).toLocaleString('ru-RU')) +
      ' %',
  };
}
function KPI({
  title,
  value,
  base,
  series,
  currency = false,
}: {
  title: string;
  value?: bigint;
  base?: bigint;
  series?: number[];
  currency?: boolean;
}) {
  const diff = value === undefined ? null : change(value, base);
  const max = Math.max(1, ...(series ?? []));
  return (
    <div>
      <dt>{title}</dt>
      <dd>
        {value === undefined
          ? '—'
          : currency
            ? amount(String(value))
            : value.toLocaleString('ru-RU')}
      </dd>
      {(series || currency) && (
        <dd className="kpi-context">
          <span data-direction={diff?.direction}>
            {diff?.label ?? (base === 0n ? 'В прошлом периоде — 0' : 'Без сравнения')}
          </span>
          {series && series.length > 1 && (
            <svg aria-hidden="true" viewBox="0 0 90 26">
              <polyline
                stroke="currentColor"
                strokeWidth="1.7"
                fill="none"
                points={series
                  .map((n, i) =>
                    [(i * 88) / (series.length - 1) + 1, 24 - (n / max) * 22].join(','),
                  )
                  .join(' ')}
              />
            </svg>
          )}
        </dd>
      )}
    </div>
  );
}

const metrics = ['Заказы', 'Оборот', 'Средний чек'] as const;
type Metric = (typeof metrics)[number];
type TrendDay = Pick<SalesDay, 'orders' | 'paid' | 'net_kopecks'>;
type Series = (TrendDay | undefined)[];
function point(row: TrendDay | undefined, metric: Metric) {
  if (metric === 'Средний чек') return row ? average(row) : undefined;
  return BigInt(metric === 'Заказы' ? (row?.orders ?? 0) : (row?.net_kopecks ?? 0));
}
export function Trend({
  current,
  before,
  from,
  until,
  previousFrom,
  demo,
}: {
  current: Series;
  before: Series;
  from: string;
  until: string;
  previousFrom?: string;
  demo: boolean;
}) {
  const [metric, setMetric] = useState<Metric>('Заказы');
  const [active, setActive] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const tip = useId();
  const values = current.map((row) => point(row, metric));
  const previous = before.map((row) => point(row, metric));
  const peak = [...values, ...previous].reduce<bigint>(
    (max, n) => (n !== undefined && n > max ? n : max),
    0n,
  );
  const format = (value?: bigint) =>
    value === undefined
      ? 'нет оплат'
      : metric === 'Заказы'
        ? value.toLocaleString('ru-RU')
        : amount(String(value));
  const height = (value?: bigint) =>
    peak && value ? Number((value * 10000n) / peak) / 100 + '%' : '0%';
  const text = (i: number) =>
    displayDay(shiftDay(from, i)) +
    ' · ' +
    format(values[i]) +
    (previousFrom
      ? ' / ' + displayDay(shiftDay(previousFrom, i)) + ' · ' + format(previous[i])
      : '');
  const empty = !current.some((row) => row?.orders || (metric !== 'Заказы' && row?.paid))
    ? 'Нет заказов за период'
    : metric !== 'Заказы' && !current.some((row) => row?.paid)
      ? 'Нет оплаченных заказов'
      : null;
  const index = active !== null && active < current.length ? active : null;
  return (
    <section className="overview-chart">
      <h3>Динамика {demo ? '· тестовые данные' : ''}</h3>
      <div className="metric-options">
        {metrics.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={name === metric}
            onClick={() => setMetric(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <p>
        {displayDay(from)} — {displayDay(inclusiveEnd(until))}
      </p>
      {previousFrom && (
        <p>
          Серым — {displayDay(previousFrom)} — {displayDay(inclusiveEnd(from))} · заказов{' '}
          {before.reduce((sum, row) => sum + (row?.orders ?? 0), 0)}
        </p>
      )}
      <div className="chart-plot">
        <span>{peak ? format(peak) : ''}</span>
        <span>0</span>
        <div
          className="overview-bars"
          role="group"
          aria-label={metric + ' по дням. Стрелки вправо и влево для выбора даты'}
          style={{ gridTemplateColumns: 'repeat(' + current.length + ',minmax(0,1fr))' }}
        >
          {values.map((value, i) => (
            <button
              type="button"
              key={i}
              style={{ gridColumn: i + 1 }}
              aria-describedby={index === i ? tip : undefined}
              aria-label={text(i)}
              tabIndex={i === Math.min(cursor, current.length - 1) ? 0 : -1}
              onFocus={() => {
                setCursor(i);
                setActive(i);
              }}
              onBlur={() => setActive(null)}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onClick={() => setActive(i)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setActive(null);
                  return;
                }
                const next =
                  event.key === 'ArrowRight'
                    ? i + 1
                    : event.key === 'ArrowLeft'
                      ? i - 1
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? current.length - 1
                          : null;
                if (next === null) return;
                event.preventDefault();
                const button = event.currentTarget.parentElement?.children[next];
                if (button instanceof HTMLElement) button.focus();
              }}
            >
              {previousFrom && (
                <i className="previous-bar" style={{ height: height(previous[i]) }} />
              )}
              <i style={{ height: height(value) }} />
            </button>
          ))}
        </div>
        {empty && <strong className="chart-empty">{empty}</strong>}
        {index !== null && (
          <span role="tooltip" id={tip}>
            {text(index)}
          </span>
        )}
        <footer>
          <span>{displayDay(from)}</span>
          <span>{displayDay(inclusiveEnd(until))}</span>
        </footer>
      </div>
    </section>
  );
}
type Snapshot = {
  data: Overview;
  previous?: Overview;
  permissions?: string[];
  children?: ReactNode;
};
export function OverviewHighlights({ data, previous, permissions = [] }: Snapshot) {
  const { finance, catalog, inventory, fulfillment, from, until } = data;
  const sales = finance?.commercial ?? finance?.demo;
  const demo = finance && !finance.commercial;
  const expected = previousPeriod(data);
  const comparable = previous?.from === expected.from && previous.until === expected.until;
  const prior = comparable
    ? demo
      ? previous.finance?.demo
      : (previous.finance?.commercial ?? undefined)
    : undefined;
  const tasks: [string, number, string?][] = [];
  if (catalog) tasks.push(['Черновики товаров', catalog.draft, 'products']);
  if (inventory)
    tasks.push(
      ['Заканчиваются · размеры и цвета', inventory.low_stock, 'inventory&low_stock=true'],
      ['Нет в наличии', inventory.unavailable, 'inventory'],
      ['Учёт не настроен', inventory.unreconciled, 'inventory&reconciliation=unreconciled'],
    );
  for (const row of fulfillment ?? []) {
    if (['ready', 'ready_for_shipment', 'exception'].includes(row.state))
      tasks.push([
        (row.demo ? 'Тестовые · ' : '') + states[row.state],
        row.orders,
        permissions.includes('delivery.manage')
          ? 'delivery'
          : permissions.includes('orders.read')
            ? 'orders'
            : undefined,
      ]);
  }
  if (!sales && !catalog && !inventory && !fulfillment) return null;
  const pending = tasks.filter(([, n]) => n > 0);
  const days = (Date.parse(until) - Date.parse(from)) / dayMs;
  const timeline = (source: Sales, start: string) => {
    const rows = new Map(
      source.trend.map((row) => [(Date.parse(row.day) - Date.parse(start)) / dayMs, row]),
    );
    return Array.from({ length: days }, (_, index) => rows.get(index));
  };
  const current = sales ? timeline(sales, from) : [];
  const before = prior && previous ? timeline(prior, previous.from) : [];

  return (
    <>
      {(sales || catalog || inventory) && (
        <div className="overview-totals">
          <dl className="workspace-metrics">
            {sales && (
              <>
                <KPI
                  title={demo ? 'Тестовый оборот до возвратов' : 'Оборот до возвратов'}
                  currency
                  value={BigInt(sales.net_kopecks)}
                  base={prior && BigInt(prior.net_kopecks)}
                  series={current.map((row) => Number(row?.net_kopecks ?? 0))}
                />
                <KPI
                  title={demo ? 'Тестовые заказы' : 'Заказы'}
                  value={BigInt(sales.orders)}
                  base={prior && BigInt(prior.orders)}
                  series={current.map((row) => row?.orders ?? 0)}
                />
                <KPI
                  title={demo ? 'Средний чек · тест' : 'Средний чек'}
                  currency
                  value={average(sales)}
                  base={prior ? average(prior) : undefined}
                />
              </>
            )}
            {catalog && <KPI title="Подписчики · сейчас" value={BigInt(catalog.followers)} />}
            {!sales && catalog && (
              <KPI
                title="Товары"
                value={BigInt(catalog.published + catalog.hidden + catalog.draft)}
              />
            )}
            {!sales && inventory && (
              <KPI title="Заканчиваются" value={BigInt(inventory.low_stock)} />
            )}
          </dl>
        </div>
      )}
      <div className="overview-summary">
        {sales && (
          <Trend
            current={current}
            before={before}
            from={from}
            until={until}
            previousFrom={prior ? previous?.from : undefined}
            demo={!!demo}
          />
        )}
        {(tasks.length > 0 || fulfillment) && (
          <section>
            <h3>Требуют внимания</h3>
            {pending.length ? (
              <dl>
                {pending.map(([label, count, target]) => (
                  <div key={label}>
                    <dt>
                      {target && permissions.length ? (
                        <Link to={'?tab=' + target}>{label}</Link>
                      ) : (
                        label
                      )}
                    </dt>
                    <dd>{count}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>По доступным показателям нет задач.</p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
function SalesSummary({ sales, showTotals = false }: { sales: Sales; showTotals?: boolean }) {
  const scale = Math.max(1, ...sales.trend.map((day) => day.orders));
  return (
    <>
      <Metrics
        entries={[
          ...(showTotals
            ? ([
                ['Заказы', sales.orders],
                ['Оплачено до возвратов', amount(sales.net_kopecks)],
              ] as [string, string | number][])
            : []),
          ['Подтверждённая оплата', sales.paid],
          ['До скидок', amount(sales.gross_kopecks)],
          ['Выданные скидки', amount(sales.discount_kopecks)],
        ]}
      />
      {sales.unallocated_refund_orders > 0 && (
        <Notice>
          Заказы с попытками возврата общего заказа: {sales.unallocated_refund_orders}. Суммы
          возвратов по брендам недоступны.
        </Notice>
      )}
      {sales.trend.length > 0 ? (
        <div className="workspace-trend" role="region" aria-label="Динамика заказов" tabIndex={0}>
          <table>
            <caption>Заказы по дням</caption>
            <thead>
              <tr>
                <th scope="col">Дата</th>
                <th scope="col">Заказы</th>
                <th scope="col">Оплачены</th>
                <th scope="col">До скидок</th>
                <th scope="col">Скидки</th>
                <th scope="col">До возвратов</th>
              </tr>
            </thead>
            <tbody>
              {sales.trend.map((day) => (
                <tr key={day.day}>
                  <th scope="row">
                    <time dateTime={day.day}>{displayDay(day.day)}</time>
                  </th>
                  <td aria-label={String(day.orders)}>
                    <div className="workspace-trend__value">
                      <span>{day.orders}</span>
                      <span className="workspace-trend__track" aria-hidden="true">
                        <span style={{ width: `${(day.orders / scale) * 100}%` }} />
                      </span>
                    </div>
                  </td>
                  <td>{day.paid}</td>
                  <td>{amount(day.gross_kopecks)}</td>
                  <td>{amount(day.discount_kopecks)}</td>
                  <td>{amount(day.net_kopecks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>За выбранный период заказов нет.</p>
      )}
    </>
  );
}

type DashboardProps = { brand: Brand; permissions: string[]; sections: string[] };
export function WorkspaceDashboard(props: DashboardProps) {
  const account = useSyncExternalStore(session.subscribe, session.snapshot).user?.id;
  return account ? <DashboardContent key={account + ':' + props.brand.id} {...props} /> : null;
}
function DashboardContent({ brand: profile, permissions, sections }: DashboardProps) {
  const brand = profile.id;
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? '';
  const until = params.get('until') ?? '';
  const query = from || until ? '?' + new URLSearchParams({ from, until }) : '';
  const feed = useLoad(
    (signal) =>
      session.request<Overview>(`/workspace/brands/${brand}/dashboard` + query, {
        auth: true,
        signal,
      }),
    [brand, query],
  );
  const data = feed.loading || feed.error ? null : feed.data;
  const range = data?.finance ? previousPeriod(data) : null;
  const comparison = useLoad(
    (signal) =>
      range
        ? session.request<Overview>(
            '/workspace/brands/' + brand + '/dashboard?' + new URLSearchParams(range),
            { auth: true, signal },
          )
        : Promise.resolve(null),
    [brand, range],
  );

  const setup = data && (
    <Setup
      brand={profile}
      sections={sections}
      data={data}
      canReconcile={permissions.includes('inventory.reconcile')}
    />
  );
  return (
    <section className="workspace-dashboard" aria-labelledby="workspace-overview">
      <h2 id="workspace-overview">Обзор</h2>
      {profile.status === 'draft' && setup}
      <QuickActions brand={profile} sections={sections} />
      <PeriodPicker
        from={from || data?.from || ''}
        until={until || data?.until || ''}
        onChange={(range) => setParams({ tab: 'overview', ...range })}
        reset={!!query}
      />
      <p>
        Заказы по дате создания. Средний чек — по оплаченным заказам до возвратов. Каталог и склад —
        сейчас.
      </p>
      {feed.loading && <Loading />}
      {feed.error && (
        <LoadError
          message={feed.errorStatus === 400 ? 'Укажите период от 1 до 90 дней.' : feed.error}
          retry={feed.reload}
        />
      )}
      {comparison.error && <p role="status">Сравнение с предыдущим периодом недоступно.</p>}
      {data && (
        <DashboardReport
          data={data}
          previous={comparison.data ?? undefined}
          permissions={permissions}
        >
          {profile.status === 'active' && setup}
        </DashboardReport>
      )}
    </section>
  );
}
export function DashboardReport({ data, previous, permissions = [], children }: Snapshot) {
  return (
    <>
      <OverviewHighlights data={data} previous={previous} permissions={permissions} />
      {children}
      <div className="report-summaries">
        {data.finance && (
          <section className="panel sales-detail">
            <p className="workspace-block-scope">За выбранный период</p>
            <h3>Продажи и заказы</h3>
            {data.finance.commercial ? (
              <SalesSummary sales={data.finance.commercial} />
            ) : (
              <p>
                Коммерческие продажи недоступны. Подтверждённые коммерческие платежи сейчас не
                регистрируются.
              </p>
            )}
            <h4>Тестовые заказы</h4>
            <SalesSummary sales={data.finance.demo} showTotals={!!data.finance.commercial} />
            {permissions.includes('orders.read') && (
              <Link className="text-link" to="?tab=orders">
                К заказам
              </Link>
            )}
          </section>
        )}
        {data.catalog && (
          <section className="panel">
            <p className="workspace-block-scope">Сейчас</p>
            <h3>Каталог</h3>
            <Metrics
              entries={[
                ['Товары', data.catalog.published + data.catalog.draft + data.catalog.hidden],
                ['Опубликованы', data.catalog.published],
                ['Черновики', data.catalog.draft],
                ['Скрыты', data.catalog.hidden],
              ]}
            />
            {permissions.includes('products.manage') && (
              <Link className="text-link" to="?tab=products">
                К товарам
              </Link>
            )}
          </section>
        )}
        {data.inventory && (
          <section className="panel">
            <p className="workspace-block-scope">Сейчас</p>
            <h3>Остатки</h3>
            <StockMetrics stock={data.inventory} />
            {data.inventory.unreconciled > 0 && (
              <Notice>
                Для вариантов без активного учёта показана доступность по каталогу. Физические
                остатки неизвестны.
              </Notice>
            )}
            {permissions.includes('inventory.read') && (
              <Link className="text-link" to="?tab=inventory">
                К остаткам
              </Link>
            )}
          </section>
        )}
        {data.fulfillment && (
          <section className="panel">
            <p className="workspace-block-scope">Статусы заказов за выбранный период</p>
            <h3>Обработка заказов</h3>
            {data.fulfillment.length ? (
              [false, true].map((demo) => {
                const rows = data.fulfillment!.filter((row) => row.demo === demo);
                return rows.length ? (
                  <div key={String(demo)}>
                    <h4>{demo ? 'Тестовые заказы' : 'Рабочие заказы'}</h4>
                    <Metrics
                      entries={rows.map((row) => [states[row.state] ?? row.state, row.orders])}
                    />
                  </div>
                ) : null;
              })
            ) : (
              <p>За этот период нет заказов с зарегистрированным исполнением.</p>
            )}
            {permissions.includes('delivery.manage') && (
              <Link className="text-link" to="?tab=delivery">
                К доставке
              </Link>
            )}
          </section>
        )}
        {!data.finance && !data.catalog && !data.inventory && !data.fulfillment && (
          <Empty title="Показатели недоступны">Для текущих прав нет доступных показателей.</Empty>
        )}
      </div>
    </>
  );
}

export function StockMetrics({
  stock,
  interactive = false,
}: {
  stock: NonNullable<Overview['inventory']>;
  interactive?: boolean;
}) {
  return (
    <Metrics
      entries={[
        ['Размеры и цвета', stock.variants],
        ['Заканчиваются', stock.low_stock],
        ['Нет в наличии', stock.unavailable],
        ['Учёт включён', stock.active],
        ['Учёт не настроен', stock.unreconciled],
      ]}
      filters={
        interactive
          ? [
              '?tab=inventory',
              '?tab=inventory&low_stock=true',
              undefined,
              '?tab=inventory&reconciliation=active',
              '?tab=inventory&reconciliation=unreconciled',
            ]
          : undefined
      }
    />
  );
}
