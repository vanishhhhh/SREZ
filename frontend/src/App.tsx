import { DropsPage, DropPage } from './features/storefront/PublicDrops';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  matchPath,
  Outlet,
  Route,
  RouterProvider,
  useLocation,
} from 'react-router-dom';
import { AuthProvider, RequireAuth } from './auth/Auth';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/ui';
import { NotFoundPage, UnavailablePage } from './pages/System';
import { HomePage, CatalogPage, ProductPage, BrandsPage, BrandPage } from './pages/Public';
import { AccountPage, AuthPage } from './pages/Auth';
import { VerificationPendingPage, VerifyEmailPage } from './pages/EmailVerification';
import { ForgotPasswordPage, ResetPasswordPage } from './pages/PasswordRecovery';
import { UnsavedChangesProvider } from './components/UnsavedChanges';
import { WishlistProvider } from './features/wishlists/Picker';
import {
  WishlistsPage,
  NewWishlistPage,
  WishlistPage,
  SharedWishlistPage,
} from './features/wishlists/Pages';
import { DashboardLayout } from './features/dashboard/Layout';
import { BuyerProvider } from './features/buyer/Buyer';
import { FavoritesPage, CartPage, OrdersPage, OrderPage } from './features/buyer/Pages';
import { GuestSection } from './features/guest/GuestSection';
import { AgreementPage } from './pages/Agreement';

function RouteEffects() {
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  useEffect(() => {
    const title =
      pathname === '/agreement'
        ? 'Пользовательское соглашение'
        : ['/forgot-password', '/reset-password'].includes(pathname)
          ? 'Восстановление доступа'
          : pathname.startsWith('/verify-email')
            ? 'Подтверждение почты'
            : pathname === '/unavailable'
              ? 'Соединение'
              : pathname === '/'
                ? 'Главная'
                : pathname.startsWith('/catalog')
                  ? 'Каталог'
                  : pathname.startsWith('/wishlists') || pathname.startsWith('/w/')
                    ? 'Вишлисты'
                    : pathname === '/favorites'
                      ? 'Избранное'
                      : pathname === '/cart'
                        ? 'Корзина'
                        : pathname.startsWith('/orders')
                          ? 'Заказы'
                          : pathname.startsWith('/brands')
                            ? 'Бренды'
                            : pathname.startsWith('/products')
                              ? 'Вещь'
                              : pathname === '/login'
                                ? 'Вход'
                                : pathname === '/register'
                                  ? 'Регистрация'
                                  : pathname === '/account'
                                    ? 'Профиль'
                                    : matchPath('/drops', pathname)
                                      ? 'Дропы'
                                      : matchPath('/drops/:slug', pathname)
                                        ? 'Дроп'
                                        : 'Студия';
    const adminTitle = pathname.startsWith('/admin/orders')
      ? 'Заказы'
      : pathname.startsWith('/admin/brands')
        ? 'Бренды'
        : 'Обзор';
    document.title =
      (pathname.startsWith('/admin') ? adminTitle + ' · Администрирование' : title) + ' — SREZ';

    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    window.scrollTo({ top: 0, behavior: 'instant' });
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [pathname]);
  return null;
}
const protect = (page: ReactNode) => <RequireAuth>{page}</RequireAuth>;
function AppProviders() {
  return (
    <AuthProvider>
      <ToastProvider>
        <BuyerProvider>
          <UnsavedChangesProvider>
            <WishlistProvider>
              <RouteEffects />
              <Outlet />
            </WishlistProvider>
          </UnsavedChangesProvider>
        </BuyerProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
const router = createBrowserRouter([
  ...(import.meta.env.DEV
    ? [
        {
          id: 'local-workspace-preview',
          path: '/__preview/workspace',
          lazy: async () => ({ Component: (await import('./features/dashboard/Preview')).Preview }),
        },
      ]
    : []),
  ...createRoutesFromElements(
    <Route element={<AppProviders />}>
      <Route path="login" element={<AuthPage key="login" />} />
      <Route path="register" element={<AuthPage key="register" register />} />
      <Route path="verify-email" element={<VerifyEmailPage />} />
      <Route path="verify-email/pending" element={<VerificationPendingPage />} />
      <Route path="forgot-password" element={<ForgotPasswordPage />} />
      <Route path="reset-password" element={<ResetPasswordPage />} />
      <Route element={<Layout />}>
        <Route
          path="admin"
          handle="workspace"
          element={
            <RequireAuth>
              <Outlet />
            </RequireAuth>
          }
        >
          <Route
            lazy={async () => ({
              Component: (await import('./features/admin/Layout')).AdminLayout,
            })}
          >
            <Route
              index
              lazy={async () => ({
                Component: (await import('./features/admin/Overview')).Overview,
              })}
            />
            <Route
              path="orders"
              lazy={async () => ({
                Component: (await import('./features/admin/Registers')).Orders,
              })}
            />
            <Route
              path="orders/:id"
              lazy={async () => ({
                Component: (await import('./features/admin/Order')).OrderDetail,
              })}
            />
            <Route
              path="brands"
              lazy={async () => ({
                Component: (await import('./features/admin/Registers')).Brands,
              })}
            />
            <Route
              path="brands/:id"
              lazy={async () => ({
                Component: (await import('./features/admin/Registers')).BrandDetail,
              })}
            />
          </Route>
        </Route>
        <Route path="agreement" element={<AgreementPage />} />
        <Route handle="storefront">
          <Route index element={<HomePage />} />
          <Route path="catalog" element={<CatalogPage />} />
          <Route path="drops" element={<DropsPage />} />
          <Route path="drops/:slug" element={<DropPage />} />
          <Route path="products/:productId" element={<ProductPage />} />
          <Route path="brands" element={<BrandsPage />} />
          <Route path="brands/:slug" element={<BrandPage />} />
          <Route path="w/:token" element={<SharedWishlistPage />} />
        </Route>
        <Route path="account" element={protect(<AccountPage />)} />
        <Route
          path="favorites"
          element={
            <RequireAuth guest={{ path: '/favorites', page: <GuestSection section="favorites" /> }}>
              <FavoritesPage />
            </RequireAuth>
          }
        />
        <Route
          path="cart"
          element={
            <RequireAuth guest={{ path: '/cart', page: <GuestSection section="cart" /> }}>
              <CartPage />
            </RequireAuth>
          }
        />
        <Route
          path="orders"
          element={
            <RequireAuth guest={{ path: '/orders', page: <GuestSection section="orders" /> }}>
              <OrdersPage />
            </RequireAuth>
          }
        />
        <Route path="orders/:orderId" element={protect(<OrderPage />)} />
        <Route path="orders/:orderId/payment" element={protect(<OrderPage paymentReturn />)} />
        <Route
          path="wishlists"
          element={
            <RequireAuth guest={{ path: '/wishlists', page: <GuestSection section="wishlists" /> }}>
              <WishlistsPage />
            </RequireAuth>
          }
        />
        <Route path="wishlists/new" element={protect(<NewWishlistPage />)} />
        <Route path="wishlists/:id" element={protect(<WishlistPage />)} />
        <Route
          path="studio"
          handle="workspace"
          element={
            <RequireAuth guest={{ path: '/studio', page: <GuestSection section="studio" /> }}>
              <DashboardLayout />
            </RequireAuth>
          }
        >
          <Route
            index
            lazy={async () => ({ Component: (await import('./pages/Studio')).StudioPage })}
          />
          <Route
            path="invitations"
            lazy={async () => {
              const { StudioPage } = await import('./pages/Studio');
              return { Component: () => <StudioPage invitationsOnly /> };
            }}
          />
          <Route
            path="brands/new"
            lazy={async () => ({ Component: (await import('./pages/Studio')).NewBrandPage })}
          />
          <Route
            path="brands/:brandId"
            lazy={async () => ({ Component: (await import('./pages/Studio')).BrandStudioPage })}
          />
          <Route
            path="brands/:brandId/orders/:brandOrderId"
            lazy={async () => ({ Component: (await import('./pages/Studio')).BrandStudioPage })}
          />
          <Route
            path="brands/:brandId/products/new"
            lazy={async () => ({
              Component: (await import('./pages/ProductEditor')).NewProductPage,
            })}
          />
          <Route
            path="brands/:brandId/products/:productId"
            lazy={async () => ({
              Component: (await import('./pages/ProductEditor')).ProductEditorPage,
            })}
          />
        </Route>
        <Route path="unavailable" element={<UnavailablePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Route>,
  ),
]);
export default function App() {
  return <RouterProvider router={router} />;
}
