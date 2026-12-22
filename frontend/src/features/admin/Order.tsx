import { useId, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Icon, Media } from '../../components/ui';
import { rub } from '../../lib/pricing';
import { useLoad } from '../../lib/hooks';
import { Back, Data, OrderState, Panel, useStaff } from './Shared';
import { date, detailID, payments, read, type Detail, type Part } from './api';

const events: Record<string, string> = {
  'order.created': 'Заказ создан',
  'order.paid': 'Заказ отмечен оплаченным',
  'order.expired': 'Резерв истёк',
  'order.cancelled': 'Заказ отменён',
  'payment.create_requested': 'Запрошена оплата',
  'payment.pending': 'Оплата в обработке',
  'payment.succeeded': 'Списание подтверждено',
  'payment.canceled': 'Платёж отменён',
  'payment.manual_review': 'Платёж передан на проверку',
  'payment.late_succeeded': 'Позднее подтверждение платежа',
  'payment.waiting_for_capture': 'Ожидается списание',
  'payment.operator_refund_requested': 'Запрошен возврат',
  'payment.refund_succeeded': 'Возврат подтверждён',
  'payment.refund_pending': 'Возврат в обработке',
  'payment.refund_canceled': 'Возврат отменён',
  'payment.late_refund_requested': 'Запрошен возврат поздней оплаты',
  'payment.manual_reconciliation_required': 'Требуется ручная сверка',
  'payment.operation': 'Платёжная операция',
  'fulfillment.approve': 'Подзаказ принят',
  'fulfillment.pick': 'Начата сборка',
  'fulfillment.pack': 'Подзаказ упакован',
  'fulfillment.handover': 'Передан в доставку',
  'fulfillment.deliver': 'Доставлен',
  'fulfillment.cancel': 'Подзаказ отменён',
  'fulfillment.receive_return': 'Возврат получен',
  'fulfillment.report_exception': 'Проблема при исполнении',
};
const refunds: Record<string, string> = {
  succeeded: 'Успешно',
  creating: 'Создаётся',
  pending: 'В обработке',
  canceled: 'Отменён',
  manual_review: 'Нужна проверка',
};

function Breakdown({ part: b, verified }: { part: Part; verified: boolean }) {
  const canOpen = useStaff().permissions.includes('platform.brands.read');
  const [open, toggle] = useState(false);
  const id = useId();
  const name = b.brand_name || 'Бренд № ' + b.brand_id;
  return (
    <tbody>
      <tr>
        <th scope="row">
          <button
            className="pa-expand"
            aria-label={name + ' · Подзаказ № ' + b.id}
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => toggle(!open)}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
            <span>
              {name}
              <small>Подзаказ № {b.id}</small>
            </span>
          </button>
        </th>
        <td data-label="Товары">{b.items.reduce((n, i) => n + i.quantity, 0)} шт.</td>
        <td className="num" data-label="До скидки">
          {rub(b.subtotal_kopecks)}
        </td>
        <td className="num" data-label="Скидка">
          {rub(b.discount_kopecks)}
        </td>
        <td className="num" data-label="Оплачено">
          <b>{verified ? rub(b.total_kopecks) : '—'}</b>
        </td>
      </tr>
      <tr id={id} hidden={!open} className="pa-items">
        <td colSpan={5}>
          {b.items.map((item) => (
            <div className="pa-item" key={item.id}>
              {open && item.image_url && <Media src={item.image_url} alt="" />}
              <div>
                <b>{item.product_name}</b>
                <small>
                  {item.color} · Размер {item.size}
                </small>
              </div>
              <span>
                {item.quantity} шт. × {rub(item.unit_price_kopecks)}
                {BigInt(item.discount_kopecks) > 0n && (
                  <small>Скидка {rub(item.discount_kopecks)}</small>
                )}
              </span>
              <b>{rub(item.total_kopecks)}</b>
            </div>
          ))}
          {canOpen && b.brand_name && (
            <Link className="pa-link" to={'/admin/brands/' + b.brand_id}>
              Карточка бренда <Icon size={15} />
            </Link>
          )}
        </td>
      </tr>
    </tbody>
  );
}
function Distribution({ order: o }: { order: Detail }) {
  const sum = (field: 'subtotal_kopecks' | 'discount_kopecks' | 'total_kopecks') =>
    o.brand_orders.reduce((a, b) => a + BigInt(b[field]), 0n);
  const mismatch =
    sum('total_kopecks') !== BigInt(o.total_kopecks) ||
    o.brand_orders.some(
      (b) => b.items.reduce((n, i) => n + BigInt(i.total_kopecks), 0n) !== BigInt(b.total_kopecks),
    );
  const verified = o.capture_verified && !mismatch;
  return (
    <section className="pa-stack">
      <h2>Распределение по брендам</h2>
      {mismatch && (
        <p role="alert" className="pa-warning">
          Суммы позиций и заказа расходятся. Распределение оплаты требует проверки.
        </p>
      )}
      <div className="pa-table">
        <table>
          <caption>Состав заказа по брендам</caption>
          <thead>
            <tr>
              {['Бренд', 'Товары', 'Сумма до скидки', 'Скидка', 'Оплаченная сумма'].map((h, i) => (
                <th key={h} scope="col" className={i >= 2 ? 'num' : ''}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          {o.brand_orders.map((b) => (
            <Breakdown part={b} verified={verified} key={b.id} />
          ))}
          <tfoot>
            <tr>
              <th scope="row">Итого</th>
              <td data-label="Товары">{o.quantity} шт.</td>
              <td data-label="До скидки" className="num">
                {rub(String(sum('subtotal_kopecks')))}
              </td>
              <td data-label="Скидка" className="num">
                {rub(String(sum('discount_kopecks')))}
              </td>
              <td data-label="Оплачено" className="num">
                {verified ? rub(o.total_kopecks) : '—'}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="pa-muted">
        {!verified
          ? 'Подтверждённое распределение оплаты отсутствует.'
          : o.payment_basis === 'simulation'
            ? 'Суммы оплаты смоделированы и показаны до возвратов.'
            : 'Тестовые списания показаны до возвратов.'}{' '}
        Раскройте бренд, чтобы увидеть товары.
      </p>
    </section>
  );
}

function Details({ order: o }: { order: Detail }) {
  const sim = o.payment_basis === 'simulation';
  const review =
    o.payment_state === 'manual_review' ||
    (o.status === 'paid' && !o.capture_verified) ||
    BigInt(o.refunded_kopecks) > BigInt(o.total_kopecks);
  return (
    <>
      <div className="page-heading pa-order-title">
        <div>
          <h1>Заказ № {o.id}</h1>
          <OrderState order={o} payment />
          <OrderState order={o} />
        </div>
        <div className="pa-total">
          <small>Сумма заказа</small>
          <strong>{rub(o.total_kopecks)}</strong>
        </div>
      </div>
      <div className="pa-stack">
        <div className="pa-toolbar">
          <span>
            {date(o.created_at, true)} МСК · {o.quantity} шт.
          </span>
          <span className="pa-mode">
            {sim
              ? 'Тестовый платёж · симуляция'
              : o.payment_basis === 'test_capture'
                ? 'Тестовый платёж ЮKassa'
                : 'Тестовый заказ · оплата не подтверждена'}
          </span>
        </div>
        {review && (
          <p role="alert" className="pa-warning">
            Требуется ручная проверка. Статус платежа или сумма возврата требуют сверки.
          </p>
        )}
        {o.payment_state === 'pending' && (
          <p className="pa-warning">
            Ожидается подтверждение платежа. Сумма заказа не включена в оборот.
          </p>
        )}
        <Distribution order={o} />
        <div className="pa-columns">
          <Panel title="Платёж">
            <div className="pa-row">
              <span>Состояние</span>
              <b>{payments[o.payment_state]}</b>
            </div>
            <div className="pa-row">
              <span>
                {!o.capture_verified
                  ? 'Подтверждения нет'
                  : sim
                    ? 'Списание в симуляции'
                    : 'Подтверждено в ЮKassa'}
              </span>
              <b>{o.capture_verified ? rub(o.total_kopecks) : '—'}</b>
            </div>
            {o.verified_at && (
              <div className="pa-row">
                <span>Время списания</span>
                <span>{date(o.verified_at, true)} МСК</span>
              </div>
            )}
          </Panel>
          <Panel title="Возвраты">
            {o.refunds.length ? (
              <>
                {o.refunds.map((r, i) => (
                  <div className="pa-row" key={i}>
                    <div>
                      {r.confirmed
                        ? sim
                          ? 'Симуляция возврата'
                          : 'Возврат подтверждён'
                        : r.status === 'succeeded'
                          ? 'Нет подтверждения'
                          : refunds[r.status]}
                      <small>{date(r.created_at, true)} МСК</small>
                    </div>
                    <b>{rub(r.amount_kopecks)}</b>
                  </div>
                ))}
                {o.brand_count > 1 && (
                  <p className="pa-muted">
                    Возврат относится к общему заказу. Распределение между брендами не определено.
                  </p>
                )}
              </>
            ) : (
              <p className="pa-muted">Возвратов по заказу нет</p>
            )}
          </Panel>
        </div>
        <Panel title="История событий">
          <p className="pa-muted">
            Оплата датирована временем списания. Для операций указано время записи в системе.
          </p>
          <ol className="pa-history">
            {o.events.map((e, i) => (
              <li className="pa-row" key={i}>
                <time dateTime={e.at}>{date(e.at, true)} МСК</time>
                <span>
                  {events[e.kind] || 'Изменение заказа'}
                  {e.brand_order_id ? ' · Подзаказ № ' + e.brand_order_id : ''}
                </span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </>
  );
}
export function OrderDetail() {
  const id = detailID(useParams().id);
  const load = useLoad((signal) => read<Detail>('orders/' + id, signal), [id]);
  return (
    <>
      <Back kind="orders" />
      <Data load={load}>{(order) => <Details order={order} />}</Data>
    </>
  );
}
