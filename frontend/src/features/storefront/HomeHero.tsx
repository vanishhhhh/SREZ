import { Link } from 'react-router-dom';
import landscape from './editorial/home-landscape.webp';

export function HomeHero({ name }: { name?: string }) {
  return (
    <section className="home-landscape" aria-labelledby="home-title">
      {name && (
        <div className="container home-greeting">
          <span title={name}>
            <bdi>{name}</bdi>, здравствуйте
          </span>
        </div>
      )}
      <img src={landscape} alt="" width={1536} height={1024} fetchPriority="high" />
      <div
        id="welcome-discover"
        className="home-landscape__caption"
        data-welcome-scene
        tabIndex={-1}
      >
        <div className="container">
          <div>
            <p>Твоя свобода.</p>
            <h1 id="home-title">
              Российский <br />
              стритвир
            </h1>
          </div>
          <div className="editorial-actions">
            <Link className="glass-action" to="/catalog">
              Открыть каталог
            </Link>
            <Link className="glass-action glass-action--secondary" to="/brands">
              Найти бренд
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
