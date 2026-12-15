import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { categories } from '../../lib/types';
import { Media } from '../../components/ui';
import { ProductCollection } from './shared';

const recentBrandDays = 90;
const arrivalLimit = 4;

export function HomeDiscovery() {
  const latest = useLoad(
    (signal) =>
      api.products(new URLSearchParams({ sort: 'newest', limit: String(arrivalLimit) }), signal),
    [],
  );
  const brands = useLoad(async (signal) => {
    const listing = await api.brands(signal);
    const now = Date.now();
    const cutoff = now - recentBrandDays * 24 * 60 * 60 * 1000;
    return listing
      .map((brand) => ({
        brand,
        created: typeof brand.created_at === 'string' ? Date.parse(brand.created_at) : NaN,
      }))
      .filter(
        ({ brand, created }) =>
          brand.status === 'active' && brand.slug && created >= cutoff && created <= now,
      )
      .sort((a, b) => b.created - a.created || b.brand.id - a.brand.id)
      .slice(0, 5)
      .map(({ brand }) => brand);
  }, []);

  return (
    <>
      <section
        id="welcome-things"
        className="home-arrivals home-section editorial-products"
        data-welcome-scene
        data-home-reveal
        tabIndex={-1}
        aria-labelledby="welcome-things-title"
      >
        <div className="container home-reveal-content" id="latest">
          <div className="section-heading">
            <h2 id="welcome-things-title">Новые поступления</h2>
            <Link className="text-link" to="/catalog">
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
          <div aria-live="polite">
            <ProductCollection
              {...latest}
              data={
                latest.data && { ...latest.data, items: latest.data.items.slice(0, arrivalLimit) }
              }
              empty={<p className="home-empty">Пока нет новых поступлений.</p>}
            />
          </div>
        </div>
      </section>
      <div id="welcome-brands" data-welcome-scene data-home-reveal tabIndex={-1}>
        {!!brands.data?.length && (
          <section
            className="home-brands home-section home-reveal-content"
            aria-labelledby="welcome-brands-title"
          >
            <div className="container">
              <div className="section-heading">
                <h2 id="welcome-brands-title">Новые бренды</h2>
                <Link className="text-link" to="/brands">
                  Все бренды
                </Link>
              </div>
              <div className="brand-tiles">
                {brands.data.map((brand) => {
                  const cover = brand.banner_url || brand.logo_url;
                  return (
                    <Link
                      key={brand.id}
                      className="brand-tile"
                      to={'/brands/' + encodeURIComponent(brand.slug)}
                    >
                      <span className="brand-tile__initial" aria-hidden="true">
                        {Array.from(brand.name)[0]}
                      </span>
                      {cover && (
                        <Media
                          src={cover}
                          alt=""
                          className={
                            brand.banner_url
                              ? 'brand-tile__cover'
                              : 'brand-tile__cover brand-tile__cover--logo'
                          }
                        />
                      )}
                      <span className="brand-tile__name">{brand.name}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
