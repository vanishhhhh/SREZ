import { useEffect } from 'react';
import { useHeaderMenu } from './useHeaderMenu';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { session } from '../lib/client';
import { useLoad } from '../lib/hooks';
import type { Profile } from '../lib/types';
import { Avatar, Button, Icon, useAction } from './ui';

function StudioEntry() {
  const access = useLoad(api.myBrands, []);
  return access.data?.length ? <Link to="/studio">Студия бренда</Link> : null;
}

export function ProfileMenu({ user, onOpen }: { user: Profile; onOpen: () => void }) {
  const {
    menu: open,
    setMenu: setOpen,
    header: root,
    menuButton: trigger,
    navigation,
  } = useHeaderMenu<HTMLDivElement>();
  const navigate = useNavigate();
  const action = useAction();
  const location = useLocation();
  useEffect(() => setOpen(false), [location.key, setOpen]);
  const name = user.display_name || user.username;
  return (
    <div ref={root} className="profile-menu">
      <button
        type="button"
        ref={trigger}
        className="account-link"
        aria-label="Меню профиля"
        aria-expanded={open}
        aria-controls={open ? 'profile-links' : undefined}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <Avatar name={name} url={user.avatar_url} />
        <span>{user.username}</span>
      </button>
      {open && (
        <nav
          ref={navigation}
          id="profile-links"
          aria-label="Личный кабинет"
          className="profile-panel"
        >
          <div className="profile-panel__identity">
            <Avatar name={name} url={user.avatar_url} />
            <strong>{name}</strong>
          </div>
          <Link to="/account">Мой профиль</Link>
          <Link to="/account#edit">Редактировать профиль</Link>
          <Link to="/orders">Мои заказы</Link>
          <Link to="/wishlists">Вишлисты</Link>
          <Link to="/favorites">Избранное</Link>
          <StudioEntry />
          <Button
            variant="ghost"
            loading={action.busy}
            onClick={() =>
              void action.run(async () => {
                await session.logout();
                navigate('/');
              })
            }
          >
            <Icon name="logout" size={16} />
            Выйти из аккаунта
          </Button>
        </nav>
      )}
    </div>
  );
}
