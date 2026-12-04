import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Empty, LoadError, Loading } from '../../components/ui';
import { api } from '../../lib/api';
import { countThings, filtersFrom } from '../../lib/catalog-query';
import { useLoad } from '../../lib/hooks';
import { categories } from '../../lib/types';
import { ProductCollection } from './shared';

const categoryOptions = [['', 'Все'], ...categories] as const;

export function HomeDiscovery() {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const requested = filtersFrom(params).category;
  const category = categories.some(([value]) => value === requested) ? requested : '';
  const latest = useLoad(
    (signal) => {
      const query = new URLSearchParams({ sort: 'newest', limit: '6' });
      if (category) query.set('category', category);
      return api.products(query, signal);
    },
    [category],
  );
  const brands = useLoad(api.brands, []);

  return (
    <>
      <section
        id="welcome-things"
        className="home-section"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-things-title"
      >
        <div className="container home-discovery" id="latest">
          <div className="home-discovery__filters">
            <h2 id="welcome-things-title">Новые вещи</h2>
            <nav aria-label="Категории новых вещей" className="home-categories">
              {categoryOptions.map(([value, label]) => {
                const next = new URLSearchParams(params);
                if (value) next.set('category', value);
                else next.delete('category');
                return (
                  <Link
                    key={value}
                    to={{ search: next.toString(), hash }}
                    preventScrollReset
                    aria-current={category === value ? 'true' : undefined}
                  >
                    {label}
                  </Link>
                );
              })}
            </nav>
            <Link
              className="button button--outline"
              to={category ? '/catalog?category=' + category : '/catalog'}
            >
              Весь каталог
            </Link>
          </div>
          <div className="home-discovery__results" aria-live="polite">
            {!latest.loading && !!latest.data?.items.length && (
              <p className="home-meta home-discovery__count">
                {countThings(latest.data.items.length)}
              </p>
            )}
            <ProductCollection
              {...latest}
              empty={
                <Empty
                  title={category ? 'В этой категории пока нет вещей' : 'Пока нет новых вещей'}
                />
              }
            />
          </div>
        </div>
      </section>
      <section
        id="welcome-brands"
        className="home-section home-brands"
        data-welcome-scene
        tabIndex={-1}
        aria-labelledby="welcome-brands-title"
      >
        <div className="container">
          <div className="home-section-heading">
            <h2 id="welcome-brands-title">Бренды</h2>
            <Link className="button button--outline" to="/brands">
              Все бренды
            </Link>
          </div>
          {brands.loading ? (
            <Loading text="Загружаем бренды…" />
          ) : brands.error ? (
            <LoadError message={brands.error} retry={brands.reload} />
          ) : brands.data?.length ? (
            <ul className="home-brand-list">
              {brands.data.slice(0, 4).map((brand) => (
                <li key={brand.id}>
                  <Link to={'/brands/' + encodeURIComponent(brand.slug)}>
                    <span className="home-brand-list__name">{brand.name}</span>
                    {brand.description.trim() && (
                      <span className="home-brand-list__description">{brand.description}</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Пока нет опубликованных брендов" />
          )}
        </div>
      </section>
    </>
  );
}
