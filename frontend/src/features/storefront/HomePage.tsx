import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { session } from '../../lib/client';
import type { Profile } from '../../lib/types';
import { Button, Notice } from '../../components/ui';
import { useWelcomeScenes } from './useWelcomeScenes';
import { GuestWelcomePage } from './GuestWelcomePage';
import { HomeAccount } from './HomeAccount';
import { HomeDiscovery } from './HomeDiscovery';
import './home.css';

export function HomePage() {
  const auth = useAuth();
  if (auth.status === 'checking' || auth.status === 'unavailable')
    return (
      <section className="container home-session" aria-label="Проверка сессии SREZ">
        <h1>SREZ</h1>
        {auth.status === 'checking' ? (
          <div className="home-session__status" role="status">
            <span className="spinner" aria-hidden="true" /> Восстанавливаем сессию…
          </div>
        ) : (
          <>
            <Notice error>
              Не удалось проверить сессию. Можно повторить проверку или открыть публичный каталог.
            </Notice>
            <div className="home-actions">
              <Button onClick={() => void session.restore()}>Повторить проверку</Button>
              <Link className="button button--outline" to="/catalog">
                Открыть каталог
              </Link>
            </div>
          </>
        )}
      </section>
    );

  const user = auth.status === 'authenticated' ? auth.user : null;
  return <Welcome key={user?.id ?? 'guest'} user={user} />;
}

function Welcome({ user }: { user: Profile | null }) {
  const root = useWelcomeScenes(!!user);
  return (
    <div ref={root} className={user ? 'welcome' : 'welcome welcome--guest'}>
      {user ? <HomeAccount user={user} /> : <GuestWelcomePage />}
      <HomeDiscovery />
      {!user && (
        <section className="home-section home-account-invite" aria-labelledby="home-invite-title">
          <div className="container home-editorial-columns">
            <h2 id="home-invite-title">С аккаунтом</h2>
            <div>
              <p>Сохраняйте вещи в избранном, собирайте вишлисты и оформляйте заказы из корзины.</p>
              <div className="home-actions">
                <Link className="text-link" to="/login" state={{ from: '/' }}>
                  Войти
                </Link>
                <Link className="text-link" to="/register" state={{ from: '/' }}>
                  Создать аккаунт
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
