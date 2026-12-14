import type { MouseEventHandler } from 'react';
import { Link } from 'react-router-dom';
import { BrandLogoArtwork } from './BrandLogoArtwork';
import { resolveLogoFrame } from '../lib/brand-visual-composition';
import type { BrandLogoIdentity, BrandLogoStyle } from '../lib/brand-visual-composition';
import type { Brand } from '../lib/types';

export function HeaderWordmark({
  brand,
  authenticated = false,
  logoStyle,
  identity,
  onClick,
}: {
  brand?: Brand;
  authenticated?: boolean;
  logoStyle?: BrandLogoStyle;
  identity?: BrandLogoIdentity;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  return brand ? (
    <BrandWordmark
      key={`${brand.id}:${brand.logo_url}`}
      brand={brand}
      authenticated={authenticated}
      logoStyle={logoStyle}
      identity={identity}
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
  identity,
}: {
  brand: Brand;
  authenticated: boolean;
  logoStyle?: BrandLogoStyle;
  identity?: BrandLogoIdentity;
}) {
  return (
    <Link
      to="/"
      className="brand-wordmark"
      aria-label={`${brand.name} — главная`}
      data-logo-align={resolveLogoFrame(identity, logoStyle)?.align}
    >
      <BrandLogoArtwork
        brand={brand}
        authenticated={authenticated}
        settings={logoStyle}
        identity={identity}
        surface="header"
      />
    </Link>
  );
}
