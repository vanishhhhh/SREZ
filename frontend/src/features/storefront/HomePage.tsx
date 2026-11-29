import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { categories } from '../../lib/types';
import { useAuth } from '../../auth/Auth';
import { session } from '../../lib/client';
import { Button, Empty, LoadError, Media, Notice } from '../../components/ui';
import { ProductCollection, BrandSkeletons } from './shared';
import { useWelcomeScenes } from './useWelcomeScenes';
import { WelcomeNavigation } from './WelcomeNavigation';
import { GuestWelcomePage } from './GuestWelcomePage';
import fashionCover from './editorial/fashion-cover.webp';
import fashionCoverMobile from './editorial/fashion-cover-mobile.webp';
import './home.css';

function PaperMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={'welcome-mark' + (compact ? ' welcome-mark--compact' : '')} aria-hidden="true">
      <span className="welcome-mark__sheet welcome-mark__sheet--back">S</span>
      <span className="welcome-mark__sheet welcome-mark__sheet--front">R</span>
      <span className="welcome-mark__label">ФОРМА НЕ ЗАДАНА</span>
    </div>
  );
}
export function HomePage() {
  const auth = useAuth();
  if (auth.status === 'checking' || auth.status === 'unavailable')
    return (
      <section className="container home-session" aria-label="Проверка сессии SREZ">
        <p className="welcome-kicker">SREZ / ТВОЙ ВЫБОР</p>
        <h1>Знакомство начинается здесь.</h1>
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
                Открыть каталог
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
  const { root, active, selectScene } = useWelcomeScenes();
  const brands = useLoad((signal) => api.brands(signal), []);
  const latest = useLoad(
    (signal) => api.products(new URLSearchParams({ sort: 'newest', limit: '4' }), signal),
    [],
  );
  return (
    <div className="home welcome" ref={root}>
      <WelcomeNavigation active={active} selectScene={selectScene} />
      <section
        id="welcome-intro"
        className="welcome-scene welcome-intro"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-title"
      >
        <div className="container welcome-intro__grid">
          <div className="welcome-intro__copy">
            <p className="welcome-kicker">SREZ / НЕЗАВИСИМЫЙ STREETWEAR</p>
            <h1 id="welcome-title">
              СВОЯ
              <br />
              <span>ФОРМА.</span>
            </h1>
            <div className="welcome-intro__bottom">
              <p className="welcome-lead">
                Одежда с характером.
                <br />
                Для тех, кто выбирает сам.
              </p>
              <nav className="welcome-actions" aria-label="Разделы витрины">
                <Link className="button button--solid" to="/catalog">
                  Открыть каталог
                </Link>
                <Link className="button button--outline" to="/brands">
                  Смотреть бренды
                </Link>
              </nav>
            </div>
          </div>
          <figure className="welcome-intro__figure">
            <picture>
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
            <figcaption>
              <span>ФОРМА / ГОРОД / ДВИЖЕНИЕ</span>
              <span>01—04</span>
            </figcaption>
          </figure>
          <p className="welcome-intro__note">ЛИСТАЙ. ЗНАКОМСТВО ТОЛЬКО НАЧИНАЕТСЯ.</p>
        </div>
      </section>
      <section
        id="welcome-character"
        className="welcome-scene welcome-character"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-character-title"
      >
        <div className="container welcome-character__grid">
          <div className="welcome-character__copy">
            <p className="welcome-kicker">02 / ХАРАКТЕР</p>
            <h2 id="welcome-character-title">
              НЕ ПО
              <br />
              <span>ШАБЛОНУ.</span>
            </h2>
            <p className="welcome-lead">
              У разных брендов — свой почерк.
              <br />У тебя — своё сочетание.
            </p>
            <p className="welcome-character__text">
              SREZ собирает независимый streetwear в одном месте. Знакомься с брендами, находи
              близкие тебе вещи и собирай свой образ.
            </p>
            <Link className="button button--outline" to="/catalog">
              Найти своё
            </Link>
          </div>
          <PaperMark />
        </div>
        <span className="welcome-character__type" aria-hidden="true">
          СВОБОДА ФОРМЫ
        </span>
      </section>
      <section
        id="welcome-brands"
        className="welcome-scene welcome-brands"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-brands-title"
      >
        <div className="container">
          <p className="welcome-kicker">03 / БРЕНДЫ</p>
          <div className="welcome-section-heading">
            <h2 id="welcome-brands-title">
              РАЗНЫЕ
              <br />
              ПОЧЕРКИ.
            </h2>
            <div>
              <p>
                Находи бренды,
                <br />
                чей взгляд близок твоему.
              </p>
              <Link className="button button--outline" to="/brands">
                Все бренды
              </Link>
            </div>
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
              <div className="welcome-empty">
                <PaperMark compact />
                <Empty title="Новый почерк скоро появится">
                  Опубликованные бренды появятся здесь.
                </Empty>
              </div>
            )}
          </div>
        </div>
      </section>
      <section
        id="welcome-things"
        className="welcome-scene welcome-things"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-things-title"
      >
        <div className="container">
          <p className="welcome-kicker">04 / ТВОЙ ВЫБОР</p>
          <div className="welcome-section-heading">
            <h2 id="welcome-things-title">
              НОСИТЬ.
              <br />
              ПО-СВОЕМУ.
            </h2>
            <p>
              От первого слоя
              <br />
              до последней детали.
            </p>
          </div>
          <div id="latest" className="welcome-latest">
            <div className="section-heading">
              <h3>Новые поступления</h3>
              <Link className="button button--outline" to="/catalog">
                Весь каталог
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
              empty={
                <div className="welcome-empty welcome-empty--things">
                  <div className="welcome-empty__weave" aria-hidden="true" />
                  <Empty title="Здесь начинается твой выбор">
                    Опубликованные вещи появятся здесь. Пока можно познакомиться с SREZ и брендами.
                  </Empty>
                </div>
              }
            />
          </div>
          <div className="welcome-outro">
            <p>Осталось выбрать своё.</p>
            <div className="welcome-actions" aria-label="Продолжить знакомство">
              <Link className="button button--solid" to="/catalog">
                Перейти к вещам
              </Link>
              <Link className="button button--outline" to="/brands">
                Знакомиться с брендами
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
