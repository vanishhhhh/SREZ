import { useId, useState, type FormEvent } from 'react';
import { Button, Empty, LoadError, Loading } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { crmAPI, type CRMItem, type CRMSnapshot, type CRMStock } from './api';

const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
export function crmDate(value: string) {
  return date.format(new Date(value));
}

const integerPrice = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
});
const fractionalPrice = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
});
function crmPrice(minor: string) {
  const value = BigInt(minor);
  const fraction = value % 100n;
  if (fraction === 0n) return integerPrice.format(value / 100n);
  return fractionalPrice
    .formatToParts(value / 100n)
    .map(({ type, value }) => (type === 'fraction' ? String(fraction).padStart(2, '0') : value))
    .join('');
}

const stockStates: Record<string, string> = {
  missing: 'Нет данных',
  unavailable: 'Недоступно',
  negative: 'Отрицательный остаток',
  unallocated: 'Без привязки к складу',
};
const priceStates: Record<string, string> = {
  missing: 'Нет цены',
  invalid: 'Ошибка в цене',
  unsupported_currency: 'Другая валюта',
};

export function StockCell({ rows }: { rows: CRMStock[] }) {
  if (!rows.length) return 'Нет данных';
  return (
    <ul className="crm-stock">
      {rows.map((row) => {
        const name = row.store_name?.trim();
        const duplicate =
          name &&
          rows.some(
            (other) => other.store_id !== row.store_id && other.store_name?.trim() === name,
          );
        const store =
          row.state === 'unallocated'
            ? 'Без привязки к складу'
            : name && !duplicate
              ? name
              : `${name || 'Склад'} · ${row.store_id}`;
        return (
          <li key={row.store_id}>
            <span title={row.store_id}>{store}</span> ·{' '}
            <strong>
              {row.quantity_kind !== 'free_stock'
                ? 'Неизвестный вид остатка'
                : (row.quantity ??
                  (row.state === 'unallocated'
                    ? 'Нет данных'
                    : (stockStates[row.state] ?? 'Нет данных')))}
            </strong>
            {row.quantity_kind === 'free_stock' &&
              row.quantity !== null &&
              row.state !== 'unallocated' &&
              stockStates[row.state] && <span className="muted"> · {stockStates[row.state]}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function ItemRow({ item, stock }: { item: CRMItem; stock: CRMStock[] }) {
  return (
    <tr>
      <th scope="row">
        {item.product_name}
        {item.kind === 'variant' && <span className="muted">{item.name}</span>}
      </th>
      <td>{item.sku || '—'}</td>
      <td>{[item.size, item.color].filter(Boolean).join(' · ') || '—'}</td>
      <td>
        {item.price_minor === null
          ? priceStates[item.price_state] || 'Нет данных'
          : crmPrice(item.price_minor)}
      </td>
      <td>
        <StockCell rows={stock} />
      </td>
      <td>{item.archived ? 'В архиве' : 'Активен'}</td>
      <td>
        <time dateTime={item.observed_at}>{crmDate(item.observed_at)}</time>
      </td>
    </tr>
  );
}

export function CRMPreview({
  brand,
  connection,
  snapshot,
}: {
  brand: number;
  connection: number;
  snapshot: CRMSnapshot;
}) {
  const title = useId();
  const search = useId();
  const archiveID = useId();
  const [query, setQuery] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const [archive, setArchive] = useState('');
  const [offset, setOffset] = useState(0);
  const page = useLoad(
    (signal) =>
      crmAPI.assortment(
        brand,
        connection,
        snapshot.id,
        new URLSearchParams({
          q: committedQuery,
          archive,
          offset: String(offset),
        }),
        signal,
      ),
    [brand, connection, snapshot.id, committedQuery, archive, offset],
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setCommittedQuery(query.trim());
  }
  return (
    <section className="panel crm-panel" aria-labelledby={title}>
      <div className="panel-heading">
        <h3 id={title}>Предпросмотр ассортимента</h3>
        <time dateTime={snapshot.finished_at}>{crmDate(snapshot.finished_at)}</time>
      </div>
      <p className="muted">Снимок отражает данные МойСклад на момент синхронизации.</p>
      <form className="crm-filters" onSubmit={submit} role="search">
        <label htmlFor={search}>
          Название или SKU
          <input
            id={search}
            type="search"
            maxLength={64}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label htmlFor={archiveID}>
          Архивный статус
          <select
            id={archiveID}
            value={archive}
            onChange={(event) => {
              setArchive(event.target.value);
              setOffset(0);
            }}
          >
            <option value="">Все товары</option>
            <option value="active">Активные</option>
            <option value="archived">В архиве</option>
          </select>
        </label>
        <Button type="submit" variant="outline">
          Найти
        </Button>
      </form>
      {page.loading ? (
        <Loading />
      ) : page.error ? (
        <LoadError message={page.error} retry={page.reload} />
      ) : (
        page.data &&
        (page.data.items.length ? (
          <>
            <p className="crm-table-hint muted">
              Прокрутите таблицу вправо, чтобы увидеть все столбцы.
            </p>
            <div className="crm-table-scroll" tabIndex={0} role="region" aria-labelledby={title}>
              <table className="crm-table">
                <caption>Товары и варианты из снимка · цены в {page.data.currency}</caption>
                <thead>
                  <tr>
                    {[
                      'Товар и вариант',
                      'SKU',
                      'Размер и цвет',
                      'Цена',
                      'Доступные остатки (free stock)',
                      'Статус',
                      'Получено',
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {page.data.items.map((item) => (
                    <ItemRow
                      key={item.kind + item.id}
                      item={item}
                      stock={page.data?.stock.filter((row) => row.offer_id === item.id) ?? []}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <nav className="button-row crm-pagination" aria-label="Страницы ассортимента">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => setOffset(offset - 30)}
              >
                Назад
              </Button>
              <span role="status">Страница {offset / 30 + 1}</span>
              <Button
                variant="outline"
                disabled={!page.data.next_page}
                onClick={() => setOffset(offset + 30)}
              >
                Далее
              </Button>
            </nav>
          </>
        ) : (
          <Empty title="Товары не найдены">Проверьте поиск и выбранный фильтр.</Empty>
        ))
      )}
    </section>
  );
}
