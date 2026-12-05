import type { CSSProperties } from 'react';
import { brandContrast, brandPalette } from '../../lib/brand-page';
import type { BrandPageBlock, BrandPageConfig } from '../../lib/brand-page';
import { isIdentityColor } from '../../lib/brand-visual-composition';
import type { BrandSectionStyle, BrandTypography } from '../../lib/brand-visual-composition';
import type { BrandPageCatalog, IdentityColors } from '../../lib/brand-visual-identity';
import './visual-identity.css';
import './visual-composition.css';
import './global-style.css';

const rgb = (channels: number[]) => `rgb(${channels.join(' ')})`;

function identityPalette(colors: IdentityColors, config: BrandPageConfig) {
  if (colors.mode === 'inherit') return brandPalette(config.appearance);
  if (
    colors.mode === 'custom' &&
    isIdentityColor(colors.background) &&
    isIdentityColor(colors.text)
  )
    return brandPalette({
      background_color: colors.background,
      text_color: colors.text,
      accent_color: colors.text,
    });
}

export function brandHeaderStyle(config?: BrandPageConfig): CSSProperties | undefined {
  if (!config || config.schema_version < 4 || !config.header) return;
  const palette = identityPalette(config.header, config);
  if (!palette) return;
  const { border } = config.header;
  return {
    '--identity-header-bg': rgb(palette.background),
    '--identity-header-text': rgb(palette.text),
    '--identity-header-border':
      border === 'none' ? 'transparent' : isIdentityColor(border) ? border : 'var(--line)',
  } as CSSProperties;
}

export function brandCatalogStyle(
  catalog: BrandPageCatalog,
  config: BrandPageConfig,
): CSSProperties {
  const palette = identityPalette(catalog, config);
  const card = isIdentityColor(catalog.card) ? catalog.card : undefined;
  const cardPalette = card
    ? brandPalette({
        background_color: card,
        text_color: palette
          ? '#' + palette.text.map((channel) => channel.toString(16).padStart(2, '0')).join('')
          : '',
        accent_color: '',
      })
    : undefined;
  return {
    '--identity-catalog-bg': palette && rgb(palette.background),
    '--identity-catalog-text': palette && rgb(palette.text),
    '--identity-card-bg': catalog.card === 'transparent' ? 'transparent' : card,
    '--identity-card-text': cardPalette && rgb(cardPalette.text),
  } as CSSProperties;
}

export function brandChromeStyle(config?: BrandPageConfig): CSSProperties | undefined {
  if (!config || config.schema_version < 4) return;
  const palette = brandPalette(config.appearance);
  return {
    '--brand-chrome-background': rgb(palette.background),
    '--brand-chrome-text': rgb(palette.text),
    '--brand-chrome-accent': rgb(palette.accent),
  } as CSSProperties;
}

export function brandSectionStyle(
  settings: BrandSectionStyle,
  config: BrandPageConfig,
): CSSProperties {
  const palette = identityPalette(settings, config) || brandPalette(config.appearance);
  return {
    '--section-background': rgb(palette.background),
    '--section-text': rgb(palette.text),
  } as CSSProperties;
}

export function typographyAttributes(t?: BrandTypography) {
  return {
    'data-typography': t?.preset,
    'data-heading-font': t?.heading_font,
    'data-body-font': t?.body_font,
    'data-heading-size': t?.size,
    'data-heading-weight': t?.weight,
    'data-heading-tracking': t?.tracking,
    'data-type-align': t?.align,
  };
}

export function storefrontButtonColors(
  block: BrandPageBlock,
  config: BrandPageConfig,
  base: ReturnType<typeof brandPalette>,
): CSSProperties {
  const local = block.catalog || block.section_style;
  const palette = (local && identityPalette(local, config)) || base;
  const ink = palette.text;
  const white: [number, number, number] = [255, 255, 255];
  const soft = palette.background.map((channel, i) =>
    Math.round(channel * 0.92 + ink[i] * 0.08),
  ) as typeof ink;
  const black: [number, number, number] = [0, 0, 0];
  const foreground = (background: typeof ink) =>
    brandContrast(background, white) >= 4.5 ? white : black;
  return {
    '--storefront-button-ink': rgb(ink),
    '--storefront-button-on-ink': rgb(foreground(ink)),
    '--storefront-button-soft': rgb(soft),
    '--storefront-button-on-soft': rgb(brandContrast(soft, ink) >= 4.5 ? ink : foreground(soft)),
  } as CSSProperties;
}
