import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LoadError, Loading, Media } from '../../components/ui';
import { api } from '../../lib/api';
import { countThings } from '../../lib/catalog-query';
import { money } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import type { MyBrand, Profile } from '../../lib/types';
import { buyerAPI } from '../buyer/api';
import { useBuyer } from '../buyer/Buyer';
import { orderStatus } from '../buyer/Pages';
import { buyerStore } from '../buyer/store';
import { wishlistAPI } from '../wishlists/api';

function AccountPanel({
  id,
  title,
  description,
  to,
  action,
  children,
}: {
  id: string;
  title: string;
  description: string;
  to: string;
  action: string;
  children: ReactNode;
}) {
  return (
    <section className="home-panel" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <p>{description}</p>
      <div className="home-panel__preview">{children}</div>
      <Link className="button button--outline" to={to}>
        {action}
      </Link>
    </section>
  );
}

export function HomeAccount({ user }: { user: Profile }) {
  const buyer = useBuyer();
  const owned = buyer.owner === user.id;
  const cart = owned && !buyer.cartError ? buyer.cart : null;
  const favorites = owned && !buyer.favoritesError ? buyer.favorites : null;
  const orders = useLoad(buyerAPI.orders, [user.id]);
  const wishlists = useLoad(wishlistAPI.list, [user.id]);
  const brands = useLoad(api.myBrands, [user.id]);
  const latest = orders.data?.[0];
  const quantity = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const savedProducts = favorites?.flatMap(({ product }) => (product ? [product] : []));

  return (
    <section
      id="welcome-intro"
      className="container home-account"
      data-welcome-scene
      tabIndex={-1}
      aria-labelledby="home-account-title"
    >
      <h1 id="home-account-title">{user.display_name || user.username}, здравствуйте</h1>
      {(quantity > 0 || latest) && (
        <p className="home-account__summary">
          {quantity > 0 && <>В корзине {countThings(quantity)}. </>}
          {latest && (
            <>
              Заказ №{latest.id} · {orderStatus(latest.status)}.
            </>
          )}
        </p>
      )}
      <div className="home-account__group">
        <h2 className="home-meta">Покупка</h2>
        <div className="home-account__grid">
          <AccountPanel
            id="home-cart"
            title="Корзина"
            description="Проверьте размеры и количество перед оформлением."
            to="/cart"
            action="Перейти в корзину"
          >
            {owned && buyer.cartError ? (
              <LoadError message={buyer.cartError} retry={buyerStore.refreshCart} />
            ) : !cart ? (
              <Loading text="Загружаем корзину…" />
            ) : cart.items.length ? (
              <>
                <ul className="home-preview-list">
                  {cart.items.slice(0, 2).map(({ id, product, quantity }) => (
                    <li key={id} className="home-preview-list__product">
                      <Media src={product?.preview_image_url || ''} alt="" />
                      <div>
                        <strong>{product?.name || 'Вещь недоступна'}</strong>
                        <span className="home-preview-detail">
                          {product?.size && <>Размер {product.size} · </>}
                          {quantity} шт.
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="home-cart-total">
                  <span>{countThings(quantity)}</span>
                  <strong>Итого {money(cart.total_kopecks)}</strong>
                </p>
              </>
            ) : (
              <p>Корзина пуста.</p>
            )}
          </AccountPanel>
          <AccountPanel
            id="home-orders"
            title="Заказы"
            description="История заказов и их статусы."
            to="/orders"
            action="Все заказы"
          >
            {orders.error ? (
              <LoadError message={orders.error} retry={orders.reload} />
            ) : orders.loading ? (
              <Loading text="Загружаем заказы…" />
            ) : orders.data?.length ? (
              <ul className="home-preview-list">
                {orders.data.slice(0, 2).map((order) => (
                  <li key={order.id}>
                    <Link className="home-preview-list__row" to={'/orders/' + order.id}>
                      <strong>Заказ №{order.id}</strong>
                      <span className="home-preview-detail">{orderStatus(order.status)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>У вас пока нет заказов.</p>
            )}
          </AccountPanel>
        </div>
      </div>
      <div className="home-account__group">
        <h2 className="home-meta">Сохранённое</h2>
        <div className="home-account__grid home-account__grid--saved">
          <AccountPanel
            id="home-favorites"
            title="Избранное"
            description="Вещи, сохранённые сердечком."
            to="/favorites"
            action="Открыть избранное"
          >
            {owned && buyer.favoritesError ? (
              <LoadError message={buyer.favoritesError} retry={buyerStore.refreshFavorites} />
            ) : !favorites ? (
              <Loading text="Загружаем избранное…" />
            ) : savedProducts?.length ? (
              <ul className="home-favorites">
                {savedProducts.slice(0, 3).map((product) => (
                  <li key={product.id}>
                    <Link to={'/products/' + product.id} aria-label={product.name}>
                      <Media src={product.preview_image_url} alt="" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {favorites.length
                  ? 'Сохранённые вещи сейчас недоступны.'
                  : 'У вас пока нет избранных вещей.'}
              </p>
            )}
          </AccountPanel>
          <AccountPanel
            id="home-wishlists"
            title="Вишлисты"
            description="Отдельные списки вещей для разных планов."
            to="/wishlists"
            action="Открыть вишлисты"
          >
            {wishlists.error ? (
              <LoadError message={wishlists.error} retry={wishlists.reload} />
            ) : wishlists.loading ? (
              <Loading text="Загружаем вишлисты…" />
            ) : wishlists.data?.length ? (
              <ul className="home-preview-list">
                {wishlists.data.slice(0, 3).map((list) => (
                  <li key={list.id}>
                    <Link className="home-preview-list__row" to={'/wishlists/' + list.id}>
                      <strong>{list.title}</strong>
                      <span className="home-preview-detail">{countThings(list.item_count)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>У вас пока нет вишлистов.</p>
            )}
          </AccountPanel>
        </div>
      </div>
      {!brands.loading && !brands.error && !!brands.data?.length && (
        <HomeStudio brands={brands.data} />
      )}
    </section>
  );
}

function HomeStudio({ brands }: { brands: MyBrand[] }) {
  const brand = brands.length === 1 ? brands[0].brand : null;
  return (
    <section className="home-studio" aria-labelledby="home-studio-title">
      <div>
        {brand && <p>{brand.name}</p>}
        <h2 id="home-studio-title">Студия бренда</h2>
      </div>
      <p className="home-studio__description">
        {brand?.description.trim() || 'Управляйте витриной и товарами в Студии.'}
      </p>
      <Link className="button button--solid" to={brand ? '/studio/brands/' + brand.id : '/studio'}>
        Открыть студию
      </Link>
    </section>
  );
}
