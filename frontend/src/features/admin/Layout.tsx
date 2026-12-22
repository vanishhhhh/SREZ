import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { useLogout } from '../../auth/useLogout';
import { Loading, useAction } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { WorkspaceHeader, BrandNavigation } from '../dashboard/Navigation';
import { read, type Identity, type Page, type Option } from './api';
import { Failure } from './Shared';
import './admin.css';

const sections = [
  {
    id: '',
    label: 'Обзор',
    permission: 'platform.analytics.read',
    group: '',
    icon: 'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
  },
  {
    id: 'orders',
    label: 'Заказы',
    permission: 'platform.orders.read',
    group: 'Управление',
    icon: 'M5 7h14l1 14H4z M9 9V6a3 3 0 0 1 6 0v3',
  },
  {
    id: 'brands',
    label: 'Бренды',
    permission: 'platform.brands.read',
    group: 'Управление',
    icon: 'M4 10v11h16V10 M2 10l2-7h16l2 7 M2 10q3 5 7 0 3 5 6 0 4 5 7 0 M9 21v-6h6v6',
  },
];
export function AdminLayout() {
  const { user } = useAuth(),
    logout = useLogout(),
    action = useAction();
  const location = useLocation();
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = shell.current;
    const header = target?.previousElementSibling;
    if (!target || !header) return;
    const observer = new ResizeObserver(() =>
      target.style.setProperty(
        '--site-header-height',
        header.getBoundingClientRect().height + 'px',
      ),
    );
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const active = location.pathname.split('/')[2] || '';
  const me = useLoad((signal) => read<Identity>('me', signal), [user?.id, location.key]);
  const { reload } = me;
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void reload();
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    const timer = setInterval(refresh, 30000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      clearInterval(timer);
    };
  }, [reload]);
  const maySearch = me.data?.permissions.includes('platform.brands.read') ?? false;
  const [access, setAccess] = useState<number | null>(null);
  useEffect(() => {
    if (me.error || (me.data && !maySearch)) setAccess(null);
    else if (maySearch) setAccess(me.data?.user_id ?? null);
  }, [me.data, me.error, maySearch]);
  const options = useLoad(
    async (signal) =>
      access && access === user?.id ? read<Page<Option>>('brand-options?limit=20', signal) : null,
    [user?.id, access],
  );
  const allowed = sections.filter((s) => me.data?.permissions.includes(s.permission));
  const available = allowed.some((s) => s.id === active);
  return (
    <>
      <WorkspaceHeader
        username={user?.username || 'Профиль'}
        displayName={user?.display_name}
        avatar={user?.avatar_url}
        admin={{ logout: () => logout(action.run), busy: action.busy }}
      />
      <div ref={shell} className="dashboard-shell dashboard-shell--admin pa-shell">
        <aside className="dashboard-sidebar" aria-label="Навигация платформы">
          {allowed.length > 0 && (
            <BrandNavigation sections={allowed} tab={active} brandPath="/admin" platform />
          )}
        </aside>
        <div className="dashboard-main" id="workspace-content" tabIndex={-1}>
          <div className="container">
            {me.error ? (
              <Failure status={me.errorStatus} retry={reload} />
            ) : !me.data ? (
              <Loading text="Проверяем доступ…" />
            ) : available ? (
              <Outlet
                context={{
                  ...me.data,
                  options: maySearch ? options.data : null,
                  optionsFailed: !!options.error,
                }}
              />
            ) : !active && allowed.length ? (
              <Navigate to={'/admin/' + allowed[0].id} replace />
            ) : (
              <Failure status={403} retry={reload} />
            )}
          </div>
        </div>
      </div>
    </>
  );
}
