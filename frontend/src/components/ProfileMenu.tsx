import { useEffect } from 'react';
import { useHeaderMenu } from './useHeaderMenu';
import { Link, useLocation } from 'react-router-dom';
import { useLogout } from '../auth/useLogout';
import type { Profile } from '../lib/types';
import { Avatar, Button, Icon, useAction } from './ui';

export function ProfileMenu({ user, onOpen }: { user: Profile; onOpen: () => void }) {
  const {
    menu: open,
    setMenu: setOpen,
    header: root,
    menuButton: trigger,
    navigation,
  } = useHeaderMenu<HTMLDivElement>();
  const logout = useLogout();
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
          <Button variant="ghost" loading={action.busy} onClick={() => logout(action.run)}>
            <Icon name="logout" size={16} />
            Выйти из аккаунта
          </Button>
        </nav>
      )}
    </div>
  );
}
