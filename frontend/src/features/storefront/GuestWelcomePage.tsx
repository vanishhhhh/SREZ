import { Link } from 'react-router-dom';
import landscape from './editorial/home-landscape.webp';

export function GuestWelcomePage() {
  return (
    <>
      <div id="welcome-intro" className="home-landscape" data-welcome-scene tabIndex={-1}>
        <img src={landscape} alt="" width={1536} height={1024} fetchPriority="high" />
      </div>
      <section
        id="welcome-discover"
        className="home-introduction"
        data-welcome-scene
        data-home-reveal
        tabIndex={-1}
        aria-labelledby="guest-title"
      >
        <div className="container home-introduction__inner home-reveal-content">
          <h1 id="guest-title">SREZ — маркетплейс российских стритвир-брендов.</h1>
          <Link className="button button--solid" to="/catalog">
            Открыть каталог
          </Link>
        </div>
      </section>
    </>
  );
}
