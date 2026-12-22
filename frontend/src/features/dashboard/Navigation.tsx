import { useHeaderMenu } from '../../components/useHeaderMenu';
import { Avatar, Icon } from '../../components/ui';
import { Link, NavLink } from 'react-router-dom';
import type { MyBrand } from '../../lib/types';

const workspaceSections = [
  {
    id: 'overview',
    label: 'Обзор',
    permission: '',
    group: '',
    icon: 'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
  },
  {
    id: 'products',
    label: 'Товары',
    permission: 'products.manage',
    group: 'Управление',
    icon: 'M8 3l-6 4 3 5 2-1v10h10V11l2 1 3-5-6-4a4 4 0 0 1-8 0Z',
  },
  {
    id: 'drops',
    label: 'Дропы',
    permission: 'products.manage',
    group: 'Управление',
    icon: 'M3 5h18v16H3z M7 3v4 M17 3v4 M3 10h18 M9 15h6',
  },
  {
    id: 'inventory',
    label: 'Склад',
    permission: 'inventory.read',
    group: 'Управление',
    icon: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4l9 5',
  },
  {
    id: 'orders',
    label: 'Заказы',
    permission: 'orders.read',
    group: 'Управление',
    icon: 'M5 7h14l1 14H4z M9 9V6a3 3 0 0 1 6 0v3',
  },
  {
    id: 'delivery',
    label: 'Доставка',
    permission: 'delivery.manage',
    group: 'Управление',
    icon: 'M5 17H2V5h12v12H9m5-9h4l4 5v4h-1m-4 0h-3 M9 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M21 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  },
  {
    id: 'promocodes',
    label: 'Промокоды',
    permission: 'promocodes.manage',
    group: 'Продвижение',
    icon: 'M3 3h10l9 9-10 10-9-9z M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  },
  {
    id: 'qr',
    label: 'QR-коды',
    permission: 'studio.edit',
    group: 'Продвижение',
    icon: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h3v3h4v4 M14 20v1 M21 14v1',
  },
  {
    id: 'page',
    label: 'Studio',
    permission: 'studio.edit',
    group: 'Бренд',
    icon: 'M3 4h18v16H3z M3 9h18 M9 9v11',
  },
  {
    id: 'integrations',
    label: 'Интеграции',
    permission: '',
    group: 'Бренд',
    icon: 'M10 14l4-4 M8 11l-3 3a4 4 0 0 0 6 6l3-3 M10 7l3-3a4 4 0 0 1 6 6l-3 3',
  },
  {
    id: 'team',
    label: 'Команда',
    permission: 'team.manage',
    group: 'Бренд',
    icon: 'M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 20a6 6 0 0 1 12 0 M16 5a4 4 0 0 1 0 7 M17 15q5 0 5 5',
  },
  {
    id: 'settings',
    label: 'Настройки бренда',
    permission: 'brand.edit',
    group: 'Бренд',
    icon: 'M3 7h4m5 0h9M3 17h9m5 0h4 M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  },
] as const;

export function availableSections({
  role,
  permissions,
  brand,
}: Pick<MyBrand, 'role' | 'permissions'> & { brand: Pick<MyBrand['brand'], 'status'> }) {
  const blocked = brand.status === 'suspended';
  return workspaceSections.filter(
    ({ id, permission }) =>
      (!permission || permissions.includes(permission)) &&
      (!blocked || (id !== 'drops' && id !== 'page' && id !== 'qr' && id !== 'integrations')) &&
      (id !== 'integrations' || role === 'owner'),
  );
}
export function BrandNavigation({
  sections,
  tab,
  brandPath,
  platform = false,
}: {
  sections: ReadonlyArray<{ id: string; label: string; group: string; icon: string }>;
  tab: string;
  brandPath: string;
  platform?: boolean;
}) {
  return (
    <nav
      className="dashboard-nav dashboard-nav--brand"
      aria-label={platform ? 'Разделы администрирования' : 'Разделы кабинета'}
    >
      {sections.map(({ id, label, group, icon }, index) => (
        <div key={id}>
          {group && group !== sections[index - 1]?.group && <span>{group}</span>}
          <Link
            to={platform ? brandPath + (id ? '/' + id : '') : brandPath + '?tab=' + id}
            aria-current={id === tab ? 'page' : undefined}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d={icon} />
            </svg>
            {label}
          </Link>
        </div>
      ))}
    </nav>
  );
}

export type SidebarSlots = { sections: HTMLDivElement | null; storefront: HTMLDivElement | null };

export function StorefrontLink({ brand }: { brand: MyBrand['brand'] }) {
  return brand.status === 'active' ? (
    <Link to={'/brands/' + brand.slug}>Открыть витрину</Link>
  ) : null;
}

export function isWorkspace(matches: { handle: unknown }[], status: string) {
  return status === 'authenticated' && matches.some((match) => match.handle === 'workspace');
}
export const brandHome = (id: string | number) => '/studio/brands/' + id;
export function sectionFor(tab: string | null, order?: string) {
  return order ? (tab === 'delivery' ? 'delivery' : 'orders') : (tab ?? 'overview');
}
export function WorkspaceHeader({
  admin,
  username,
  displayName,
  avatar = '',
}: {
  username: string;
  displayName?: string;
  avatar?: string;
  admin?: { logout: () => void; busy: boolean };
}) {
  const { menu, setMenu, menuButton, header, navigation } = useHeaderMenu<HTMLDivElement>();
  return (
    <header className={admin ? 'workspace-header pa-header' : 'workspace-header'}>
      <Link
        className="workspace-wordmark"
        to={admin ? '/admin' : '/studio'}
        aria-label={admin ? 'СРЕЗ / Администрирование' : 'SREZ Brand Workspace'}
      >
        <strong>{admin ? 'СРЕЗ' : 'SREZ'}</strong>
        <span>{admin ? 'Администрирование' : 'Brand Workspace'}</span>
      </Link>
      {admin && (
        <div className="pa-mode">
          Тестовый режим<span> · деньги не переводятся</span>
        </div>
      )}
      <Link className="workspace-return" to="/catalog" aria-label="Назад к маркетплейсу">
        <Icon name="back" size={16} />
        <span>Назад к маркетплейсу</span>
      </Link>
      <div className="workspace-user" ref={header}>
        <button
          type="button"
          ref={menuButton}
          onClick={() => setMenu(!menu)}
          aria-label="Меню аккаунта"
          aria-expanded={menu}
          aria-controls="workspace-account"
        >
          <Avatar name={displayName || username} url={avatar} />
          <span className="workspace-username">{username}</span>
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="m3 6 5 5 5-5" />
          </svg>
        </button>
        <nav id="workspace-account" ref={navigation} hidden={!menu} aria-label="Аккаунт">
          <Link to="/account">Мой профиль</Link>
          {admin ? (
            <>
              <Link to="/">Главная СРЕЗ</Link>
              <button type="button" disabled={admin.busy} onClick={admin.logout}>
                Выйти из аккаунта
              </button>
            </>
          ) : (
            <>
              <Link to="/orders">Мои заказы</Link>
              <Link to="/favorites">Избранное</Link>
              <Link to="/cart">Корзина</Link>
              <Link to="/">Главная SREZ</Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export function MyBrandsLink() {
  return (
    <NavLink end to="/studio">
      <Icon name="menu" size={18} />
      Мои бренды
    </NavLink>
  );
}
