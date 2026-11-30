import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { categories } from '../../lib/types';
import { useAuth } from '../../auth/Auth';
import { session } from '../../lib/client';
import { Button, Empty, LoadError, Media, Notice } from '../../components/ui';
import { ProductCollection, BrandSkeletons } from './shared';
import { useWelcomeScenes, welcomeScenes } from './useWelcomeScenes';
import { GuestWelcomePage } from './GuestWelcomePage';
import fashionCover from './editorial/fashion-cover.webp';
import fashionCoverMobile from './editorial/fashion-cover-mobile.webp';
import './home.css';

export function HomePage() {
  const auth = useAuth();
  if (auth.status === 'checking' || auth.status === 'unavailable')
    return (
      <section className="container home-session welcome-dark" aria-label="Проверка сессии SREZ">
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
            <div className="welcome-actions">
              <Button onClick={() => void session.restore()}>Повторить проверку</Button>
              <Link className="button button--outline" to="/catalog">
                Смотреть каталог
              </Link>
            </div>
          </>
        )}
      </section>
    );
  return auth.status === 'authenticated' ? (
    <DiscoveryWelcomePage key={auth.user!.id} />
  ) : (
    <GuestWelcomePage />
  );
}

function DiscoveryWelcomePage() {
  const { root, selectScene } = useWelcomeScenes(welcomeScenes);
  const brands = useLoad((signal) => api.brands(signal), []);
  const latest = useLoad(
    (signal) => api.products(new URLSearchParams({ sort: 'newest', limit: '4' }), signal),
    [],
  );

  return (
    <div className="home welcome" ref={root}>
      <section
        id="welcome-intro"
        className="welcome-scene welcome-dark welcome-intro"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-title"
      >
        <div className="container welcome-hero">
          <div className="welcome-hero__copy">
            <h1 id="welcome-title" className="welcome-display-heading">
              <span>Своя</span> <span>форма.</span>
            </h1>
            <nav className="welcome-actions" aria-label="Разделы витрины">
              <Link className="button button--solid" to="/catalog">
                Смотреть каталог
              </Link>
              <Link className="button button--outline" to="/brands">
                Смотреть бренды
              </Link>
              <a
                className="text-link welcome-hero__jump"
                href="#welcome-things"
                onClick={(event) => selectScene(event, 'welcome-things')}
              >
                К новинкам
              </a>
            </nav>
          </div>
          <picture className="welcome-hero__photo">
            <source
              media="(max-width: 620px)"
              srcSet={fashionCoverMobile}
              width={768}
              height={764}
            />
            <img
              src={fashionCover}
              alt="Модель в графитовом пальто на бетонной террасе"
              width={1536}
              height={1024}
              fetchPriority="high"
            />
          </picture>
        </div>
      </section>
      <section
        id="welcome-brands"
        className="welcome-scene welcome-brands"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-brands-title"
      >
        <div className="container">
          <div className="welcome-section-heading">
            <h2 id="welcome-brands-title">Независимые бренды</h2>
            <Link className="button button--outline" to="/brands">
              Все бренды
            </Link>
          </div>
          <div className="welcome-brand-collection" aria-label="Бренды SREZ">
            {brands.loading ? (
              <BrandSkeletons />
            ) : brands.error ? (
              <LoadError message={brands.error} retry={brands.reload} />
            ) : brands.data?.length ? (
              <div
                className={'brand-tiles' + (brands.data.length === 1 ? ' brand-tiles--single' : '')}
              >
                {brands.data.slice(0, 4).map((brand) => {
                  const cover = brand.banner_url || brand.logo_url;
                  return (
                    <Link key={brand.id} className="brand-tile" to={'/brands/' + brand.slug}>
                      {cover ? (
                        <Media
                          src={cover}
                          alt=""
                          className={
                            brand.banner_url
                              ? 'brand-tile__cover'
                              : 'brand-tile__cover brand-tile__cover--logo'
                          }
                        />
                      ) : (
                        <div className="welcome-brand-monogram" aria-hidden="true">
                          {brand.name.slice(0, 1)}
                        </div>
                      )}
                      <span className="brand-tile__name">{brand.name}</span>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <Empty title="Пока нет опубликованных брендов" />
            )}
          </div>
        </div>
      </section>
      <section
        id="welcome-things"
        className="welcome-scene welcome-dark welcome-things"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-things-title"
      >
        <div className="container welcome-latest" id="latest">
          <div className="welcome-section-heading">
            <h2 id="welcome-things-title">Новые поступления</h2>
            <Link className="button button--outline" to="/catalog">
              Смотреть каталог
            </Link>
          </div>
          <nav className="category-links" aria-label="Категории каталога">
            {categories.map(([key, label]) => (
              <Link className="category-pill" key={key} to={'/catalog?category=' + key}>
                {label}
              </Link>
            ))}
          </nav>
          <ProductCollection
            {...latest}
            empty={<Empty title="Пока нет опубликованных товаров" />}
          />
        </div>
      </section>
    </div>
  );
}
