import { useState } from 'react';
import { ApiError } from '../../lib/http';
import { rub } from '../../lib/pricing';
import { Button } from '../../components/ui';
import { buyerStore } from './store';
import type { Cart, Order } from './types';
const reasons: Record<string, string> = {
  inactive: 'Выключен',
  not_started: 'Ещё не действует',
  expired: 'Срок истёк',
  limit_reached: 'Лимит исчерпан',
  first_purchase_unavailable: 'Только для первой покупки',
  no_eligible_items: 'Нет подходящих товаров',
  minimum_not_met: 'Не достигнут минимум покупки',
  discount_rounds_to_zero: 'Скидка меньше копейки',
  first_purchase_pending: 'Есть незавершённый первый заказ',
  payment_amount_out_of_range: 'Сумма вне диапазона оплаты. Измените корзину или снимите код.',
  promocode_unavailable: 'Снимите неподходящий код или измените корзину.',
};
export function Amounts({ value }: { value: Cart | Order }) {
  return (
    <span className="promo-totals" aria-live="polite">
      <span>До скидок · {rub(value.gross_kopecks ?? value.total_kopecks)}</span>
      {Object.entries(value.brands ?? {}).map(
        ([id, b]) =>
          b.discount_kopecks !== '0' && (
            <span key={id}>
              {b.name || 'Бренд'} {b.code} · −{rub(b.discount_kopecks)}
            </span>
          ),
      )}
      <span>Скидка · {rub(value.discount_kopecks ?? '0')}</span>
    </span>
  );
}
export function Codes({ cart, busy }: { cart: Cart; busy: boolean }) {
  const [code, set] = useState(''),
    [error, show] = useState(''),
    [replace, ask] = useState(false);
  async function run(id?: number, remove?: number) {
    show('');
    try {
      if (remove) await buyerStore.removeCode(remove);
      else await buyerStore.apply(code.trim(), id);
      set('');
      ask(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'promocode replacement requires confirmation') {
        ask(true);
        return;
      }
      show(
        e instanceof ApiError && e.status === 503
          ? 'Промокоды в этом режиме недоступны.'
          : e instanceof ApiError && e.status === 429
            ? 'Слишком много попыток. Повторите через минуту.'
            : e instanceof ApiError && e.status === 409
              ? 'Код недоступен. Проверьте условия или выбранный бренд.'
              : 'Не удалось обновить промокод. Проверьте корзину.',
      );
    }
  }
  return (
    <div className="cart-codes">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <input
          aria-label="Промокод"
          placeholder="Промокод"
          required
          maxLength={32}
          value={code}
          onChange={(e) => {
            set(e.target.value);
            ask(false);
          }}
          disabled={busy}
        />
        <Button variant="outline" disabled={busy} type="submit">
          Применить
        </Button>
      </form>
      {replace && <p>Какой код заменить на {code}?</p>}
      {cart.promocodes?.map((p) => (
        <div key={p.id}>
          <strong>{p.code}</strong> · {p.brand_name || cart.brands?.[p.brand_id]?.name || 'Бренд'}{' '}
          {reasons[p.reason] ?? p.reason}
          <button
            className="text-link"
            disabled={busy}
            onClick={() => void run(undefined, p.brand_id)}
          >
            Убрать
          </button>
          {replace && (
            <Button disabled={busy} onClick={() => void run(p.id)}>
              Заменить {p.code}
            </Button>
          )}
        </div>
      ))}
      <div role="alert">{error || reasons[cart.block ?? '']}</div>
    </div>
  );
}
