import { Link } from 'react-router-dom';
import { Icon } from '../../components/ui';
import { guestScenes, useWelcomeScenes } from './useWelcomeScenes';
import { WelcomeNavigation } from './WelcomeNavigation';
import { GuestWelcomeCards } from './GuestWelcomeCards';
import guestCover from './editorial/guest-cover.webp';
import guestCoverMobile from './editorial/guest-cover-mobile.webp';
import brandsCover from './editorial/guest-brands.webp';
import catalogCover from './editorial/guest-catalog.webp';
import './guest-welcome.css';

const benefits = [
  {
    id: 'brands',
    action: 'Открывай',
    label: 'Бренды',
    description: 'Истории независимых марок и их коллекции.',
    to: '/brands',
    image: brandsCover,
  },
  {
    id: 'catalog',
    action: 'Выбирай',
    label: 'Каталог',
    description: 'Находи вещи по цвету, размеру и цене.',
    to: '/catalog',
    image: catalogCover,
  },
  {
    id: 'favorites',
    action: 'Сохраняй',
    label: 'Избранное',
    description: 'Отмечай вещи, к которым хочется вернуться.',
    to: '/favorites',
  },
];

function GuestActions({ registerFirst = false }: { registerFirst?: boolean }) {
  const catalog = (
    <Link
      className={'button ' + (registerFirst ? 'button--outline' : 'button--solid')}
      to="/catalog"
    >
      Смотреть каталог
    </Link>
  );
  const register = (
    <Link
      className={'button ' + (registerFirst ? 'button--solid' : 'button--outline')}
      to="/register"
      state={{ from: '/' }}
    >
      Создать аккаунт
    </Link>
  );

  return (
    <div className="welcome-actions">
      {registerFirst ? (
        <>
          {register}
          {catalog}
        </>
      ) : (
        <>
          {catalog}
          {register}
        </>
      )}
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
            <h1 id="guest-title" className="welcome-display-heading">
              <span>Маркетплейс</span> <span>независимых</span> <span>брендов одежды</span>
            </h1>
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
        <div className="container guest-discover__content">
          <h2 id="guest-discover-title">Возможности SREZ</h2>
          <ul className="guest-benefits">
            {benefits.map(({ id, action, label, description, to, image }) => (
              <li key={id} className={'guest-benefit guest-benefit--' + id}>
                <Link
                  to={to}
                  aria-labelledby={id + '-benefit-action ' + id + '-benefit-label'}
                  aria-describedby={id + '-benefit-description'}
                >
                  <span className="guest-benefit__label" id={id + '-benefit-label'}>
                    {label}
                  </span>
                  <div className="guest-benefit__art" aria-hidden="true">
                    {image ? (
                      <img src={image} alt="" loading="lazy" />
                    ) : (
                      <div className="guest-benefit__saved">
                        <Icon name="heart" size={42} />
                      </div>
                    )}
                  </div>
                  <div className="guest-benefit__copy">
                    <h3 id={id + '-benefit-action'}>{action}</h3>
                    <p id={id + '-benefit-description'}>{description}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <section className="guest-closing" aria-labelledby="guest-closing-title">
          <div className="container guest-closing__grid">
            <div>
              <h2 id="guest-closing-title" className="welcome-display-heading">
                <span>Место для</span> <span>твоего почерка</span>
              </h2>
              <GuestActions registerFirst />
            </div>
            <GuestWelcomeCards />
          </div>
        </section>
      </section>
    </div>
  );
}
