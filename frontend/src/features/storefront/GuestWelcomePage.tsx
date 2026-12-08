import landscape from './editorial/home-landscape.webp';

export function GuestWelcomePage() {
  return (
    <section
      id="welcome-intro"
      className="home-landscape"
      data-welcome-scene
      tabIndex={-1}
      aria-labelledby="guest-title"
    >
      <img src={landscape} alt="" width={1536} height={1024} fetchPriority="high" />
      <div
        id="welcome-discover"
        className="home-landscape__caption"
        data-welcome-scene
        tabIndex={-1}
      >
        <div className="container">
          <h1 id="guest-title">SREZ — маркетплейс российских стритвир-брендов.</h1>
        </div>
      </div>
    </section>
  );
}
