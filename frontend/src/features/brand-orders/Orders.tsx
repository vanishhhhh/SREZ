import { Link, useSearchParams } from 'react-router-dom';
import { Button, Empty, Field, Loading, LoadError, Media, Notice } from '../../components/ui';
import { session } from '../../lib/client';
import { rub as money, type Pricing } from '../../lib/pricing';
import { useLoad } from '../../lib/hooks';
import { OrderFulfillment } from './Fulfillment';
import './orders.css';

const lifecycle = {
  unpaid: 'Резерв открыт',
  paid: 'Оплата подтверждена',
  cancelled: 'Отменён',
  expired: 'Резерв истёк',
} as const;
const payment = {
  unpaid: 'Не оплачен',
  pending: 'Ожидает подтверждения',
  paid: 'Оплачен',
  refund_pending: 'Возврат обрабатывается',
  partially_refunded: 'Частичный возврат',
  refunded: 'Полный возврат',
  manual_review: 'Требует сверки',
} as const;
type Order = Pricing & {
  id: number;
  created_at: string;
  lifecycle: keyof typeof lifecycle;
  payment_state: keyof typeof payment;
  sandbox: boolean;
  promo_code?: string;
  cancelled_at?: string;
  expired_at?: string;
  paid_recorded_at?: string;
};
type Item = {
  id: number;
  product_name: string;
  color: string;
  size: string;
  quantity: number;
  unit_price_kopecks: string;
  net_kopecks: string;
  image_url?: string;
};
type List = { orders: Order[]; next_cursor: string };
type Detail = { order: Order; items: Item[]; next_item: number };
const keyList = ['number', 'q', 'from', 'until', 'lifecycle', 'payment_state', 'cursor'] as const;
const date = (value: string) =>
  new Date(value).toLocaleString('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }) + ' UTC';
const path = (brand: number) => '/v2/workspace/brands/' + brand + '/orders';

function OrderStates({ order }: { order: Order }) {
  return (
    <div className="brand-order-states">
      <span>
        До скидки {money(order.gross_kopecks)} · Скидка {money(order.discount_kopecks)}{' '}
        {order.promo_code}
      </span>
      <span>{lifecycle[order.lifecycle]}</span>
      <span>Оплата общего заказа: {payment[order.payment_state]}</span>
      {order.sandbox && <span>Тестовый заказ</span>}
    </div>
  );
}

export function BrandOrdersList({
  brand,
  delivery = false,
}: {
  brand: number;
  delivery?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const filters = new URLSearchParams();
  for (const key of keyList) {
    const value = params.get(key);
    if (value) filters.set(key, value);
  }
  const query = filters.toString();
  const filterOnly = new URLSearchParams(filters);
  filterOnly.delete('cursor');
  const feed = useLoad(
    (signal) => session.request<List>(path(brand) + '?' + query, { auth: true, signal }),
    [brand, query],
  );
  return (
    <section className="brand-orders">
      <h2>{delivery ? 'Доставка' : 'Заказы'}</h2>
      {delivery && <p>Откройте заказ, чтобы проверить состояние сборки и отгрузки.</p>}
      <form
        className="brand-order-filters"
        key={filterOnly.toString()}
        onSubmit={(event) => {
          event.preventDefault();
          const next = new URLSearchParams({ tab: delivery ? 'delivery' : 'orders' });
          for (const [k, v] of new FormData(event.currentTarget)) {
            const value = String(v).trim();
            if (value) next.set(k, value);
          }
          setParams(next);
        }}
      >
        <Field label="Номер заказа бренда">
          <input
            name="number"
            inputMode="numeric"
            pattern="[0-9]+"
            maxLength={19}
            defaultValue={filters.get('number') ?? ''}
          />
        </Field>
        <Field label="Название товара">
          <input name="q" maxLength={80} defaultValue={filters.get('q') ?? ''} />
        </Field>
        <Field label="Дата с (UTC)">
          <input name="from" type="date" defaultValue={filters.get('from') ?? ''} />
        </Field>
        <Field label="Дата до (UTC, не включительно)">
          <input name="until" type="date" defaultValue={filters.get('until') ?? ''} />
        </Field>
        <Field label="Статус заказа">
          <select name="lifecycle" defaultValue={filters.get('lifecycle') ?? ''}>
            <option value="">Все</option>
            {Object.entries(lifecycle).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Состояние оплаты">
          <select name="payment_state" defaultValue={filters.get('payment_state') ?? ''}>
            <option value="">Все</option>
            {Object.entries(payment).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <div className="button-row">
          <Button type="submit">Найти</Button>
          {query && (
            <Link className="text-link" to={delivery ? '?tab=delivery' : '?tab=orders'}>
              Сбросить
            </Link>
          )}
        </div>
      </form>
      {feed.loading ? (
        <Loading />
      ) : feed.error ? (
        <LoadError message={feed.error} retry={feed.reload} />
      ) : !feed.data?.orders.length ? (
        <Empty title={query ? 'Заказы не найдены' : 'Заказов пока нет'}>
          {query
            ? 'Измените фильтры или вернитесь к началу списка.'
            : 'Новые заказы этого бренда появятся здесь.'}
        </Empty>
      ) : (
        <ul className="brand-order-list">
          {feed.data.orders.map((order) => (
            <li key={order.id}>
              <Link
                to={'/studio/brands/' + brand + '/orders/' + order.id + '?' + params.toString()}
                className="brand-order-row"
              >
                <div>
                  <strong>Заказ №{order.id}</strong>
                  <time dateTime={order.created_at}>{date(order.created_at)}</time>
                </div>
                <OrderStates order={order} />
                <strong>{money(order.net_kopecks)}</strong>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="button-row">
        {params.has('cursor') && (
          <Button
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete('cursor');
              setParams(next);
            }}
          >
            К началу списка
          </Button>
        )}
        {!feed.loading && !feed.error && feed.data?.next_cursor && (
          <Button
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.set('cursor', feed.data?.next_cursor ?? '');
              setParams(next);
            }}
          >
            Следующая страница
          </Button>
        )}
      </div>
    </section>
  );
}

export function BrandOrderDetail({ brand, id }: { brand: number; id: string }) {
  const [params, setParams] = useSearchParams();
  const after = params.get('after_item');
  const back = new URLSearchParams(params);
  back.delete('after_item');
  back.set('tab', params.get('tab') === 'delivery' ? 'delivery' : 'orders');
  const feed = useLoad(
    (signal) =>
      session.request<Detail>(
        path(brand) +
          '/' +
          encodeURIComponent(id) +
          (after ? '?' + new URLSearchParams({ after_item: after }) : ''),
        { auth: true, signal },
      ),
    [brand, id, after],
  );
  const data = feed.loading || feed.error ? undefined : feed.data;
  return (
    <section className="brand-orders">
      <Link className="text-link" to={'/studio/brands/' + brand + '?' + back}>
        К списку заказов
      </Link>
      {feed.loading && <Loading />}
      {feed.error && <LoadError message={feed.error} retry={feed.reload} />}
      {data && (
        <>
          <h2>Заказ №{data.order.id}</h2>
          <p>
            Сумма бренда: <strong>{money(data.order.net_kopecks)}</strong>
          </p>
          <OrderStates order={data.order} />
          {data.order.sandbox && <Notice>Тестовая оплата не разрешает реальную отгрузку.</Notice>}
          <h3>Товары</h3>
          <ul className="brand-order-list">
            {data.items.map((item) => (
              <li key={item.id} className="brand-order-item">
                <Media src={item.image_url} alt="" className="brand-order-image" />
                <div>
                  <strong>{item.product_name}</strong>
                  <p>
                    {item.color} · {item.size} · {item.quantity} шт.
                  </p>
                </div>
                <div>
                  {money(item.net_kopecks)}
                  <p>{money(item.unit_price_kopecks)} за шт.</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="button-row">
            {after && (
              <Button
                variant="outline"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.delete('after_item');
                  setParams(next);
                }}
              >
                К началу товаров
              </Button>
            )}
            {!!data.next_item && (
              <Button
                variant="outline"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set('after_item', String(data.next_item));
                  setParams(next);
                }}
              >
                Следующие товары
              </Button>
            )}
          </div>
          <OrderFulfillment brand={brand} order={id} />
          <h3>История заказа</h3>
          <ul>
            {(
              [
                ['Создан', data.order.created_at],
                ['Оплата записана', data.order.paid_recorded_at],
                ['Отменён', data.order.cancelled_at],
                ['Резерв истёк', data.order.expired_at],
              ] as const
            )
              .filter((entry) => entry[1])
              .sort((a, b) => Date.parse(a[1]!) - Date.parse(b[1]!))
              .map(([label, value]) => (
                <li key={label}>
                  {label}: <time dateTime={value}>{date(value!)}</time>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}
