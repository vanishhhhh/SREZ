import { Link } from 'react-router-dom';
import guestCover from './editorial/guest-cover.webp';
import guestCoverMobile from './editorial/guest-cover-mobile.webp';

const features = [
  ['Каталог', 'Вещи всех брендов в одном месте.'],
  ['Фильтры', 'Отбор по категории, размеру, цвету и цене.'],
  ['Карточки вещей', 'Фотографии, состав, доступные размеры и цена.'],
  ['Страницы брендов', 'Коллекции и информация о каждой марке.'],
];

export function GuestWelcomePage() {
  return (
    <>
      <section
        id="welcome-intro"
        className="container home-hero"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="guest-title"
      >
        <h1 id="guest-title" className="home-hero__title">
          <span>Одежда</span> <span>независимых</span> <span>брендов</span>
        </h1>
        <div className="home-editorial-columns">
          <div className="home-hero__copy">
            <p>SREZ собирает коллекции независимых марок в одном каталоге.</p>
            <Link className="button button--solid" to="/catalog">
              Открыть каталог
            </Link>
          </div>
          <picture className="home-hero__photo">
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
        className="home-section"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="home-features-title"
      >
        <div className="container home-editorial-columns">
          <h2 id="home-features-title">Без аккаунта</h2>
          <dl className="home-features">
            {features.map(([title, description]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </>
  );
}
