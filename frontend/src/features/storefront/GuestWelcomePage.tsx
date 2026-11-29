import { Link } from 'react-router-dom';
import { guestScenes, useWelcomeScenes } from './useWelcomeScenes';
import { WelcomeNavigation } from './WelcomeNavigation';

function JoinActions() {
  return (
    <div className="welcome-actions">
      <Link className="button button--solid" to="/register" state={{ from: '/' }}>
        Создать аккаунт
      </Link>
      <Link className="button button--outline" to="/login" state={{ from: '/' }}>
        Войти
      </Link>
    </div>
  );
}

export function GuestWelcomePage() {
  const { root, active, selectScene } = useWelcomeScenes(guestScenes);
  return (
    <div className="home welcome welcome-guest" ref={root}>
      <WelcomeNavigation
        active={active}
        selectScene={selectScene}
        scenes={guestScenes}
        caption="ТВОЙ ВЫБОР НАЧИНАЕТСЯ ЗДЕСЬ"
      />
      <section
        id="welcome-intro"
        className="welcome-scene guest-intro"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="guest-title"
      >
        <div className="container guest-intro__grid">
          <div className="guest-intro__copy">
            <p className="welcome-kicker">НЕЗАВИСИМЫЕ БРЕНДЫ / СВОБОДА ВЫБОРА</p>
            <h1 id="guest-title">
              НАЙДИ
              <br />
              <span>СВОЁ.</span>
            </h1>
            <p className="welcome-lead">
              Знакомься с брендами одежды.
              <br />
              Выбирай то, что близко тебе.
            </p>
            <JoinActions />
            <Link className="text-link guest-catalog-link" to="/catalog">
              Сначала посмотреть каталог
            </Link>
          </div>
          <div className="guest-labels" aria-hidden="true">
            <div className="guest-labels__back">
              <span>
                ВНЕ
                <br />
                ШАБЛОНА
              </span>
            </div>
            <div className="guest-labels__front">
              <span>SREZ</span>
              <div className="guest-labels__cut" />
              <span>МЕСТО ДЛЯ ТВОЕГО ПОЧЕРКА</span>
            </div>
            <span className="guest-labels__caption">ФОРМА МОЖЕТ БЫТЬ ЛЮБОЙ</span>
          </div>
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
          <p className="welcome-kicker">SREZ / БЛИЖЕ К СВОЕМУ</p>
          <h2 id="guest-discover-title">
            ОТ ПЕРВОГО ВЗГЛЯДА
            <br />
            ДО ЛЮБИМОЙ ВЕЩИ.
          </h2>
          <div className="guest-benefits">
            <article>
              <span aria-hidden="true">01</span>
              <h3>Открывай</h3>
              <p>Независимые бренды, их истории и коллекции.</p>
            </article>
            <article>
              <span aria-hidden="true">02</span>
              <h3>Выбирай</h3>
              <p>Изучай вещи, цвета и размеры в публичном каталоге.</p>
            </article>
            <article>
              <span aria-hidden="true">03</span>
              <h3>Сохраняй</h3>
              <p>Добавляй понравившиеся вещи в избранное своего аккаунта.</p>
            </article>
          </div>
          <div className="guest-discover__join">
            <p>
              Свой взгляд.
              <br />
              Свой выбор.
            </p>
            <JoinActions />
          </div>
          <Link className="text-link guest-catalog-link" to="/catalog">
            Исследовать каталог без входа
          </Link>
        </div>
      </section>
    </div>
  );
}
