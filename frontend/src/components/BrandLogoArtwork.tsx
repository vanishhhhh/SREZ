import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { BrandLogoStyle } from '../lib/brand-visual-composition';
import { isIdentityColor } from '../lib/brand-visual-composition';
import { useImage } from '../features/media/useImage';
import type { Brand } from '../lib/types';

export function BrandLogoArtwork({
  brand,
  authenticated,
  settings,
  surface,
}: {
  brand: Brand;
  authenticated: boolean;
  settings?: BrandLogoStyle;
  surface: 'header' | 'hero';
}) {
  const image = useImage(brand.logo_url, authenticated, true, true);
  const [failed, setFailed] = useState(false);
  if (!image.src || image.failed || failed) return <span>{brand.name}</span>;

  const photo = (
    <img
      src={image.src}
      alt={brand.name}
      className={surface === 'hero' && !settings ? 'campaign-hero__logo' : undefined}
      onError={() => setFailed(true)}
    />
  );
  if (!settings) return photo;
  return (
    <span
      className={`brand-logo-artwork brand-logo-artwork--${surface}`}
      data-logo-shape={settings.shape || 'native'}
      data-logo-size={settings.size || 'medium'}
      data-logo-padding={settings.padding || 'none'}
      data-logo-border={settings.border && settings.border !== 'none' ? 'show' : undefined}
      style={
        {
          '--logo-background': isIdentityColor(settings.background)
            ? settings.background
            : undefined,
          '--logo-border': isIdentityColor(settings.border) ? settings.border : undefined,
        } as CSSProperties
      }
    >
      {photo}
    </span>
  );
}
