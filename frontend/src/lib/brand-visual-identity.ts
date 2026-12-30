import { buttonTokens } from './brand-global-style';
import { typographyChoices } from './brand-visual-composition';
import { isIdentityColor, validLogoStyle } from './brand-visual-composition';
import type { BrandLogoStyle } from './brand-visual-composition';
import type { BrandPageBlock, BrandPageCrop } from './brand-page';

export type IdentityMode = 'standard' | 'inherit' | 'custom';
export type IdentityColors = {
  mode: IdentityMode;
  background?: string;
  text?: string;
};
export type BrandPageHeader = IdentityColors & { border?: string; logo?: BrandLogoStyle };
export type BrandPageCatalog = IdentityColors & {
  card?: string;
  border?: 'show' | 'none';
  heading?: 'standard' | 'custom' | 'hidden';
  title?: string;
};
export const heroTokens = {
  horizontal: ['start', 'center', 'end'],
  vertical: ['top', 'center', 'bottom'],
  align: typographyChoices.align,
  font: typographyChoices.heading_font,
  size: typographyChoices.size,
  weight: typographyChoices.weight,
  tracking: typographyChoices.tracking,
  cta_align: typographyChoices.align,
  button: Object.keys(buttonTokens) as (keyof typeof buttonTokens)[],
} as const;
export type HeroTreatment = { [K in keyof typeof heroTokens]?: (typeof heroTokens)[K][number] } & {
  overlay_color?: string;
  overlay?: number;
};
export type HeroDirection = { desktop?: HeroTreatment; mobile?: HeroTreatment; cta?: string };

export type BrandPageCampaign = {
  direction?: HeroDirection;
  logo?: BrandLogoStyle;
  desktop_media_id?: number;
  mobile_media_id?: number;
  desktop_crop?: BrandPageCrop;
  mobile_crop?: BrandPageCrop;
  overlay?: number;
  heading: 'brand' | 'logo' | 'custom' | 'hidden';
  title?: string;
  horizontal?: 'start' | 'center' | 'end';
  vertical?: 'top' | 'center' | 'bottom';
};

export const campaignLayouts = ['full-width', 'split-left', 'split-right', 'typographic'] as const;
export { isIdentityColor } from './brand-visual-composition';
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const empty = (v: unknown) => v === undefined || v === '';
const oneOf = (v: unknown, options: readonly string[]) =>
  typeof v === 'string' && options.includes(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(v).every((key) => allowed.includes(key));

function colors(v: Record<string, unknown>) {
  if (v.mode === 'custom') return isIdentityColor(v.background) && isIdentityColor(v.text);
  return oneOf(v.mode, ['standard', 'inherit']) && empty(v.background) && empty(v.text);
}

function title(heading: unknown, value: unknown) {
  return heading === 'custom'
    ? typeof value === 'string' &&
        value.trim().length > 0 &&
        [...value].length <= 100 &&
        [...value].every(
          (character) => !/\p{Cc}/u.test(character) || ['\r', '\n', '\t'].includes(character),
        )
    : empty(value);
}

export function validIdentityHeader(v: unknown): v is BrandPageHeader {
  return (
    object(v) &&
    keys(v, ['mode', 'background', 'text', 'border', 'logo']) &&
    (v.logo === undefined || validLogoStyle(v.logo)) &&
    colors(v) &&
    (empty(v.border) || (v.mode === 'custom' && (v.border === 'none' || isIdentityColor(v.border))))
  );
}

export function validIdentityCatalog(v: unknown): v is BrandPageCatalog {
  return (
    object(v) &&
    keys(v, ['mode', 'background', 'text', 'card', 'border', 'heading', 'title']) &&
    colors(v) &&
    (empty(v.card) || v.card === 'transparent' || isIdentityColor(v.card)) &&
    (empty(v.border) || oneOf(v.border, ['show', 'none'])) &&
    (empty(v.heading) || oneOf(v.heading, ['standard', 'custom', 'hidden'])) &&
    title(v.heading, v.title)
  );
}

const validID = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const coordinate = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
const validCrop = (v: unknown) =>
  v === undefined || (object(v) && keys(v, ['x', 'y']) && coordinate(v.x) && coordinate(v.y));

function validDirection(v: unknown, layout: unknown) {
  if (
    !object(v) ||
    !keys(v, ['desktop', 'mobile', 'cta']) ||
    (!empty(v.cta) &&
      (typeof v.cta !== 'string' ||
        !v.cta.trim() ||
        [...v.cta].length > 48 ||
        /\p{Cc}/u.test(v.cta)))
  )
    return false;
  return (['desktop', 'mobile'] as const).every((device) => {
    const t = v[device];
    if (t === undefined) return true;
    if (!object(t) || !keys(t, [...Object.keys(heroTokens), 'overlay', 'overlay_color']))
      return false;
    return (
      Object.entries(heroTokens).every(([key, values]) => empty(t[key]) || oneOf(t[key], values)) &&
      (device === 'mobile' ||
        (empty(t.horizontal) && empty(t.vertical) && t.overlay === undefined)) &&
      (empty(t.overlay_color) || isIdentityColor(t.overlay_color)) &&
      (t.overlay === undefined ||
        (typeof t.overlay === 'number' &&
          Number.isInteger(t.overlay) &&
          t.overlay >= 0 &&
          t.overlay <= 80)) &&
      (layout !== 'typographic' || (empty(t.overlay_color) && t.overlay === undefined))
    );
  });
}

export function validCampaign(layout: unknown, v: unknown, v5 = false): v is BrandPageCampaign {
  if (
    !object(v) ||
    !keys(v, [
      'logo',
      'direction',
      'desktop_media_id',
      'mobile_media_id',
      'desktop_crop',
      'mobile_crop',
      'overlay',
      'heading',
      'title',
      'horizontal',
      'vertical',
    ]) ||
    (v.direction !== undefined && (!v5 || !validDirection(v.direction, layout))) ||
    !oneOf(v.heading, ['brand', 'logo', 'custom', 'hidden']) ||
    (v.logo !== undefined && (v.heading !== 'logo' || !validLogoStyle(v.logo))) ||
    !title(v.heading, v.title) ||
    (!empty(v.horizontal) && !oneOf(v.horizontal, ['start', 'center', 'end'])) ||
    (!empty(v.vertical) && !oneOf(v.vertical, ['top', 'center', 'bottom'])) ||
    (v.heading === 'hidden' &&
      !(object(v.direction) && v.direction.cta) &&
      (!empty(v.horizontal) || !empty(v.vertical)))
  )
    return false;
  if (layout === 'typographic') {
    return [v.desktop_media_id, v.mobile_media_id, v.desktop_crop, v.mobile_crop, v.overlay].every(
      (value) => value === undefined,
    );
  }
  return (
    oneOf(layout, campaignLayouts) &&
    validID(v.desktop_media_id) &&
    (v.mobile_media_id === undefined || validID(v.mobile_media_id)) &&
    validCrop(v.desktop_crop) &&
    validCrop(v.mobile_crop) &&
    (v.overlay === undefined ||
      (typeof v.overlay === 'number' &&
        Number.isInteger(v.overlay) &&
        v.overlay >= 0 &&
        v.overlay <= 80))
  );
}

export function campaignFromLegacy(block: BrandPageBlock): BrandPageBlock {
  return {
    id: block.id,
    ...(block.surface && { surface: block.surface }),
    type: 'hero',
    layout: block.layout === 'split' ? 'split-left' : 'full-width',
    content: { source: 'campaign', size: block.content.size },
    campaign: { heading: 'brand' },
  };
}
