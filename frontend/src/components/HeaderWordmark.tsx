import type { MouseEventHandler } from 'react';
import { Link } from 'react-router-dom';
import { BrandLogoArtwork } from './BrandLogoArtwork';
import type { BrandLogoStyle } from '../lib/brand-visual-composition';
import type { Brand } from '../lib/types';

export function HeaderWordmark({
  brand,
  authenticated = false,
  logoStyle,
  onClick,
}: {
  brand?: Brand;
  authenticated?: boolean;
  logoStyle?: BrandLogoStyle;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  return brand ? (
    <BrandWordmark
      key={`${brand.id}:${brand.logo_url}`}
      brand={brand}
      authenticated={authenticated}
      logoStyle={logoStyle}
    />
  ) : (
    <Link to="/" className="wordmark" aria-label="SREZ — главная" onClick={onClick}>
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
