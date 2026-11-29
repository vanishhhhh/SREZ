import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatches } from 'react-router-dom';
import { useAuth } from '../auth/Auth';
import { Avatar, Icon } from './ui';
import { PageBoundary } from './PageBoundary';
import { useBuyer } from '../features/buyer/Buyer';
import { HeaderWordmark } from './HeaderWordmark';
import type { BrandHeader } from '../features/storefront/BrandHeader';

const headerLinks = [
  ['/catalog', 'Каталог'],
  ['/brands', 'Бренды'],
  ['/wishlists', 'Вишлисты'],
  ['/orders', 'Мои заказы'],
  ['/studio', 'Студия бренда'],
];

export function Layout() {
  const auth = useAuth();
  const buyer = useBuyer();
  const owned = auth.status === 'authenticated' && buyer.owner === auth.user?.id;
  const favorites = owned ? buyer.favorites?.length || 0 : 0;
  const cartCount = owned ? buyer.cart?.items.reduce((n, i) => n + i.quantity, 0) || 0 : 0;
  const location = useLocation();
  const storefront = useMatches().some((match) => match.handle === 'storefront');
  const [menu, setMenu] = useState(false);
  const [brandHeader, setBrandHeader] = useState<BrandHeader | null>(null);
  const [year] = useState(() => new Date().getFullYear());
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
    navigation.current?.querySelector('a')?.focus();
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeMenu();
    }
    scope.addEventListener('keydown', closeOnEscape);
    return () => scope.removeEventListener('keydown', closeOnEscape);
  }, [menu, closeMenu]);
  useEffect(() => {
    setMenu(false);
  }, [location.pathname]);

  return (
    <div className="site-layout" id="site-top" tabIndex={-1}>
      <a className="skip-link" href="#main">
        К содержимому
      </a>
      <header
        ref={header}
        className="header"
        onBlur={(event) => {
          if (menu && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            setMenu(false);
          }
        }}
      >
        <HeaderWordmark
          brand={brandHeader?.pathname === location.pathname ? brandHeader.brand : undefined}
        />
        <nav
          ref={navigation}
          id="main-navigation"
          className={menu ? 'main-nav main-nav--open' : 'main-nav'}
          aria-label="Основная навигация"
        >
          {headerLinks.map(([path, label]) => (
            <NavLink
              key={path}
              to={path}
              onClick={(event) => {
                if (
                  menu &&
                  location.pathname === path &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.altKey &&
                  !event.shiftKey
                ) {
                  closeMenu();
                }
              }}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="header__right">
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
          <button
            ref={menuButton}
            className="menu-toggle"
            aria-label={menu ? 'Закрыть меню' : 'Открыть меню'}
            aria-controls="main-navigation"
            aria-expanded={menu}
            onClick={menu ? closeMenu : () => setMenu(true)}
          >
            <Icon name={menu ? 'close' : 'menu'} />
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <PageBoundary routeKey={location.pathname + location.search}>
          <Outlet context={{ setBrandHeader }} />
        </PageBoundary>
      </main>
      <footer className={storefront ? 'footer footer--storefront' : 'footer'}>
        <div className="container footer__content">
          <small>© {year} SREZ</small>
          {storefront && <a href="#site-top">Наверх</a>}
        </div>
      </footer>
    </div>
  );
}
