import { useState } from 'react';
import { InventoryControls } from './InventoryControls';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Empty, Field, Loading, LoadError } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import './inventory.css';

type Variant = {
  id: number;
  product_name: string;
  color: string;
  size: string;
  sku: string;
  available: number;
  on_hand: number | null;
  held: number | null;
  allocated: number | null;
  version: number | null;
  reconciliation: 'unreconciled' | 'active';
  low_stock: boolean;
};

const movementLabels = {
  initial_count: 'Начальная сверка',
  replenishment: 'Пополнение',
  correction: 'Корректировка',
  reservation: 'Резерв',
  release: 'Освобождение резерва',
  allocation: 'Подтверждён заказ',
  allocation_release: 'Снято обязательство по заказу',
  shipment_handover: 'Передача отправления',
  return_receipt: 'Приёмка возврата',
} as const;

type Movement = {
  id: number;
  kind: keyof typeof movementLabels;
  actor_kind: 'operator' | 'system';
  on_hand_delta: number;
  held_delta: number;
  allocated_delta: number;
  created_at: string;
  reason_code: string;
};

type Page<T> = { items: T[]; next_cursor: string };
const filters = ['q', 'low_stock', 'reconciliation'] as const;
const stockPath = (brand: number) => '/workspace/brands/' + brand + '/inventory/variants';
const options = { auth: true } as const;

function queryLink(params: URLSearchParams, changes: Record<string, string | undefined>) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return '?' + next.toString();
}

function VariantIdentity({ item }: { item: Variant }) {
  return (
    <div className="inventory-identity">
      <strong>{item.product_name}</strong>
      <span>
        {[item.color, item.size, item.sku && 'SKU ' + item.sku].filter(Boolean).join(' · ')}
      </span>
    </div>
  );
}

function Quantities({ item }: { item: Variant }) {
  const quantities = [
    ['Доступно к покупке', item.available],
    ['Физический остаток', item.on_hand],
    ['В резерве', item.held],
    ['Под заказы', item.allocated],
  ] as const;
  return (
    <dl className="inventory-quantities">
      {quantities.map(([label, count]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={count === null ? 'muted' : undefined}>{count ?? 'Неизвестно'}</dd>
        </div>
      ))}
    </dl>
  );
}

function StockStatus({ item }: { item: Variant }) {
  return (
    <div className="inventory-tags">
      <span>{item.reconciliation === 'unreconciled' ? 'Требуется сверка' : 'Сверен'}</span>
      {item.low_stock && <span className="inventory-low">Низкий остаток</span>}
    </div>
  );
}

export function InventoryList({ brand }: { brand: number }) {
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams();
  for (const key of [...filters, 'cursor']) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  const queryString = query.toString();
  query.delete('cursor');
  const feed = useLoad(
    (signal) =>
      session.request<Page<Variant>>(stockPath(brand) + '?' + queryString, { ...options, signal }),
    [brand, queryString],
  );
  return (
    <section className="workspace-inventory">
      <h2>Склад</h2>
      <form
        className="inventory-filters"
        key={query.toString()}
        onSubmit={(event) => {
          event.preventDefault();
          const next = new URLSearchParams({ tab: 'inventory' });
          for (const [key, value] of new FormData(event.currentTarget)) {
            const text = String(value).trim();
            if (text) next.set(key, text);
          }
          setParams(next);
        }}
      >
        <Field label="Название товара или SKU">
          <input name="q" maxLength={80} defaultValue={query.get('q') ?? ''} />
        </Field>
        <Field label="Остаток">
          <select name="low_stock" defaultValue={query.get('low_stock') ?? ''}>
            <option value="">Любой</option>
            <option value="true">Низкий</option>
          </select>
        </Field>
        <Field label="Состояние сверки">
          <select name="reconciliation" defaultValue={query.get('reconciliation') ?? ''}>
            <option value="">Все варианты</option>
            <option value="unreconciled">Требуется сверка</option>
            <option value="active">Сверенные</option>
          </select>
        </Field>
        <div className="button-row">
          <Button type="submit">Найти</Button>
          {queryString && (
            <Link className="text-link" to="?tab=inventory">
              Сбросить
            </Link>
          )}
        </div>
      </form>
      {feed.loading ? (
        <Loading />
      ) : feed.error ? (
        <LoadError message={feed.error} retry={feed.reload} />
      ) : feed.data?.items.length ? (
        <ul className="inventory-rows">
          {feed.data.items.map((item) => (
            <li key={item.id}>
              <Link
                className="inventory-row"
                to={queryLink(params, { variant: String(item.id), movement_cursor: undefined })}
              >
                <VariantIdentity item={item} />
                <Quantities item={item} />
                <StockStatus item={item} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="Варианты не найдены">Проверьте параметры поиска или сбросьте фильтры.</Empty>
      )}
      {!feed.loading && !feed.error && (params.has('cursor') || feed.data?.next_cursor) && (
        <nav className="button-row" aria-label="Страницы склада">
          {params.has('cursor') && (
            <Link className="text-link" to={queryLink(params, { cursor: undefined })}>
              В начало
            </Link>
          )}
          {feed.data?.next_cursor && (
            <Link className="text-link" to={queryLink(params, { cursor: feed.data.next_cursor })}>
              Следующая страница
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}

const reasonLabels: Record<string, string> = {
  physical_count: 'Физический пересчёт',
  opening_adjustment: 'Подтверждено расхождение при сверке',
  stock_damage: 'Порча товара',
  supplier_receipt: 'Поставка',
  checkout_reserved: 'Оформление заказа',
  order_cancelled: 'Отмена заказа',
  order_expired: 'Истёк срок резерва',
  payment_allocated: 'Подтверждение платежа',
  shipment_confirmed: 'Передача перевозчику',
  fulfillment_cancelled: 'Отмена исполнения',
  physical_return_received: 'Физический возврат получен',
};

const delta = (count: number) => (count > 0 ? '+' + count : String(count));

export function InventoryDetail({ brand, variant }: { brand: number; variant: string }) {
  const [params] = useSearchParams();
  const [revision, setRevision] = useState(0);
  const path = stockPath(brand) + '/' + encodeURIComponent(variant);
  const cursor = params.get('movement_cursor') || '';
  const item = useLoad(
    (signal) => session.request<Variant>(path, { ...options, signal }),
    [path, revision],
  );
  const history = useLoad(
    (signal) =>
      session.request<Page<Movement>>(path + '/movements?' + new URLSearchParams({ cursor }), {
        ...options,
        signal,
      }),
    [path, cursor, revision],
  );
  return (
    <section className="workspace-inventory">
      <Link
        className="text-link"
        to={queryLink(params, { variant: undefined, movement_cursor: undefined })}
      >
        К списку склада
      </Link>
      {item.loading ? (
        <Loading />
      ) : item.error || !item.data ? (
        <LoadError message={item.error || 'Вариант недоступен.'} retry={item.reload} />
      ) : (
        <>
          <div className="panel inventory-detail">
            <h2>Остатки варианта</h2>
            <VariantIdentity item={item.data} />
            <StockStatus item={item.data} />
            <Quantities item={item.data} />
          </div>
          <InventoryControls
            key={path}
            path={path}
            version={item.data.version}
            refresh={() => setRevision((value) => value + 1)}
          />
          <h3>История движений</h3>
          {history.loading ? (
            <Loading />
          ) : history.error ? (
            <LoadError message={history.error} retry={history.reload} />
          ) : history.data?.items.length ? (
            <ul className="inventory-rows">
              {history.data.items.map((movement) => (
                <li className="inventory-movement" key={movement.id}>
                  <strong>{movementLabels[movement.kind]}</strong>
                  <span>{new Date(movement.created_at).toLocaleString('ru-RU')}</span>
                  <span>{movement.actor_kind === 'system' ? 'Система' : 'Оператор'}</span>
                  <span>
                    Физический остаток {delta(movement.on_hand_delta)}, в резерве{' '}
                    {delta(movement.held_delta)}, под заказы {delta(movement.allocated_delta)}
                    {reasonLabels[movement.reason_code] && (
                      <small>{reasonLabels[movement.reason_code]}</small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Движений пока нет" />
          )}
          {!history.loading && !history.error && (cursor || history.data?.next_cursor) && (
            <nav className="button-row" aria-label="Страницы движений">
              {cursor && (
                <Link className="text-link" to={queryLink(params, { movement_cursor: undefined })}>
                  К новым движениям
                </Link>
              )}
              {history.data?.next_cursor && (
                <Link
                  className="text-link"
                  to={queryLink(params, { movement_cursor: history.data.next_cursor })}
                >
                  Следующая страница
                </Link>
              )}
            </nav>
          )}
        </>
      )}
    </section>
  );
}
