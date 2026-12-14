import { useSyncExternalStore } from 'react';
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
type Overview = {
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

export function Metrics({ entries }: { entries: [string, string | number][] }) {
  return (
    <dl className="workspace-metrics">
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SalesSummary({ sales }: { sales: Sales }) {
  const scale = Math.max(1, ...sales.trend.map((day) => day.orders));
  return (
    <>
      <Metrics
        entries={[
          ['Заказы бренда', sales.orders],
          ['Подтверждённая оплата', sales.paid],
          ['До скидок', amount(sales.gross_kopecks)],
          ['Выданные скидки', amount(sales.discount_kopecks)],
          ['Оплачено до возвратов', amount(sales.net_kopecks)],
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
            <caption>Динамика по дате создания (UTC)</caption>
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
                    <time dateTime={day.day}>{day.day}</time>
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

export function WorkspaceDashboard({ brand }: { brand: number }) {
  const account = useSyncExternalStore(session.subscribe, session.snapshot).user?.id;
  return account ? <DashboardContent key={account + ':' + brand} brand={brand} /> : null;
}

function DashboardContent({ brand }: { brand: number }) {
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
  return (
    <section className="workspace-dashboard" aria-labelledby="workspace-overview">
      <h2 id="workspace-overview">Обзор</h2>
      <form
        className="workspace-range"
        key={query + (data?.from ?? '')}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          setParams({
            tab: 'overview',
            from: String(fields.get('from')),
            until: String(fields.get('until')),
          });
        }}
      >
        <Field label="Дата с (UTC)">
          <input name="from" type="date" defaultValue={from || data?.from} required />
        </Field>
        <Field label="Дата до (UTC, не включительно)">
          <input name="until" type="date" defaultValue={until || data?.until} required />
        </Field>
        <Button type="submit">Показать период</Button>
        {query && (
          <Link className="text-link" to="?tab=overview">
            Сбросить
          </Link>
        )}
      </form>
      <p>
        Период отбирает заказы по дате создания. Статусы заказов, каталог и остатки показаны на
        текущий момент.
      </p>
      {feed.loading && <Loading />}
      {feed.error && (
        <LoadError
          message={feed.errorStatus === 400 ? 'Укажите период от 1 до 90 дней.' : feed.error}
          retry={feed.reload}
        />
      )}
      {data && (
        <>
          {data.finance && (
            <section className="panel">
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
              <SalesSummary sales={data.finance.demo} />
              <Link className="text-link" to="?tab=orders">
                К заказам
              </Link>
            </section>
          )}
          {data.catalog && (
            <section className="panel">
              <p className="workspace-block-scope">Текущий снимок</p>
              <h3>Каталог</h3>
              <Metrics
                entries={[
                  ['Подписчики', data.catalog.followers],
                  ['Опубликованы', data.catalog.published],
                  ['Черновики', data.catalog.draft],
                  ['Скрыты', data.catalog.hidden],
                ]}
              />
              <Link className="text-link" to="?tab=products">
                К товарам
              </Link>
            </section>
          )}
          {data.inventory && (
            <section className="panel">
              <p className="workspace-block-scope">Текущий снимок</p>
              <h3>Остатки</h3>
              <Metrics
                entries={[
                  ['Варианты', data.inventory.variants],
                  ['Мало в наличии', data.inventory.low_stock],
                  ['Нет в наличии', data.inventory.unavailable],
                  ['Инвентарный учёт активен', data.inventory.active],
                  ['Без активированного учёта', data.inventory.unreconciled],
                ]}
              />
              {data.inventory.unreconciled > 0 && (
                <Notice>
                  Для вариантов без активного учёта показана доступность по каталогу. Физические
                  остатки неизвестны.
                </Notice>
              )}
              <Link className="text-link" to="?tab=inventory">
                К остаткам
              </Link>
            </section>
          )}
          {data.fulfillment && (
            <section className="panel">
              <p className="workspace-block-scope">Статусы заказов за выбранный период</p>
              <h3>Исполнение заказов</h3>
              {data.fulfillment.length ? (
                [false, true].map((demo) => {
                  const rows = data.fulfillment!.filter((row) => row.demo === demo);
                  return rows.length ? (
                    <div key={String(demo)}>
                      <h4>{demo ? 'Тестовое исполнение' : 'Операционные заказы'}</h4>
                      <Metrics
                        entries={rows.map((row) => [states[row.state] ?? row.state, row.orders])}
                      />
                    </div>
                  ) : null;
                })
              ) : (
                <p>За этот период нет заказов с зарегистрированным исполнением.</p>
              )}
              <Link className="text-link" to="?tab=delivery">
                К доставке
              </Link>
            </section>
          )}
          {!data.finance && !data.catalog && !data.inventory && !data.fulfillment && (
            <Empty title="Показатели недоступны">Для текущих прав нет доступных показателей.</Empty>
          )}
        </>
      )}
    </section>
  );
}
