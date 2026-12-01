import { Link } from 'react-router-dom';
import { BrandLogoArtwork } from './BrandLogoArtwork';
import type { BrandLogoStyle } from '../lib/brand-visual-composition';
import type { Brand } from '../lib/types';

export function HeaderWordmark({
  brand,
  authenticated = false,
  logoStyle,
}: {
  brand?: Brand;
  authenticated?: boolean;
  logoStyle?: BrandLogoStyle;
}) {
  return brand ? (
    <BrandWordmark
      key={`${brand.id}:${brand.logo_url}`}
      brand={brand}
      authenticated={authenticated}
      logoStyle={logoStyle}
    />
  ) : (
    <Link to="/" className="wordmark" aria-label="SREZ — главная">
      SREZ<span>®</span>
    </Link>
  );
}

function BrandWordmark({
  brand,
  authenticated,
  logoStyle,
}: {
  brand: Brand;
  authenticated: boolean;
  logoStyle?: BrandLogoStyle;
}) {
  return (
    <Link
      to="/"
      className="brand-wordmark"
      aria-label={`${brand.name} — главная`}
      data-logo-align={logoStyle?.align}
    >
      <BrandLogoArtwork
        brand={brand}
        authenticated={authenticated}
        settings={logoStyle}
        surface="header"
      />
    </Link>
  );
}
