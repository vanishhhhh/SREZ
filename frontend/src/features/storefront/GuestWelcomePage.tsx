import { Link } from 'react-router-dom';
import { guestScenes, useWelcomeScenes } from './useWelcomeScenes';
import { WelcomeNavigation } from './WelcomeNavigation';
import guestCover from './editorial/guest-cover.webp';
import guestCoverMobile from './editorial/guest-cover-mobile.webp';

const benefits = [
  {
    title: 'Бренды',
    description: 'Познакомьтесь с независимыми марками и их коллекциями.',
    to: '/brands',
  },
  {
    title: 'Каталог',
    description: 'Выбирайте одежду, обувь и аксессуары по размеру, цвету и цене.',
    to: '/catalog',
  },
  {
    title: 'Избранное',
    description: 'Сохраняйте вещи в аккаунте, чтобы вернуться к ним позже.',
    to: '/favorites',
  },
];

function GuestActions() {
  return (
    <div className="welcome-actions">
      <Link className="button button--solid" to="/catalog">
        Смотреть каталог
      </Link>
      <Link className="button button--outline" to="/register" state={{ from: '/' }}>
        Создать аккаунт
      </Link>
      <Link className="text-link" to="/login" state={{ from: '/' }}>
        Войти
      </Link>
    </div>
  );
}

export function GuestWelcomePage() {
  const { root, active, selectScene } = useWelcomeScenes(guestScenes);

  return (
    <div className="home welcome welcome-guest" ref={root}>
      <WelcomeNavigation active={active} selectScene={selectScene} scenes={guestScenes} />
      <section
        id="welcome-intro"
        className="welcome-scene guest-intro"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="guest-title"
      >
        <div className="container welcome-hero">
          <div className="welcome-hero__copy">
            <h1 id="guest-title">Маркетплейс независимых брендов одежды</h1>
            <GuestActions />
          </div>
          <picture className="welcome-hero__photo">
            <source media="(max-width: 620px)" srcSet={guestCoverMobile} width={768} height={720} />
            <img
              src={guestCover}
              alt="Модель в тёмном пальто в бетонной галерее"
              width={1440}
              height={960}
              fetchPriority="high"
            />
          </picture>
        </div>
      </section>
      <section
        id="welcome-discover"
        className="welcome-scene guest-discover"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="guest-discover-title"
      >
        <div className="container">
          <h2 id="guest-discover-title">Возможности SREZ</h2>
          <ul className="guest-benefits">
            {benefits.map(({ title, description, to }) => (
              <li key={to}>
                <h3>
                  <Link to={to}>{title}</Link>
                </h3>
                <p>{description}</p>
              </li>
            ))}
          </ul>
          <div className="guest-discover__join">
            <GuestActions />
          </div>
        </div>
      </section>
    </div>
  );
}
