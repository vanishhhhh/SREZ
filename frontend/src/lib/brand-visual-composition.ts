export const isIdentityColor = (v: unknown): v is string =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

export const logoChoices = {
  shape: ['native', 'square', 'circle', 'wide', 'tall'],
  size: ['small', 'medium', 'large'],
  padding: ['none', 'small', 'medium'],
  align: ['start', 'center', 'end'],
} as const;

export const typographyChoices = {
  preset: ['srez', 'classic', 'modern', 'architectural', 'editorial', 'mono'],
  heading_font: ['srez', 'serif', 'sans', 'mono'],
  body_font: ['srez', 'serif', 'sans', 'mono'],
  size: ['small', 'medium', 'large'],
  weight: ['regular', 'medium', 'bold'],
  tracking: ['tight', 'normal', 'wide'],
  align: ['start', 'center', 'end'],
} as const;

export const photoGridChoices = {
  columns: ['50-50', '55-45', '60-40', '65-35', '70-30'],
  align: ['top', 'center', 'bottom'],
  offset: ['first', 'second'],
} as const;

export const sectionChoices = {
  mode: ['inherit', 'custom'],
  width: ['contained', 'full'],
  gutter: ['flush', 'standard', 'wide'],
} as const;

type Options<T extends Record<string, readonly string[]>> = { [K in keyof T]?: T[K][number] };
export type BrandLogoStyle = Options<typeof logoChoices> & { background?: string; border?: string };
export type BrandTypography = Options<typeof typographyChoices> & {
  preset: (typeof typographyChoices.preset)[number];
};
export type BrandPhotoGrid = Options<typeof photoGridChoices> & { mirror?: boolean };
export type BrandSectionStyle = Options<typeof sectionChoices> & {
  mode: 'inherit' | 'custom';
  background?: string;
  text?: string;
};

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const empty = (v: unknown) => v === undefined || v === '';
function validOptions(
  v: Record<string, unknown>,
  fields: Record<string, readonly string[]>,
  extra: readonly string[] = [],
) {
  return Object.entries(v).every(
    ([key, value]) =>
      extra.includes(key) ||
      (Object.hasOwn(fields, key) && (empty(value) || fields[key].includes(value as string))),
  );
}
const colorOr = (v: unknown, ...alternatives: string[]) =>
  empty(v) || alternatives.includes(v as string) || isIdentityColor(v);

export function validLogoStyle(v: unknown): v is BrandLogoStyle {
  return (
    object(v) &&
    validOptions(v, logoChoices, ['background', 'border']) &&
    colorOr(v.background, 'transparent') &&
    colorOr(v.border, 'none', 'auto')
  );
}
export function validTypography(v: unknown): v is BrandTypography {
  return object(v) && !empty(v.preset) && validOptions(v, typographyChoices);
}
export function gridCapabilities(layout: string) {
  const pair = layout === 'diptych' || layout === 'unequal';
  return {
    pair,
    columns: pair || ['feature', 'asymmetric', 'wide-top'].includes(layout),
    align: pair || layout === 'staggered',
  };
}
export function validPhotoGrid(v: unknown, layout: string): v is BrandPhotoGrid {
  const options = gridCapabilities(layout);
  return (
    object(v) &&
    (options.columns || options.align) &&
    validOptions(v, photoGridChoices, ['mirror']) &&
    (v.mirror === undefined || typeof v.mirror === 'boolean') &&
    (options.columns || (empty(v.columns) && !v.mirror)) &&
    (options.align || empty(v.align)) &&
    (options.pair || empty(v.offset))
  );
}
export function validSectionStyle(v: unknown): v is BrandSectionStyle {
  return (
    object(v) &&
    !empty(v.mode) &&
    validOptions(v, sectionChoices, ['background', 'text']) &&
    (v.mode === 'custom'
      ? isIdentityColor(v.background) && isIdentityColor(v.text)
      : empty(v.background) && empty(v.text))
  );
}

export const logoTextChoices = {
  font: typographyChoices.heading_font,
  size: typographyChoices.size,
  weight: typographyChoices.weight,
  tracking: typographyChoices.tracking,
  case: ['original', 'upper', 'lower'],
  align: typographyChoices.align,
} as const;

export type BrandLogoText = Options<typeof logoTextChoices> & { value?: string; color?: string };
export type BrandLogoIdentity = {
  mode: 'image' | 'text';
  text?: BrandLogoText;
  frame?: BrandLogoStyle;
};

export function validLogoIdentity(v: unknown): v is BrandLogoIdentity {
  if (
    !object(v) ||
    !Object.keys(v).every((key) => key === 'mode' || key === 'text' || key === 'frame') ||
    (v.mode !== 'image' && v.mode !== 'text') ||
    (v.frame !== undefined && !validLogoStyle(v.frame))
  )
    return false;
  const t = v.text;
  return (
    t === undefined ||
    (object(t) &&
      validOptions(t, logoTextChoices, ['value', 'color']) &&
      colorOr(t.color) &&
      (t.value === undefined ||
        (typeof t.value === 'string' && [...t.value].length <= 80 && !/\p{Cc}/u.test(t.value))))
  );
}

export function resolveLogoFrame(identity?: BrandLogoIdentity, local?: BrandLogoStyle) {
  return identity?.frame
    ? {
        ...identity.frame,
        ...Object.fromEntries(Object.entries(local ?? {}).filter(([, value]) => value)),
      }
    : local;
}
