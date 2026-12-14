import { Link } from 'react-router-dom';
import { LoadError, Loading } from '../../components/ui';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import type { Profile } from '../../lib/types';
import { buyerAPI } from '../buyer/api';
import { isActiveReservation, orderStatus, useOrderClock } from '../buyer/Pages';

export function HomeAccount({ user }: { user: Profile }) {
  const orders = useLoad(buyerAPI.orders, [user.id]);
  const now = useOrderClock(
    !!orders.data?.some((order) => order.status === 'unpaid'),
    orders.reload,
  );
  const active = orders.data?.filter((order) => isActiveReservation(order, now));

  return (
    <section
      id="welcome-intro"
      className="home-account"
      data-welcome-scene
      tabIndex={-1}
      aria-labelledby="home-account-title"
    >
      <div className="home-greeting">
        <div className="container">
          <h1 id="home-account-title">{user.display_name || user.username}, здравствуйте</h1>
        </div>
      </div>
      <div className="container">
        {orders.error ? (
          <LoadError message={orders.error} retry={orders.reload} />
        ) : orders.loading && !orders.data ? (
          <Loading text="Загружаем заказы…" />
        ) : (
          !!active?.length && (
            <section className="home-orders" aria-labelledby="home-orders-title">
              <h2 id="home-orders-title">Активные заказы</h2>
              <ul>
                {active.map((order) => (
                  <li key={order.id}>
                    <Link to={'/orders/' + order.id}>
                      <strong>Заказ №{order.id}</strong>
                      <span>{orderStatus(order.status)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )
        )}
      </div>
    </section>
  );
}

export function HomeStudio({ userID }: { userID: number }) {
  const access = useLoad(api.myBrands, [userID]);
  const brands = access.loading || access.error ? null : access.data;
  const brand = brands?.length === 1 ? brands[0].brand : null;

  return (
    <section className="home-studio" aria-labelledby="home-studio-title" data-home-reveal>
      <div className="container home-reveal-content">
        <div className="home-studio__content">
          <h2 id="home-studio-title">Студия бренда</h2>
          <p>В Студии бренда можно оформить витрину и управлять товарами.</p>
          {access.loading ? (
            <p role="status">Проверяем доступ к Студии…</p>
          ) : access.error ? (
            <p>Не удалось проверить доступ. Его можно уточнить в Студии.</p>
          ) : brands?.length === 0 ? (
            <p>
              Создайте бренд или попросите владельца существующего бренда отправить приглашение по
              имени пользователя.
            </p>
          ) : null}
          <Link
            className="button button--solid"
            to={brand ? '/studio/brands/' + brand.id : '/studio'}
          >
            Открыть студию
          </Link>
        </div>
      </div>
    </section>
  );
}
