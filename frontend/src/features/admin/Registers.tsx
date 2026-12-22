import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Button, Empty, Field, Icon } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { useLoad } from '../../lib/hooks';
import { rub } from '../../lib/pricing';
import { Metrics } from '../dashboard/Dashboard';
import { inclusiveEnd, shiftDay } from '../dashboard/dates';
import {
  average,
  brandStatus,
  date,
  detailID,
  payments,
  query,
  read,
  sales,
  sources,
  states,
  type Brand,
  type Page,
  type Order,
} from './api';
import {
  Back,
  Badge,
  Data,
  Heading,
  OrderLink,
  OrderState,
  Recent,
  RestorePosition,
} from './Shared';

import { BrandFilter } from './BrandFilter';
function Options({ values }: { values: Record<string, string> }) {
  return (
    <>
      {Object.entries(values).map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </>
  );
}
function apply(
  event: FormEvent<HTMLFormElement>,
  params: URLSearchParams,
  search?: HTMLFormElement | null,
) {
  event.preventDefault();
  const result = new URLSearchParams(params);
  result.delete('cursor');
  const fields = new FormData(event.currentTarget);
  if (search) for (const [k, v] of new FormData(search)) fields.set(k, v);
  for (const [key, value] of fields) {
    const v = String(value).trim();
    if (!v) result.delete(key);
    else result.set(key, key === 'until' ? shiftDay(v, 1) : v);
  }
  return result;
}
function OrderSearch() {
  const [params, set] = useSearchParams();
  const search = useRef<HTMLFormElement>(null);
  const [rangeError, setRangeError] = useState(false);
  const [advanced, open] = useState(false);
  const [sub, setSub] = useState(params.has('brand_order_id'));
  const get = (k: string) => params.get(k) || '';
  const extra = ['status', 'from', 'until', 'capture'].filter((k) => get(k));
  return (
    <>
      <form
        ref={search}
        className="pa-search"
        onSubmit={(e) => {
          const next = apply(e, params);
          next.delete(sub ? 'order_id' : 'brand_order_id');
          set(next);
        }}
      >
        <Field label="Искать по">
          <select value={sub ? 'sub' : 'order'} onChange={(e) => setSub(e.target.value === 'sub')}>
            <option value="order">Номеру заказа</option>
            <option value="sub">Подзаказу</option>
          </select>
        </Field>
        <Field label={sub ? '№ подзаказа' : '№ заказа'}>
          <input
            key={String(sub)}
            name={sub ? 'brand_order_id' : 'order_id'}
            inputMode="numeric"
            pattern="[1-9][0-9]{0,18}"
            placeholder="Номер"
            defaultValue={get(sub ? 'brand_order_id' : 'order_id')}
          />
        </Field>
        <BrandFilter value={get('brand_id')} />
        <Field label="Оплата">
          <select name="payment_state" defaultValue={get('payment_state')}>
            <option value="">Все состояния</option>
            <Options values={payments} />
          </select>
        </Field>
        <div className="pa-actions">
          <Button type="submit">Найти</Button>
          <Button
            variant="outline"
            onClick={() => {
              if (search.current?.reportValidity()) {
                setRangeError(false);
                open(true);
              }
            }}
          >
            Фильтры{extra.length ? ' · ' + extra.length : ''}
          </Button>
          {params.size > 0 && (
            <Link className="text-link" to="/admin/orders">
              Сбросить
            </Link>
          )}
        </div>
      </form>
      {!!extra.length && (
        <div className="pa-caption">
          {[
            states[get('status')],
            sources[get('capture')],
            get('from') && 'С ' + date(get('from')),
            get('until') && 'По ' + date(inclusiveEnd(get('until'))),
            get('capture') ? 'По дате оплаты' : 'По дате создания',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      )}
      {advanced && (
        <Modal title="Фильтры заказов" className="pa-modal" onClose={() => open(false)}>
          <form
            onSubmit={(e) => {
              const next = apply(e, params, search.current);
              const start = next.get('from'),
                end = next.get('until');
              if (start && end && start >= end) {
                setRangeError(true);
                return;
              }
              next.delete(sub ? 'order_id' : 'brand_order_id');
              set(next);
              open(false);
            }}
          >
            <Field label="Статус заказа">
              <select name="status" defaultValue={get('status')}>
                <option value="">Все статусы</option>
                <Options values={states} />
              </select>
            </Field>
            <Field label="Подтверждённое списание">
              <select name="capture" defaultValue={get('capture')}>
                <option value="">Все заказы</option>
                <Options values={sources} />
              </select>
            </Field>
            <p>Период создания заказа по Москве. При выборе списания — период оплаты.</p>
            <Field label="Дата с">
              <input type="date" name="from" defaultValue={get('from')} />
            </Field>
            <Field label="Дата по">
              <input
                type="date"
                name="until"
                max="9999-12-30"
                defaultValue={inclusiveEnd(get('until'))}
              />
            </Field>
            {rangeError && <p role="alert">Конец периода не может быть раньше начала.</p>}
            <div className="pa-actions">
              <Button type="submit">Применить</Button>
              <Link to="/admin/orders" className="text-link">
                Сбросить всё
              </Link>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function Registry({
  next,
  empty,
  children,
}: {
  next?: string;
  empty: boolean;
  children: ReactNode;
}) {
  const [params, set] = useSearchParams();
  const location = useLocation();
  const trail: string[] = location.state?.cursors ?? [];
  const page = (cursor: string, history: string[]) => {
    const p = new URLSearchParams(params);
    if (cursor) p.set('cursor', cursor);
    else p.delete('cursor');
    set(p, { state: { cursors: history } });
  };
  return (
    <>
      <RestorePosition />
      {empty ? (
        <Empty
          title="Ничего не найдено"
          action={
            <Link className="text-link" to={location.pathname}>
              Сбросить фильтры
            </Link>
          }
        >
          Измените условия поиска.
        </Empty>
      ) : (
        children
      )}
      {(next || params.has('cursor')) && (
        <nav aria-label="Страницы" className="pa-pages">
          <Button
            variant="outline"
            disabled={!params.has('cursor')}
            onClick={() => page(trail.at(-1) || '', trail.slice(0, -1))}
          >
            {!trail.length && params.has('cursor') ? 'В начало' : 'Назад'}
          </Button>
          {!!trail.length || !params.has('cursor') ? (
            <span>Страница {trail.length + 1}</span>
          ) : null}
          <Button
            variant="outline"
            disabled={!next}
            onClick={() => next && page(next, [...trail, params.get('cursor') || ''])}
          >
            Далее
          </Button>
        </nav>
      )}
    </>
  );
}

export function Orders() {
  const [params, set] = useSearchParams();
  const asc = params.get('sort') === 'asc';
  const load = useLoad(
    async (signal) => {
      const q = new URLSearchParams(params);
      q.set('limit', '12');
      return read<Page<Order>>('orders?' + q, signal);
    },
    [params.toString()],
  );
  function sort() {
    const next = new URLSearchParams(params);
    next.delete('cursor');
    if (asc) next.delete('sort');
    else next.set('sort', 'asc');
    set(next);
  }
  return (
    <>
      <Heading title="Заказы" />
      <Data load={load}>
        {(page) => (
          <div className="pa-stack">
            <OrderSearch key={params.toString()} />
            <div className="pa-toolbar">
              <span>Время московское · сумма всего заказа</span>
              <button
                type="button"
                onClick={sort}
                aria-label={
                  asc
                    ? 'По номеру, сначала меньшие. Показать сначала большие'
                    : 'По номеру, сначала большие. Показать сначала меньшие'
                }
              >
                По номеру {asc ? '↑' : '↓'}
              </button>
            </div>
            <Registry empty={!page.items.length} next={page.next_cursor}>
              <div className="pa-table pa-orders">
                <table>
                  <caption>Реестр заказов</caption>
                  <thead>
                    <tr>
                      <th scope="col" aria-sort={asc ? 'ascending' : 'descending'}>
                        Заказ
                      </th>
                      {['Дата', 'Бренды', 'Товары', 'Сумма', 'Оплата', 'Статус заказа'].map((h) => (
                        <th key={h} scope="col" className={h === 'Сумма' ? 'num' : ''}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((o) => (
                      <tr key={o.id} className="pa-click">
                        <th scope="row">
                          <OrderLink order={o} registry />
                        </th>
                        <td data-label="Дата">{date(o.created_at, true)}</td>
                        <td data-label="Бренды">
                          {o.brand_count === 1
                            ? o.brand_name || '1 бренд'
                            : o.brand_count +
                              ' ' +
                              (o.brand_count >= 2 && o.brand_count <= 4 ? 'бренда' : 'брендов')}
                        </td>
                        <td data-label="Товары">{o.quantity} шт.</td>
                        <td data-label="Сумма" className="num">
                          <div>
                            <b>{rub(o.total_kopecks)}</b>
                            {BigInt(o.refunded_kopecks) > 0n && (
                              <small>Возвращено {rub(o.refunded_kopecks)}</small>
                            )}
                          </div>
                        </td>
                        <td data-label="Оплата">
                          <OrderState order={o} payment />
                        </td>
                        <td data-label="Статус заказа">
                          <OrderState order={o} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Registry>
          </div>
        )}
      </Data>
    </>
  );
}

function brandContext(params: URLSearchParams) {
  const period = { from: params.get('from') || '', until: params.get('until') || '' };
  const source = params.get('source') || '';
  return { period, source, context: query({ ...period, source }) };
}
function PeriodNote() {
  const [params] = useSearchParams();
  const {
    period: { from, until },
    source,
  } = brandContext(params);
  const all = new URLSearchParams(params);
  for (const key of ['from', 'until', 'cursor']) all.delete(key);
  return (
    <div className="pa-toolbar">
      <span>
        {from || until
          ? [from && 'С ' + date(from), until && 'по ' + date(inclusiveEnd(until)), 'МСК']
              .filter(Boolean)
              .join(' ')
          : 'За всё время'}
        {sources[source] && ' · Из обзора · ' + sources[source]}
      </span>
      {(from || until) && (
        <Link className="pa-link" to={{ search: all.toString() }}>
          За всё время
        </Link>
      )}
    </div>
  );
}
export function Brands() {
  const [params, set] = useSearchParams();
  const { context } = brandContext(params);
  const filters = new URLSearchParams(params);
  filters.delete('source');
  const load = useLoad(
    (signal) =>
      read<Page<Brand>>('brands' + query({ ...Object.fromEntries(filters), limit: 12 }), signal),
    [params.toString()],
  );
  return (
    <>
      <Heading title="Бренды" />
      <div className="pa-stack">
        <PeriodNote />
        <form key={params.toString()} className="pa-search" onSubmit={(e) => set(apply(e, params))}>
          <Field label="Поиск">
            <input
              type="search"
              maxLength={100}
              name="q"
              defaultValue={params.get('q') || ''}
              placeholder="Название или адрес бренда"
            />
          </Field>
          <Field label="Статус">
            <select name="status" defaultValue={params.get('status') || ''}>
              <option value="">Все статусы</option>
              <Options values={brandStatus} />
            </select>
          </Field>
          <div className="pa-actions">
            <Button type="submit">Найти</Button>
            {params.size > 0 && (
              <Link className="text-link" to="/admin/brands">
                Сбросить
              </Link>
            )}
          </div>
        </form>
        <Data load={load}>
          {(page) => (
            <Registry next={page.next_cursor} empty={!page.items.length}>
              <div className="pa-table">
                <table>
                  <caption>Реестр брендов</caption>
                  <thead>
                    <tr>
                      {[
                        'Бренд',
                        'Статус',
                        'Товары',
                        'Заказы',
                        'Оборот до возвратов',
                        'Регистрация',
                      ].map((h, i) => (
                        <th key={h} scope="col" className={i === 4 ? 'num' : ''}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((b) => (
                      <tr key={b.id} className="pa-click">
                        <th scope="row">
                          <Link
                            className="pa-link"
                            state={{ registry: 'brands' }}
                            to={'/admin/brands/' + b.id + context}
                          >
                            {b.name}
                          </Link>
                        </th>
                        <td data-label="Статус">
                          <Badge state={b.status} label={brandStatus[b.status]} />
                        </td>
                        <td data-label="Товары">{b.products}</td>
                        <td data-label="Заказы">{b.orders}</td>
                        <td className="num" data-label="Оборот">
                          <div>
                            <b>{rub(b.test_turnover_kopecks)}</b> · ЮKassa
                            <small>{rub(b.simulated_turnover_kopecks)} · симуляции</small>
                          </div>
                        </td>
                        <td data-label="Регистрация">{date(b.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Registry>
          )}
        </Data>
      </div>
    </>
  );
}

export function BrandDetail() {
  const id = detailID(useParams().id);
  const [params] = useSearchParams();
  const { period, source } = brandContext(params);
  const url = '/admin/orders' + query({ brand_id: id, ...period });
  const load = useLoad(
    async (signal) => {
      const [brand, orders] = await Promise.all([
        read<Brand>('brands/' + id + query(period), signal),
        read<Page<Order>>('orders' + query({ limit: 5, brand_id: id, ...period }), signal),
      ]);
      return { brand, orders };
    },
    [url],
  );
  return (
    <>
      <Back kind="brands" />
      <Data load={load}>
        {({ brand: b, orders }) => (
          <>
            <Heading title={b.name}>
              <Badge state={b.status} label={brandStatus[b.status]} />
            </Heading>
            <div className="pa-stack">
              <div className="pa-toolbar">
                <span>
                  Бренд № {b.id} · Регистрация {date(b.created_at)}
                </span>
                {b.status === 'active' && b.slug && (
                  <Link className="pa-link" to={'/brands/' + encodeURIComponent(b.slug)}>
                    Открыть витрину <Icon size={16} />
                  </Link>
                )}
              </div>
              <PeriodNote />
              <div className="overview-totals">
                <Metrics
                  entries={[
                    ['Товары', b.products],
                    ['Заказы', b.orders],
                  ]}
                  filters={[undefined, url]}
                />
              </div>
              <div className="pa-sales">
                {(source === 'test_capture' ? [false, true] : [true, false]).map((sim) => {
                  const { paid, total } = sales(b, sim);
                  const target = url + '&capture=' + (sim ? 'simulation' : 'test_capture');
                  return (
                    <PanelSales
                      key={String(sim)}
                      title={sim ? 'Симуляции' : 'Тестовые оплаты ЮKassa'}
                      paid={paid}
                      total={total}
                      to={target}
                    />
                  );
                })}
              </div>
              <div className="pa-toolbar">
                <span>В списке указаны суммы общих заказов</span>
                <Link className="pa-link" to={url}>
                  Все заказы бренда <Icon size={15} />
                </Link>
              </div>
              <Recent items={orders.items} to={url} />
            </div>
          </>
        )}
      </Data>
    </>
  );
}
function PanelSales({
  title,
  paid,
  total,
  to,
}: {
  title: string;
  paid: number;
  total: string;
  to: string;
}) {
  return (
    <section className="pa-panel">
      <div className="pa-heading">
        <h2>{title}</h2>
      </div>
      <div className="pa-row">
        <span>Оборот до возвратов</span>
        <b>{rub(total)}</b>
      </div>
      <Link to={to} className="pa-row">
        <span>
          Оплаченные заказы <Icon size={14} />
        </span>
        <b>{paid}</b>
      </Link>
      <div className="pa-row">
        <span>Средний чек</span>
        <b>{average(total, paid)}</b>
      </div>
    </section>
  );
}
