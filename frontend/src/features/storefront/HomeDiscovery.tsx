import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { ProductCollection } from './shared';

const recentBrandDays = 90;
const arrivalLimit = 6;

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
        className="home-arrivals home-section"
        data-welcome-scene
        data-home-reveal
        tabIndex={-1}
        aria-labelledby="welcome-things-title"
      >
        <div className="container home-reveal-content" id="latest">
          <div className="home-section-heading">
            <h2 id="welcome-things-title">Новые поступления</h2>
            <Link className="text-link" to="/catalog">
              Весь каталог
            </Link>
          </div>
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
              <div className="home-section-heading">
                <h2 id="welcome-brands-title">Новые бренды</h2>
                <Link className="text-link" to="/brands">
                  Все бренды
                </Link>
              </div>
              <ul className="home-brand-list">
                {brands.data.map((brand) => (
                  <li key={brand.id}>
                    <Link to={'/brands/' + encodeURIComponent(brand.slug)}>
                      <strong>{brand.name}</strong>
                      {brand.description.trim() && <span>{brand.description}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
