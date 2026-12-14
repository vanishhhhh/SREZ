import { useEffect, useRef, useState } from 'react';
import { Button, Notice, useAction } from '../../components/ui';
import { money } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import { buyerAPI } from './api';
import type { Order, OrderPayment } from './types';

const statuses: Record<string, string> = {
  creating: 'Готовим переход к оплате.',
  pending: 'Ждём подтверждение от ЮKassa.',
  waiting_for_capture: 'ЮKassa обрабатывает платёж.',
  canceled: 'Платёж отменён. Если резерв действует, можно попробовать снова.',
  succeeded: 'Тестовый платёж подтверждён.',
  late_succeeded: 'Платёж завершился после закрытия резерва. Товар за заказом не закреплён.',
  manual_review: 'Результат уточняется. Новая оплата временно недоступна.',
};

export function PaymentPanel({
  order,
  returned,
  reserveLive,
  reloadOrder,
}: {
  order: Order;
  returned: boolean;
  reserveLive: boolean;
  reloadOrder: () => Promise<void>;
}) {
  const payment = useLoad((signal) => buyerAPI.payment(order.id, signal), [order.id]);
  const action = useAction();
  const submitting = useRef(false);
  const [lastStatus, setLastStatus] = useState<OrderPayment | null>(null);
  const hidden =
    payment.errorStatus === 401 || payment.errorStatus === 403 || payment.errorStatus === 404;
  const state = hidden ? null : (payment.data ?? lastStatus);
  useEffect(() => {
    if (payment.data) setLastStatus(payment.data);
  }, [payment.data]);
  const refresh = payment.reload;
  const waiting =
    state?.status === 'pending' ||
    state?.status === 'creating' ||
    state?.status === 'waiting_for_capture' ||
    state?.refund_pending;
  const needsOrderRefresh = state?.status === 'succeeded' && order.status === 'unpaid';

  useEffect(() => {
    if (needsOrderRefresh) void reloadOrder();
  }, [needsOrderRefresh, reloadOrder]);

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [waiting, refresh]);

  if (!state?.enabled) {
    if (payment.loading) return null;
    return payment.error ? (
      <Notice error>
        Статус оплаты недоступен.{' '}
        <Button variant="ghost" onClick={refresh}>
          Повторить
        </Button>
      </Notice>
    ) : returned ? (
      <Notice>Тестовая оплата для этого заказа недоступна.</Notice>
    ) : null;
  }

  return (
    <section aria-label={returned ? 'Результат оплаты' : 'Оплата заказа'} aria-busy={action.busy}>
      <strong>{returned ? 'Результат тестовой оплаты' : 'Тестовый режим'}</strong>
      <p>Используйте тестовые платёжные данные ЮKassa.</p>
      <div role="status">
        {statuses[state.status] && <p>{statuses[state.status]}</p>}
        {state.refund_pending && <p>Возврат обрабатывается.</p>}
        {state.refund_failed && BigInt(state.refunded_kopecks) < BigInt(order.total_kopecks) && (
          <p>Возврат требует проверки.</p>
        )}
        {state.refunded_kopecks > 0 && <p>Возвращено {money(state.refunded_kopecks)}.</p>}
      </div>
      <Notice error>{action.error || payment.error}</Notice>
      {state.can_pay && reserveLive && (
        <Button
          className="full-width"
          disabled={action.busy}
          onClick={() => {
            if (submitting.current) return;
            submitting.current = true;
            void action
              .run(async () => {
                const result = await buyerAPI.pay(order.id);
                if (result.confirmation_url) window.location.assign(result.confirmation_url);
                else await refresh();
              })
              .finally(() => {
                submitting.current = false;
              });
          }}
        >
          {state.status === 'canceled'
            ? 'Повторить оплату'
            : state.status === 'pending'
              ? 'Продолжить оплату'
              : 'Оплатить заказ'}
        </Button>
      )}
      <Button
        variant="ghost"
        disabled={action.busy}
        onClick={() => {
          void refresh();
          void reloadOrder();
        }}
      >
        Проверить оплату
      </Button>
    </section>
  );
}
