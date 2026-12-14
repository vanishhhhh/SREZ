import { useState } from 'react';
import { Link } from 'react-router-dom';

import { brandChromeStyle } from '../features/brand-page/IdentityStyles';
import type { BrandPageConfig } from '../lib/brand-page';

export function SiteFooter({
  storefront,
  config,
}: {
  storefront: boolean;
  config?: BrandPageConfig;
}) {
  const style = brandChromeStyle(config);
  const [year] = useState(() => new Date().getFullYear());
  return (
    <footer
      className={`footer${storefront ? ' footer--storefront' : ''}${style ? ' footer--brand-chrome' : ''}`}
      style={style}
    >
      <div className="container footer__content">
        <small>© {year} SREZ</small>
        <Link to="/agreement">Пользовательское соглашение</Link>
        {storefront && <a href="#site-top">Наверх</a>}
      </div>
    </footer>
  );
}
