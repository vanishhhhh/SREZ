import { useAuth } from '../../auth/Auth';
import {
  MyBrandsLink,
  WorkspaceHeader,
  brandHome,
  StorefrontLink,
  BrandNavigation,
  availableSections,
} from './Navigation';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { workspaceRoleLabel } from '../../lib/studio';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { Icon, Media } from '../../components/ui';

export function DashboardLayout() {
  const auth = useAuth();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [storefront, setStorefront] = useState<HTMLDivElement | null>(null);
  const location = useLocation(),
    navigate = useNavigate();
  const feed = useLoad((signal) => api.myBrands(signal), []);
  const reload = feed.reload;
  const active = location.pathname.match(/^\/studio\/brands\/(\d+)(?:\/|$)/)?.[1] || '';
  const brand = feed.data?.find((item) => String(item.brand.id) === active);
  const productEditor = location.pathname.includes('/products/');
  const workbench =
    new URLSearchParams(location.search).get('tab') === 'page' &&
    /^\/studio\/brands\/\d+$/.test(location.pathname) &&
    !!brand?.permissions?.includes('studio.edit') &&
    brand.brand.status !== 'suspended';
  useEffect(() => {
    const refresh = () => void reload();
    window.addEventListener('focus', refresh);
    window.addEventListener('srez:brands-changed', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('srez:brands-changed', refresh);
    };
  }, [reload]);
  useEffect(() => {
    void reload();
  }, [location.pathname, reload]);
  return (
    <>
      {!workbench && (
        <WorkspaceHeader
          avatar={auth.user?.avatar_url}
          displayName={auth.user?.display_name}
          username={auth.user?.username || 'Профиль'}
        />
      )}
      <div
        className={`dashboard-shell${workbench ? ' dashboard-shell--workspace' : ' dashboard-shell--admin'}`}
      >
        {!workbench && (
          <aside className="dashboard-sidebar" aria-label="Навигация студии">
            <div className="workspace-switch">
              <nav className="dashboard-nav">
                <MyBrandsLink />
              </nav>
              {feed.error ? (
                <p className="field__hint">
                  Список брендов временно недоступен.{' '}
                  <button type="button" className="text-link" onClick={() => void reload()}>
                    Повторить
                  </button>
                </p>
              ) : (
                <label className="field dashboard-brand-select">
                  <span aria-hidden="true" className="brand-avatar">
                    {brand?.brand.logo_url ? (
                      <Media authenticated src={brand.brand.logo_url} alt="" />
                    ) : (
                      brand?.brand.name.slice(0, 1).toUpperCase() || '—'
                    )}
                  </span>
                  <span aria-hidden="true" className="brand-identity">
                    <strong>{brand?.brand.name || 'Выбрать бренд'}</strong>
                    {brand && workspaceRoleLabel(brand)}
                  </span>
                  <span aria-hidden="true">⌄</span>
                  <select
                    aria-label="Активный бренд"
                    value={active}
                    disabled={feed.loading && !feed.data}
                    onChange={(event) => {
                      if (event.target.value) navigate(brandHome(event.target.value));
                    }}
                  >
                    <option value="">Выбрать бренд</option>
                    {feed.data?.map((item) => (
                      <option key={item.brand.id} value={item.brand.id}>
                        {item.brand.name} · {workspaceRoleLabel(item)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="workspace-sections" ref={setSlot}>
              {brand && productEditor && (
                <BrandNavigation
                  sections={availableSections({ ...brand, permissions: brand.permissions ?? [] })}
                  tab="products"
                  brandPath={'/studio/brands/' + active}
                />
              )}
            </div>
            <nav className="dashboard-nav">
              <NavLink to="/studio/brands/new">
                <Icon name="plus" size={18} />
                Создать бренд
              </NavLink>
              <NavLink to="/studio/invitations">
                <Icon name="user" size={18} />
                Приглашения
              </NavLink>
            </nav>
            <div className="dashboard-sidebar__foot">
              <div ref={setStorefront}>
                {brand && productEditor && <StorefrontLink brand={brand.brand} />}
              </div>
            </div>
          </aside>
        )}
        <div className="dashboard-main" id="workspace-content" tabIndex={-1}>
          <Outlet context={{ sections: slot, storefront }} />
        </div>
      </div>
    </>
  );
}
