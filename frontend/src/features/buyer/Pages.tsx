import { DeliveryFields, readDelivery } from './DeliveryFields';
import './checkout-delivery.css';
import { useEffect, useEffectEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Button,
  Confirm,
  Empty,
  Icon,
  LoadError,
  Loading,
  Media,
  Notice,
  PageTitle,
  ProductTile,
  useAction,
} from '../../components/ui';
import { useBuyer } from './Buyer';
import { buyerStore } from './store';
import { buyerAPI } from './api';
import { PaymentPanel } from './PaymentPanel';
import { OrderReviewLink } from './OrderReviewLink';
import type { CartLine, Order } from './types';
import { rub as money } from '../../lib/pricing';
import { Codes, Amounts } from './Codes';
import { useLoad } from '../../lib/hooks';
import { ApiError } from '../../lib/http';

export function FavoritesPage() {
  const state = useBuyer();
  const action = useAction();
  return (
    <div className="container page shopping-page editorial-products favorites-page">
      <PageTitle title="Избранное">Вещи, к которым хочется вернуться.</PageTitle>
      {state.favoritesError ? (
        <LoadError message={state.favoritesError} retry={buyerStore.refreshFavorites} />
      ) : state.favorites === null ? (
        <Loading text="Загружаем избранное…" />
      ) : state.favorites.length ? (
        <div className="product-grid">
          {state.favorites.map((f) =>
            f.product ? (
              <ProductTile key={f.product_id} product={f.product} />
            ) : (
              <article className="unavailable-favorite" key={f.product_id}>
                <Media alt="Недоступный товар" />
                <h2>Товар №{f.product_id}</h2>
                <p>Бренд снял вещь с публикации. Сохранённую запись можно удалить.</p>
                <Button
                  variant="outline"
                  disabled={state.busy}
                  onClick={() =>
                    void action.run(
                      () => buyerStore.removeFavorite(f.product_id),
                      'Удалено из избранного',
                    )
                  }
                >
                  Удалить из избранного
                </Button>
              </article>
            ),
          )}
        </div>
      ) : (
        <Empty
          title="Здесь будет ваш выбор"
          action={
            <Link className="button button--solid" to="/catalog">
              Найти своё
            </Link>
          }
        >
          Сохраняйте вещи кнопкой с сердцем в каталоге или на странице товара.
        </Empty>
      )}
    </div>
  );
}
function Quantity({
  line,
  draft,
  change,
}: {
  line: CartLine;
  draft?: string;
  change: (value?: string) => void;
}) {
  const state = useBuyer();
  const action = useAction();
  const value = draft ?? String(line.quantity);
  const valid = /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100;
  const disabled = state.busy || line.availability === 'unavailable';
  const save = useEffectEvent(() => {
    void action.run(async () => {
      try {
        await buyerStore.setQuantity(line.id, Number(draft));
      } finally {
        change();
      }
    });
  });
  useEffect(() => {
    if (disabled || !valid || draft === undefined || action.busy) return;
    const timer = window.setTimeout(() => save(), 350);
    return () => window.clearTimeout(timer);
  }, [draft, disabled, valid, action.busy]);
  return (
    <div className="quantity-form">
      <label>
        <span className="sr-only">Количество {line.product?.name || 'позиции ' + line.id}</span>
        <input
          aria-label={'Количество ' + line.id}
          inputMode="numeric"
          type="number"
          min="1"
          max="100"
          required
          value={value}
          disabled={disabled}
          aria-invalid={!valid}
          onChange={(e) => {
            action.clearError();
            const next = e.target.value;
            change(Number(next) === line.quantity ? undefined : next);
          }}
        />
      </label>
      <Notice error>{valid ? action.error : 'Введите целое число от 1 до 100.'}</Notice>
    </div>
  );
}
export function CartPage() {
  const state = useBuyer();
  const action = useAction();
  const navigate = useNavigate();
  const cart = state.cart;
  const [drafts, setDrafts] = useState<Record<number, string | undefined>>({});
  const pending = cart?.items.some(
    (line) => line.availability !== 'unavailable' && drafts[line.id] !== undefined,
  );
  const invalid = cart?.items.some((i) => i.availability !== 'available');
  return (
    <div className="container page shopping-page basket-page">
      <PageTitle eyebrow="СОБРАНО ВАМИ" title="Корзина">
        Добавление в корзину не резервирует остатки.
      </PageTitle>
      {state.checkoutUncertain && (
        <Notice error>
          Результат запроса неизвестен. Резерв мог быть создан.{' '}
          <Link className="text-link" to="/orders">
            Проверьте историю заказов
          </Link>{' '}
          или проверьте результат операции.
          <Button
            loading={state.busy}
            onClick={() => {
              if (
                !state.operation?.result_id &&
                !window.confirm(
                  'Проверить и закрыть предыдущую попытку? Если заказ уже создан, он откроется. Если заказ не создан, потребуется заново подтвердить оформление.',
                )
              )
                return;
              void action.run(async () => {
                const id = await buyerStore.resolveCheckout(state.operation?.key ?? '');
                if (id) navigate('/orders/' + id);
              });
            }}
          >
            {state.operation?.result_id ? 'Открыть созданный заказ' : 'Проверить и закрыть попытку'}
          </Button>
          {buyerStore.canRetry() && (
            <Button
              loading={state.busy}
              onClick={() =>
                void action.run(async () => {
                  const result = await buyerStore.retry();
                  navigate('/orders/' + result.id);
                })
              }
            >
              Повторить запрос
            </Button>
          )}
          <span role="alert">{action.error}</span>
        </Notice>
      )}
      {state.cartError && <LoadError message={state.cartError} retry={buyerStore.refreshCart} />}
      {cart === null ? (
        !state.cartError && <Loading text="Обновляем корзину…" />
      ) : !cart.items.length && !cart.promocodes?.length ? (
        <Empty
          title="Пока ни одной вещи"
          action={
            <Link className="button button--solid" to="/catalog">
              Перейти в каталог
            </Link>
          }
        >
          Выберите цвет и доступный размер на странице товара.
        </Empty>
      ) : (
        <div className="cart-layout">
          <section className="cart-lines" aria-label="Позиции корзины">
            <a className="basket-jump" href="#basket-summary">
              К итогам заказа
            </a>
            {cart.items.map((line) => (
              <article className="cart-line" key={line.id}>
                <Media
                  src={line.product?.preview_image_url}
                  alt={line.product?.name || 'Товар недоступен'}
                />
                <div className="cart-line__info">
                  {line.product ? (
                    <>
                      <Link to={'/products/' + line.product.product_id}>
                        <h2>{line.product.name}</h2>
                      </Link>
                      <p>
                        {line.product.color} / {line.product.size}
                      </p>
                      <p>{money(line.product.unit_price_kopecks)} за штуку</p>
                    </>
                  ) : (
                    <>
                      <h2>Товар недоступен</h2>
                      <p>Вариант удалён или вещь снята с публикации.</p>
                    </>
                  )}
                  {line.availability === 'insufficient_stock' && (
                    <Notice error>
                      Недостаточно свободных единиц. Уменьшите количество или удалите позицию.
                    </Notice>
                  )}
                  <Quantity
                    line={line}
                    draft={drafts[line.id]}
                    change={(value) => setDrafts((prev) => ({ ...prev, [line.id]: value }))}
                  />
                  <button
                    className="text-button"
                    disabled={state.busy}
                    onClick={() =>
                      void action.run(() => buyerStore.removeCart(line.id), 'Позиция удалена')
                    }
                  >
                    Удалить позицию
                  </button>
                </div>
                <strong>
                  {line.availability === 'available'
                    ? money(line.subtotal_kopecks)
                    : 'Не входит в итог'}
                </strong>
              </article>
            ))}
          </section>
          <aside className="cart-summary" id="basket-summary">
            <h2>Ваш выбор</h2>
            <Codes cart={cart} busy={!!pending || state.busy || state.checkoutUncertain} />
            <Amounts value={cart} />
            <p>Доставка · в сумму заказа не включена</p>
            <div className="cart-total" aria-live="polite">
              <span>Итого</span>
              <strong>{money(cart.total_kopecks)}</strong>
            </div>
            <p>Сумма рассчитана сервером. Перед оформлением мы обновим цены и доступность.</p>
            <Notice>После оформления товар резервируется на 15 минут.</Notice>
            {invalid && (
              <Notice error>
                Резерв недоступен, пока в корзине есть проблемные позиции. Итог включает только
                доступные вещи.
              </Notice>
            )}
            <Notice error>{action.error}</Notice>
            {state.checkoutUncertain ? (
              <Notice error>
                Результат запроса неизвестен. Проверьте историю, прежде чем создавать другой резерв.
              </Notice>
            ) : (
              <form
                className="checkout-delivery-form"
                autoComplete="off"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (pending || state.busy) return;
                  const delivery = readDelivery(event.currentTarget);
                  void action.run(async () => {
                    const order = await buyerStore.checkout(delivery);
                    navigate('/orders/' + order.id);
                  }, 'Неоплаченный резерв создан');
                }}
              >
                <DeliveryFields disabled={state.busy} />
                <Button
                  type="submit"
                  className="full-width"
                  loading={state.busy}
                  disabled={
                    pending || !!cart.block || !!invalid || !!state.cartError || state.cartLoading
                  }
                >
                  Зарезервировать на 15 минут
                </Button>
              </form>
            )}
            <Link className="text-link" to="/orders">
              Проверить историю заказов
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
export const orderStatus = (status: Order['status']) =>
  ({
    unpaid: 'Неоплаченный резерв',
    cancelled: 'Резерв отменён',
    expired: 'Срок резерва истёк',
    paid: 'Оплачен в тестовом режиме',
  })[status];
export const orderDate = (value: string) =>
  new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
export const isActiveReservation = (order: Order, now: number) =>
  order.status === 'unpaid' && now < Date.parse(order.cancel_before);

export function useOrderClock(active: boolean, reload: () => Promise<void>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let inFlight = false;
    const refresh = () => {
      if (document.visibilityState === 'visible' && !inFlight) {
        inFlight = true;
        void reload().finally(() => {
          inFlight = false;
        });
      }
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('srez-shopping-updated', refresh);
    document.addEventListener('visibilitychange', refresh);
    const tick = () => setNow(Date.now());
    if (active) tick();
    const clock = active ? setInterval(tick, 1000) : undefined;
    const poll = active ? setInterval(refresh, 5000) : undefined;
    return () => {
      clearInterval(clock);
      clearInterval(poll);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('srez-shopping-updated', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, reload]);
  return now;
}
function Reservation({ order, now }: { order: Order; now: number }) {
  if (order.status !== 'unpaid')
    return (
      <p>
        {order.status === 'cancelled' && order.cancelled_at
          ? 'Отменён ' + orderDate(order.cancelled_at)
          : order.expired_at
            ? 'Освобождён ' + orderDate(order.expired_at)
            : orderStatus(order.status)}
      </p>
    );
  const seconds = Math.max(0, Math.ceil((Date.parse(order.cancel_before) - now) / 1000));
  return (
    <div className="reservation">
      <strong>
        {seconds
          ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
          : 'Проверяем освобождение резерва…'}
      </strong>
      <p>
        Резерв до {orderDate(order.cancel_before)}.{' '}
        {seconds
          ? 'После срока сервер вернёт свободный остаток.'
          : 'Ожидаем подтверждение сервера; статус обновляется автоматически.'}
      </p>
    </div>
  );
}
function OrderPhoto({ src }: { src?: string }) {
  return (
    <div className="order-photo" aria-hidden="true">
      {src ? <Media src={src} alt="" /> : <span>SREZ</span>}
    </div>
  );
}
export function OrdersPage() {
  const buyer = useBuyer();
  const orders = useLoad((signal) => buyerAPI.orders(signal), []);
  const now = useOrderClock(!!orders.data?.some((o) => o.status === 'unpaid'), orders.reload);
  return (
    <div className="container page shopping-page orders-page">
      <PageTitle title="Мои заказы">Здесь можно посмотреть заказы и их статусы.</PageTitle>
      {buyer.checkoutUncertain && (
        <Notice>
          Результат последнего оформления был неизвестен. Проверьте новые заказы перед повторным
          резервированием. <Link to="/cart">Повторить исходный запрос</Link>
        </Notice>
      )}
      {orders.loading && !orders.data ? (
        <Loading />
      ) : orders.error ? (
        <LoadError message={orders.error} retry={orders.reload} />
      ) : orders.data?.length ? (
        <div className="order-list">
          {orders.data.map((order) => (
            <article className="order-card" key={order.id}>
              <div>
                <span className={'order-status order-status--' + order.status}>
                  {orderStatus(order.status)}
                </span>
                <h2>
                  <Link to={'/orders/' + order.id}>Заказ №{order.id}</Link>
                </h2>
                <p>
                  {orderDate(order.created_at)} · {order.items.length} поз.
                </p>
                <div className="order-preview">
                  {order.items.slice(0, 4).map((line) => (
                    <OrderPhoto key={line.product_variant_id} src={line.image_url} />
                  ))}
                  {order.items.length > 4 && <span>+{order.items.length - 4}</span>}
                </div>
                <p>{order.items.map((i) => i.product_name).join(' · ')}</p>
              </div>
              <div>
                <Amounts value={order} />
                <strong>{money(order.total_kopecks)}</strong>
                <Reservation order={order} now={now} />
                <Link className="text-link" to={'/orders/' + order.id}>
                  Подробнее
                </Link>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Empty
          title="История ещё впереди"
          action={
            <Link className="button button--solid" to="/catalog">
              Выбрать вещи
            </Link>
          }
        >
          После оформления корзины ваши заказы появятся здесь.
        </Empty>
      )}
    </div>
  );
}
export function OrderPage({ paymentReturn = false }: { paymentReturn?: boolean }) {
  const { orderId = '' } = useParams();
  const order = useLoad((signal) => buyerAPI.order(orderId, signal), [orderId]);
  const action = useAction();
  const [confirm, setConfirm] = useState(false);
  const now = useOrderClock(order.data?.status === 'unpaid', order.reload);
  useEffect(() => setConfirm(false), [orderId]);
  const value = order.data;
  if (order.loading && !value) return <Loading text="Загружаем заказ…" />;
  if (order.errorStatus === 404)
    return (
      <div
        className={paymentReturn ? 'container page' : 'container page shopping-page order-detail'}
      >
        <Empty
          title="Заказ не найден"
          action={
            <Link className="button button--outline" to="/orders">
              Мои заказы
            </Link>
          }
        >
          Заказ отсутствует или принадлежит другому аккаунту.
        </Empty>
      </div>
    );
  if (order.error || !value)
    return (
      <div
        className={paymentReturn ? 'container page' : 'container page shopping-page order-detail'}
      >
        <LoadError message={order.error || 'Заказ недоступен.'} retry={order.reload} />
      </div>
    );
  const canCancel = isActiveReservation(value, now);
  return (
    <div className={paymentReturn ? 'container page' : 'container page shopping-page order-detail'}>
      <Link className="text-link" to="/orders">
        <Icon name="back" />
        Все заказы
      </Link>
      <PageTitle eyebrow={orderStatus(value.status)} title={'Заказ №' + value.id}>
        {orderDate(value.created_at)}
      </PageTitle>
      <div className="cart-layout">
        <section>
          <div className="order-lines">
            {value.items.map((line, index) => (
              <article key={line.product_variant_id}>
                <div className="order-item-info">
                  {!paymentReturn && <OrderPhoto src={line.image_url} />}
                  <div>
                    <h2>{line.product_name}</h2>
                    <p>
                      {line.color} / {line.size} · {line.quantity} шт.
                    </p>
                    <p>{money(line.unit_price_kopecks)} за штуку</p>
                  </div>
                </div>
                <strong>{money(line.subtotal_kopecks)}</strong>
                {value.items.findIndex((item) => item.product_id === line.product_id) === index && (
                  <OrderReviewLink
                    status={value.status}
                    productId={line.product_id}
                    productName={line.product_name}
                  />
                )}
              </article>
            ))}
          </div>
          <p className="muted">
            В заказе сохранён снимок названий, вариантов и цен на момент оформления.
          </p>
        </section>
        <aside className="cart-summary">
          <span className={'order-status order-status--' + value.status}>
            {orderStatus(value.status)}
          </span>
          <Amounts value={value} />
          <div className="cart-total" aria-live="polite">
            <span>Итого</span>
            <strong>{money(value.total_kopecks)}</strong>
          </div>
          <PaymentPanel
            key={value.id}
            order={value}
            returned={paymentReturn}
            reserveLive={canCancel}
            reloadOrder={order.reload}
          />
          <Reservation order={value} now={now} />
          <Notice error>{action.error}</Notice>
          {canCancel && (
            <Button
              variant="outline"
              className="full-width"
              disabled={action.busy}
              onClick={() => setConfirm(true)}
            >
              Отменить резерв
            </Button>
          )}
          <Button variant="ghost" disabled={action.busy} onClick={order.reload}>
            Обновить статус
          </Button>
        </aside>
      </div>
      <Confirm
        open={confirm}
        title="Отменить неоплаченный резерв?"
        confirmLabel="Отменить резерв"
        busy={action.busy}
        onCancel={() => setConfirm(false)}
        onConfirm={() =>
          void action.run(async () => {
            try {
              await buyerStore.cancel(value.id);
            } catch (error) {
              if (error instanceof ApiError && error.status === 409) {
                setConfirm(false);
                await order.reload();
              }
              throw error;
            }
            setConfirm(false);
            await order.reload();
          }, 'Резерв отменён')
        }
      >
        Сервер освободит зарезервированные единицы товара. Отмену нельзя отменить — при
        необходимости создайте новый резерв из корзины.
      </Confirm>
    </div>
  );
}
