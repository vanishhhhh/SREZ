import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/Auth';
import { Avatar, Icon } from './ui';
import { useBuyer } from '../features/buyer/Buyer';
import { HeaderWordmark } from './HeaderWordmark';
import type { Brand } from '../lib/types';
import type { BrandPageConfig } from '../lib/brand-page';
import { brandHeaderStyle } from '../features/brand-page/IdentityStyles';

const headerLinks = [
  ['/catalog', 'Каталог'],
  ['/brands', 'Бренды'],
  ['/drops', 'Дропы'],
  ['/wishlists', 'Вишлисты'],
  ['/orders', 'Мои заказы'],
];
const studioLink = ['/studio', 'Студия бренда'];
const guestShoppingLinks = [
  ['/favorites', 'Избранное'],
  ['/cart', 'Корзина'],
];

export function isUnmodifiedClick(event: MouseEvent<HTMLAnchorElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

export function SiteHeader({
  brand,
  config,
  preview = false,
}: {
  brand?: Brand;
  config?: BrandPageConfig;
  preview?: boolean;
}) {
  const auth = useAuth();
  const buyer = useBuyer();
  const owned = auth.status === 'authenticated' && buyer.owner === auth.user?.id;
  const favorites = owned ? buyer.favorites?.length || 0 : 0;
  const cartCount = owned ? buyer.cart?.items.reduce((n, i) => n + i.quantity, 0) || 0 : 0;
  const location = useLocation();
  const home = !preview && location.pathname === '/';
  const guest = !preview && auth.status === 'anonymous';
  const links = [...headerLinks, ...(guest ? guestShoppingLinks : []), studioLink];
  const returnState = { from: location.pathname + location.search + location.hash };
  const showAppNavigation = !home || auth.status === 'anonymous' || auth.status === 'authenticated';
  const navigationID = preview ? 'preview-navigation' : 'main-navigation';
  const style = brandHeaderStyle(config);
  const [menu, setMenu] = useState(false);
  const header = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const signInLabel =
    auth.status === 'checking'
      ? 'Проверяем вход'
      : auth.status === 'unavailable'
        ? 'Проверить вход'
        : 'Войти';
  const closeMenu = useCallback(() => {
    setMenu(false);
    menuButton.current?.focus();
  }, []);
  useEffect(() => {
    const scope = header.current;
    if (!menu || !scope) return;
    const doc = scope.ownerDocument;
    let pointerStartedInside = false;

    const handlePointerDown = (event: PointerEvent) => {
      pointerStartedInside = event.composedPath().includes(scope);
      if (!pointerStartedInside) setMenu(false);
    };
    const handleFocusIn = (event: FocusEvent) => {
      // A tap can move focus outside before click. Keep its link available for activation.
      if (!pointerStartedInside && !event.composedPath().includes(scope)) setMenu(false);
    };
    function finishPointerActivation() {
      pointerStartedInside = false;
    }
    function handleKeyDown(event: KeyboardEvent) {
      pointerStartedInside = false;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeMenu();
    }

    doc.addEventListener('pointerdown', handlePointerDown, true);
    doc.addEventListener('focusin', handleFocusIn);
    doc.addEventListener('click', finishPointerActivation);
    doc.addEventListener('keydown', handleKeyDown);
    navigation.current?.querySelector('a')?.focus({ preventScroll: true });
    return () => {
      doc.removeEventListener('pointerdown', handlePointerDown, true);
      doc.removeEventListener('focusin', handleFocusIn);
      doc.removeEventListener('click', finishPointerActivation);
      doc.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, closeMenu]);
  useEffect(() => {
    setMenu(false);
  }, [location.pathname, showAppNavigation]);

  return (
    <header
      ref={header}
      className={[
        'header',
        style && 'header--brand-identity',
        !brand && !preview && 'header--site',
        guest && 'header--guest',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      aria-label={preview ? 'Шапка витрины' : undefined}
    >
      <HeaderWordmark
        brand={brand}
        authenticated={preview}
        logoStyle={config?.header?.logo}
        identity={config?.logo}
        onClick={
          home
            ? (event) => {
                if (isUnmodifiedClick(event)) window.scrollTo({ top: 0, behavior: 'instant' });
              }
            : undefined
        }
      />
      {showAppNavigation && (
        <>
          <nav
            ref={navigation}
            id={navigationID}
            className={menu ? 'main-nav main-nav--open' : 'main-nav'}
            aria-label="Основная навигация"
          >
            {links.map(([path, label]) =>
              preview ? (
                <Link
                  key={path}
                  to={path}
                  className={path === '/brands' ? 'active' : undefined}
                  aria-current={path === '/brands' ? 'page' : undefined}
                >
                  {label}
                </Link>
              ) : (
                <NavLink
                  key={path}
                  to={path}
                  onClick={(event) => {
                    if (menu && location.pathname === path && isUnmodifiedClick(event)) {
                      closeMenu();
                    }
                  }}
                >
                  {label}
                </NavLink>
              ),
            )}
          </nav>
          <div className="header__right">
            {guest ? (
              <>
                <Link className="header__guest-login" to="/login" state={returnState}>
                  Войти
                </Link>
                <Link
                  className="button button--outline header__guest-register"
                  to="/register"
                  state={returnState}
                >
                  Создать аккаунт
                </Link>
              </>
            ) : (
              <>
                {(preview || auth.status === 'authenticated') && (
                  <>
                    <Link
                      className="header-counter"
                      to="/favorites"
                      aria-label={favorites ? 'Избранное: ' + favorites : 'Избранное'}
                    >
                      <Icon name="heart" />
                      {favorites > 0 && <span>{favorites}</span>}
                    </Link>
                    <Link
                      className="header-counter"
                      to="/cart"
                      aria-label={cartCount ? 'Корзина: ' + cartCount : 'Корзина'}
                    >
                      <Icon name="bag" />
                      {cartCount > 0 && <span>{cartCount}</span>}
                    </Link>
                  </>
                )}
                {auth.status === 'authenticated' && auth.user ? (
                  <Link to="/account" className="account-link" aria-label="Мой профиль">
                    <Avatar name={auth.user.display_name} url={auth.user.avatar_url} />
                    <span>{auth.user.username}</span>
                  </Link>
                ) : (
                  <Link
                    to={auth.status === 'unavailable' ? '/unavailable' : '/login'}
                    className="account-link"
                    aria-label={signInLabel}
                  >
                    <Icon name="user" size={18} />
                    <span>{signInLabel}</span>
                  </Link>
                )}
              </>
            )}
            <button
              ref={menuButton}
              className="menu-toggle"
              aria-label={menu ? 'Закрыть меню' : 'Открыть меню'}
              aria-controls={navigationID}
              aria-expanded={menu}
              onClick={menu ? closeMenu : () => setMenu(true)}
            >
              <Icon name={menu ? 'close' : 'menu'} />
            </button>
          </div>
        </>
      )}
    </header>
  );
}
