import { status, type SizesPage, type GroupPage, type Variant, type StockGroup } from './groups';
import { type Overview, StockMetrics } from '../dashboard/Dashboard';
import { useState } from 'react';
import { InventoryControls } from './InventoryControls';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Empty, Field, Loading, LoadError } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import './inventory.css';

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
    ['Доступно', item.available],
    ['На складе', item.on_hand],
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
      <span>{item.reconciliation === 'unreconciled' ? 'Учёт не настроен' : 'Учёт активен'}</span>
      {item.available === 0 ? (
        <span>Нет в наличии</span>
      ) : (
        item.low_stock && <span className="inventory-low">Низкий остаток</span>
      )}
    </div>
  );
}

function InventorySummary({ brand }: { brand: number }) {
  const summary = useLoad(
    (signal) =>
      session.request<Overview>('/workspace/brands/' + brand + '/dashboard', {
        ...options,
        signal,
      }),
    [brand],
  );
  if (summary.error) return <LoadError message={summary.error} retry={summary.reload} />;
  const stock = summary.data?.inventory;
  if (!stock) return summary.loading ? <p role="status">Загружаем сводку…</p> : null;
  return (
    <div className="stock-summary">
      <StockMetrics stock={stock} interactive />
      <p className="muted">
        Сводка по всему складу. Фильтр «Заканчиваются» также показывает нулевые остатки. Доступно —
        количество для покупки, на складе — фактический остаток.
      </p>
    </div>
  );
}

type GroupProps = {
  group: StockGroup;
  params: URLSearchParams;
  path: string;
  queryString: string;
  refresh: () => void;
};
export function GroupRow(props: GroupProps & { filtered: boolean }) {
  const { group, filtered } = props;
  const [open, setOpen] = useState(false);
  const { available, availability, accounting } = status(group);
  return (
    <details className="stock-group" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="group-name">
          <strong>{group.product_name}</strong>
          <span>{group.color}</span>
        </span>
        <span>
          {filtered ? 'Найдено размеров' : 'Размеров'} · {group.size_count}
        </span>
        <span>
          {filtered ? 'По фильтру' : 'Доступно'}{' '}
          <strong>{available.toLocaleString('ru-RU')} шт.</strong>
        </span>
        <span className="group-level" data-low={availability !== 'В наличии'}>
          {availability}
        </span>
        <span className="group-account">{accounting}</span>
      </summary>

      {open && <Sizes {...props} />}
    </details>
  );
}

function Sizes({ group, params, path, queryString, refresh }: GroupProps) {
  const [cursor, setCursor] = useState('');
  const query = new URLSearchParams(queryString);
  if (cursor) query.set('cursor', cursor);
  const url = path + '/' + group.product_color_id + '/sizes?' + query;
  const feed = useLoad((signal) => session.request<SizesPage>(url, { ...options, signal }), [url]);
  if (feed.loading) return <Loading />;
  if (feed.error) return <LoadError message={feed.error} retry={feed.reload} />;
  const current = feed.data?.items[0];
  if (!current || current.revision !== group.revision)
    return (
      <div role="status">
        Данные склада изменились.{' '}
        <Button variant="outline" onClick={refresh}>
          Обновить список
        </Button>
      </div>
    );
  const next = feed.data?.next_cursor;
  return (
    <>
      <SizeRows items={current.sizes} params={params} />
      {(next || cursor) && (
        <div className="button-row">
          {cursor && (
            <Button variant="outline" onClick={() => setCursor('')}>
              К первым размерам
            </Button>
          )}
          {next && (
            <Button variant="outline" onClick={() => setCursor(next)}>
              Следующие размеры
            </Button>
          )}
        </div>
      )}
    </>
  );
}
export function SizeRows({ items, params }: { items: Variant[]; params: URLSearchParams }) {
  return (
    <>
      <div className="stock-head" aria-hidden="true">
        <span>Размер · SKU</span>
        <div className="inventory-quantities">
          <span>Доступно</span>
          <span>На складе</span>
          <span>В резерве</span>
          <span>Под заказы</span>
        </div>
        <span>Учёт</span>
      </div>
      <ul className="inventory-rows">
        {items.map((item) => (
          <li key={item.id}>
            <Link
              className="inventory-row"
              to={queryLink(params, { variant: String(item.id), movement_cursor: undefined })}
            >
              <div className="inventory-identity">
                <strong>{item.size}</strong>
                <span>{item.sku ? 'SKU ' + item.sku : 'Без артикула'}</span>
              </div>
              <Quantities item={item} />
              <StockStatus item={item} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
export function InventoryList({ brand }: { brand: number }) {
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams();
  for (const key of filters) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  const queryString = query.toString();

  const path = '/workspace/brands/' + brand + '/inventory/groups';
  const cursor = params.get('groupCursor') || '';
  if (cursor) query.set('cursor', cursor);
  const url = path + '?' + query;
  const feed = useLoad((signal) => session.request<GroupPage>(url, { ...options, signal }), [url]);
  const {
    items = [],
    next_cursor: next,
    previous_cursor: previous,
    filtered = false,
  } = feed.data ?? {};
  const pageLink = (target?: string) =>
    queryLink(params, { cursor: undefined, groupPage: undefined, groupCursor: target });
  return (
    <section className="workspace-inventory">
      <h2>Склад</h2>
      <InventorySummary brand={brand} />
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
            <option value="true">Низкий или нулевой</option>
          </select>
        </Field>
        <Field label="Складской учёт">
          <select name="reconciliation" defaultValue={query.get('reconciliation') ?? ''}>
            <option value="">Все размеры и цвета</option>
            <option value="unreconciled">Учёт не настроен</option>
            <option value="active">Учёт активен</option>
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
      ) : items.length ? (
        <div key={url}>
          {filtered && (
            <p className="muted filter-note">
              Количество, наличие и учёт показаны только для размеров, подходящих под фильтры.
            </p>
          )}
          <div className="stock-groups">
            {items.map((group) => (
              <GroupRow
                key={group.product_color_id}
                path={path}
                queryString={queryString}
                refresh={feed.reload}
                group={group}
                params={params}
                filtered={filtered}
              />
            ))}
          </div>
        </div>
      ) : (
        <Empty title="Размеры и цвета не найдены">
          Проверьте параметры поиска или сбросьте фильтры.
        </Empty>
      )}

      {(cursor || next) && (
        <nav className="button-row" aria-label="Страницы склада">
          {cursor && (
            <Link className="text-link" to={pageLink()}>
              В начало
            </Link>
          )}
          {previous && (
            <Link className="text-link" to={pageLink(previous)}>
              Назад
            </Link>
          )}
          {next && (
            <Link className="text-link" to={pageLink(next)}>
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
            <h2>Остатки по размеру и цвету</h2>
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
                    На складе {delta(movement.on_hand_delta)}, в резерве{' '}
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
