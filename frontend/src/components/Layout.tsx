import { useState } from 'react';
import { Outlet, useLocation, useMatches } from 'react-router-dom';
import { PageBoundary } from './PageBoundary';
import type { BrandHeader } from '../features/storefront/BrandHeader';

import { SiteHeader, isUnmodifiedClick } from './SiteHeader';
import { SiteFooter } from './SiteFooter';

export function Layout() {
  const location = useLocation();
  const storefront = useMatches().some((match) => match.handle === 'storefront');
  const [brandHeader, setBrandHeader] = useState<BrandHeader | null>(null);
  const currentBrand = brandHeader?.pathname === location.pathname ? brandHeader.brand : undefined;
  return (
    <div className="site-layout" id="site-top" tabIndex={-1}>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          if (!isUnmodifiedClick(event)) return;
          const main = document.getElementById('main');
          if (!main) return;
          event.preventDefault();
          main.focus({ preventScroll: true });
          main.scrollIntoView({ block: 'start', behavior: 'instant' });
        }}
      >
        К содержимому
      </a>
      <SiteHeader brand={currentBrand} config={currentBrand?.page} />
      <main id="main" tabIndex={-1}>
        <PageBoundary routeKey={location.pathname + location.search}>
          <Outlet context={{ setBrandHeader }} />
        </PageBoundary>
      </main>
      <SiteFooter storefront={storefront} config={currentBrand?.page} />
    </div>
  );
}
