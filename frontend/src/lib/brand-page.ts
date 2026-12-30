import { type Surface, validSurface } from './brand-surface';
import { validSection, type Section } from './custom-section';
import { validBlockStyle, validGlobalStyle } from './brand-global-style';
import type { BlockStyle, GlobalStyle } from './brand-global-style';
import {
  validPhotoGrid,
  validSectionStyle,
  validTypography,
  validLogoIdentity,
} from './brand-visual-composition';
import type {
  BrandLogoIdentity,
  BrandPhotoGrid,
  BrandSectionStyle,
  BrandTypography,
} from './brand-visual-composition';
import { validCampaign, validIdentityCatalog, validIdentityHeader } from './brand-visual-identity';
import type { BrandPageCampaign, BrandPageCatalog, BrandPageHeader } from './brand-visual-identity';

export type BrandPageAppearance = {
  accent_color: string;
  background_color: string;
  text_color: string;
};

export const brandPageBlocks = {
  'custom-section': { label: 'Своя секция', source: 'custom', layouts: ['section'] },
  hero: { label: 'Обложка', source: 'brand_banner', layouts: ['full-width', 'split'] },
  story: {
    label: 'О бренде',
    source: 'brand_story',
    layouts: [
      'text',
      'centered',
      'split',
      'split-reversed',
      'editorial',
      'editorial-reversed',
      'stacked',
    ],
  },
  'campaign-video': { label: 'Видео кампании', source: 'video', layouts: ['video'] },
  'shop-look': { label: 'Образ с фото', source: 'look', layouts: ['look'] },
  collection: { label: 'Подборка товаров', source: 'brand_selection', layouts: ['grid'] },
  products: { label: 'Товары', source: 'brand_catalog', layouts: ['grid'] },
  contacts: { label: 'Контакты', source: 'brand_contacts', layouts: ['inline'] },
  image: {
    label: 'Фотография',
    source: 'editorial',
    layouts: ['full-width', 'contained', 'portrait', 'landscape', 'fullscreen'],
  },
  'photo-text': {
    label: 'Фото и текст',
    source: 'editorial',
    layouts: ['photo-left', 'photo-right', 'stacked', 'text-first', 'alternating'],
  },
  'horizontal-gallery': {
    label: 'Горизонтальная галерея',
    source: 'editorial',
    layouts: ['carousel'],
  },
  'vertical-gallery': { label: 'Вертикальная галерея', source: 'editorial', layouts: ['stacked'] },
  'editorial-grid': {
    label: 'Редакционная сетка',
    source: 'editorial',
    layouts: ['feature', 'diptych', 'wide-top', 'asymmetric', 'unequal', 'staggered', 'lookbook'],
  },
  text: { label: 'Текст', source: 'editorial', layouts: ['text'] },
} as const;

export const v5EditorialLayouts = ['fullscreen', 'alternating', 'lookbook'] as const;

export type BlockType = keyof typeof brandPageBlocks;
export type EditorialBlock = Exclude<
  BlockType,
  | 'hero'
  | 'story'
  | 'products'
  | 'contacts'
  | 'custom-section'
  | 'collection'
  | 'shop-look'
  | 'campaign-video'
>;
export const editorialBlocks: EditorialBlock[] = [
  'image',
  'photo-text',
  'horizontal-gallery',
  'vertical-gallery',
  'editorial-grid',
  'text',
];
export const photoTextColumns = [
  'photo-55',
  'photo-65',
  'photo-70',
  'text-55',
  'text-65',
  'text-70',
] as const;
export type BrandPageCrop = { x: number; y: number };
export type BrandPageImage = {
  surface?: Surface;
  media_id: number;
  ratio?: string;
  alt?: string;
  crop?: BrandPageCrop;
  mobile_crop?: BrandPageCrop;
};
export const compositionChoices = {
  mobile_order: ['photo-first', 'text-first'],
  vertical: ['top', 'center', 'bottom'],
  text_width: ['narrow', 'regular', 'wide'],
  spacing: ['compact', 'default', 'spacious'],
} as const;
export type BrandComposition = {
  [K in keyof typeof compositionChoices]?: (typeof compositionChoices)[K][number];
};
export type ShopLook = {
  photo_surface?: Surface;
  photo?: number;
  ratio: string;
  align: string;
  pins: (BrandPageCrop & { product_id: number })[];
};
export type BrandPageBlock = {
  surface?: Surface;
  video?: { clip?: number; cover?: number };
  look?: ShopLook;
  custom?: Section;
  style?: BlockStyle;
  composition?: BrandComposition;
  campaign?: BrandPageCampaign;
  photo_grid?: BrandPhotoGrid;
  section_style?: BrandSectionStyle;
  catalog?: BrandPageCatalog;
  id: string;
  type: BlockType;
  layout: string;
  content: {
    source: (typeof brandPageBlocks)[BlockType]['source'] | 'campaign';
    images?: BrandPageImage[];
    product_ids?: number[];
    title?: string;
    text?: string;
    size?: string;
    align?: string;
    gap?: string;
    columns?: string;
  };
};
export type PhoneLayout = { mode: 'shared' | 'separate'; block_ids: string[] };

export type BrandPageConfig = {
  surface?: Surface;
  header_surface?: Surface;
  phone_layout?: PhoneLayout;
  logo?: BrandLogoIdentity;
  schema_version: 1 | 2 | 3 | 4 | 5;
  style?: GlobalStyle;
  header?: BrandPageHeader;
  typography?: BrandTypography;
  blocks: BrandPageBlock[];
  appearance: BrandPageAppearance;
};
export type BrandPageEditorState = {
  draft: BrandPageConfig;
  published: BrandPageConfig | null;
  revision: number;
  published_revision: number | null;
  media_ids: number[];
  video_writes?: boolean;
  look_writes?: boolean;
  custom_section_writes?: boolean;
  collection_writes_enabled?: boolean;
  max_write_version?: number;
};

export function defaultBrandPage(): BrandPageConfig {
  return {
    schema_version: 1,
    appearance: { accent_color: '', background_color: '', text_color: '' },
    blocks: [
      { id: 'hero', type: 'hero', layout: 'full-width', content: { source: 'brand_banner' } },
      { id: 'story', type: 'story', layout: 'split', content: { source: 'brand_story' } },
      { id: 'products', type: 'products', layout: 'grid', content: { source: 'brand_catalog' } },
      { id: 'contacts', type: 'contacts', layout: 'inline', content: { source: 'brand_contacts' } },
    ],
  };
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export const isBrandColor = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8}))?$/i.test(v);

export const validBrandAppearance = (v: unknown): v is BrandPageAppearance =>
  object(v) &&
  isBrandColor(v.accent_color) &&
  isBrandColor(v.background_color) &&
  isBrandColor(v.text_color);

const positiveID = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
const cropNumber = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1;
const validCrop = (v: unknown) =>
  v === undefined || (object(v) && cropNumber(v.x) && cropNumber(v.y));
const plain = (v: unknown, limit: number) =>
  v === undefined || (typeof v === 'string' && [...v].length <= limit);
const optionalPreset = (v: unknown, options: readonly string[]) =>
  v === undefined || v === '' || (typeof v === 'string' && options.includes(v));

export function imageLimits(block: BrandPageBlock): [number, number] {
  switch (block.type) {
    case 'story':
      return [0, block.layout === 'text' ? 0 : 1];
    case 'image':
    case 'photo-text':
      return [1, 1];
    case 'horizontal-gallery':
    case 'vertical-gallery':
      return [2, 8];
    case 'editorial-grid':
      return ['diptych', 'unequal'].includes(block.layout) ? [2, 2] : [3, 3];
    default:
      return [0, 0];
  }
}

function validImage(v: unknown): v is BrandPageImage {
  return (
    object(v) &&
    validSurface(v.surface) &&
    positiveID(v.media_id) &&
    plain(v.alt, 160) &&
    optionalPreset(v.ratio, ['square', 'portrait', 'landscape', 'wide']) &&
    validCrop(v.crop) &&
    validCrop(v.mobile_crop)
  );
}

function validBlock(v: unknown, version: BrandPageConfig['schema_version']): v is BrandPageBlock {
  if (
    !object(v) ||
    typeof v.id !== 'string' ||
    !/^[a-z][a-z0-9-]{0,39}$/.test(v.id) ||
    typeof v.type !== 'string' ||
    !validSurface(v.surface) ||
    (v.type === 'campaign-video' && v.surface !== undefined) ||
    !Object.hasOwn(brandPageBlocks, v.type) ||
    !object(v.content)
  )
    return false;
  const definition = brandPageBlocks[v.type as BlockType];
  const c = v.content;
  if (v.type === 'campaign-video') {
    const video = v.video;
    return (
      version >= 2 &&
      v.layout === 'video' &&
      c.source === 'video' &&
      Object.keys(c).length === 1 &&
      Object.keys(v).every((key) => ['id', 'type', 'content', 'layout', 'video'].includes(key)) &&
      object(video) &&
      Object.keys(video).every((key) => key === 'clip' || key === 'cover') &&
      (video.clip === undefined || positiveID(video.clip)) &&
      (video.cover === undefined || positiveID(video.cover))
    );
  }
  if (v.video !== undefined) return false;
  if (v.type === 'shop-look') {
    const l = v.look;
    return (
      version >= 2 &&
      v.layout === 'look' &&
      c.source === 'look' &&
      Object.keys(c).length === 1 &&
      Object.keys(v).every((key) =>
        ['id', 'type', 'content', 'layout', 'look', 'surface'].includes(key),
      ) &&
      object(l) &&
      validSurface(l.photo_surface) &&
      (l.photo === undefined || positiveID(l.photo)) &&
      typeof l.ratio === 'string' &&
      ['4:5', '1:1', '3:2'].includes(l.ratio) &&
      typeof l.align === 'string' &&
      ['top', 'center', 'bottom'].includes(l.align) &&
      Array.isArray(l.pins) &&
      l.pins.length <= 3 &&
      l.pins.every(
        (pin) =>
          object(pin) && positiveID(pin.product_id) && cropNumber(pin.x) && cropNumber(pin.y),
      ) &&
      new Set(l.pins.map((pin) => pin.product_id)).size === l.pins.length
    );
  }
  if (v.look !== undefined) return false;
  if (v.type === 'custom-section')
    return (
      version >= 2 &&
      v.layout === 'section' &&
      c.source === 'custom' &&
      Object.keys(c).length === 1 &&
      validSection(v.custom) &&
      Object.keys(v).every((key) =>
        ['id', 'type', 'layout', 'content', 'custom', 'surface'].includes(key),
      )
    );
  if (v.custom !== undefined) return false;
  if (c.product_ids !== undefined && v.type !== 'collection') return false;
  const identity = version >= 4;
  if (v.style !== undefined && (version !== 5 || !validBlockStyle(v.style, v.type as BlockType)))
    return false;
  if (
    v.photo_grid !== undefined &&
    (!identity ||
      v.type !== 'editorial-grid' ||
      typeof v.layout !== 'string' ||
      !validPhotoGrid(v.photo_grid, v.layout))
  )
    return false;
  if (
    v.section_style !== undefined &&
    (!identity ||
      (v.type !== 'story' && c.source !== 'editorial') ||
      !validSectionStyle(v.section_style))
  )
    return false;
  if (
    v.catalog !== undefined &&
    (!identity || v.type !== 'products' || !validIdentityCatalog(v.catalog))
  )
    return false;
  if (identity && v.type === 'hero') {
    return (
      c.source === 'campaign' &&
      v.composition === undefined &&
      Object.keys(c).every((key) => key === 'source' || key === 'size') &&
      optionalPreset(c.size, ['compact', 'medium', 'large', 'viewport']) &&
      validCampaign(v.layout, v.campaign, version === 5)
    );
  }
  if (v.campaign !== undefined) return false;
  if (c.source !== definition.source || !definition.layouts.some((layout) => layout === v.layout))
    return false;
  if (definition.source === 'editorial' && version < 2) return false;
  if (version !== 5 && v5EditorialLayouts.some((layout) => layout === v.layout)) return false;
  if (
    version < 3 &&
    ((v.type === 'story' &&
      ((v.layout !== 'text' && v.layout !== 'split') || c.images !== undefined || c.align)) ||
      v.layout === 'text-first' ||
      v.layout === 'unequal' ||
      v.layout === 'staggered')
  )
    return false;
  if (v.composition !== undefined) {
    const p = v.composition;
    const text = v.type === 'story' || v.type === 'photo-text' || v.type === 'text';
    if (
      version < 3 ||
      !object(p) ||
      !optionalPreset(p.mobile_order, compositionChoices.mobile_order) ||
      (p.mobile_order && v.type !== 'photo-text') ||
      !optionalPreset(p.spacing, compositionChoices.spacing) ||
      !optionalPreset(p.vertical, compositionChoices.vertical) ||
      !optionalPreset(p.text_width, compositionChoices.text_width) ||
      (p.text_width && !text) ||
      (p.vertical && (!text || v.type === 'text'))
    )
      return false;
  }
  if (v.type === 'collection') {
    const ids = c.product_ids;
    return (
      version >= 2 &&
      plain(c.title, 90) &&
      Object.keys(c).every((key) => ['title', 'source', 'product_ids'].includes(key)) &&
      (ids === undefined ||
        (Array.isArray(ids) &&
          ids.length <= 3 &&
          ids.every((id) => Number.isSafeInteger(id) && id > 0) &&
          new Set(ids).size === ids.length))
    );
  }
  if (
    !plain(c.title, 100) ||
    !plain(c.text, 1200) ||
    !optionalPreset(c.size, ['compact', 'medium', 'large', 'viewport']) ||
    !optionalPreset(c.align, ['start', 'center', 'end']) ||
    !optionalPreset(c.gap, ['tight', 'normal', 'loose']) ||
    (!optionalPreset(c.columns, ['equal', 'wide-photo', 'wide-text']) &&
      !(
        identity &&
        v.type === 'photo-text' &&
        (v.layout === 'photo-left' || v.layout === 'photo-right' || v.layout === 'alternating') &&
        optionalPreset(c.columns, photoTextColumns)
      ))
  )
    return false;
  const [min, max] = imageLimits(v as BrandPageBlock);
  if (v.type === 'text' && !c.title && !c.text) return false;
  if (c.images === undefined) return min === 0;
  return (
    Array.isArray(c.images) &&
    c.images.length >= min &&
    c.images.length <= max &&
    c.images.every(validImage)
  );
}

function validPhoneLayout(value: unknown, blocks: BrandPageBlock[]): value is PhoneLayout {
  if (
    !object(value) ||
    (value.mode !== 'shared' && value.mode !== 'separate') ||
    !Array.isArray(value.block_ids)
  )
    return false;
  const ids = value.block_ids;
  return (
    ids.length <= blocks.length &&
    new Set(ids).size === ids.length &&
    ids.every((id) => blocks.some((b) => b.id === id))
  );
}

export function phoneBlocks(config: BrandPageConfig) {
  const layout = config.phone_layout;
  if (layout?.mode !== 'separate') return config.blocks;
  return layout.block_ids.map((id) => config.blocks.find((b) => b.id === id)!);
}

export function missingPhoneBlocks(config: BrandPageConfig) {
  if (config.phone_layout?.mode !== 'separate') return [];
  const types = phoneBlocks(config).map((b) => b.type);
  const required: BlockType[] = ['products'];
  if (config.schema_version < 4) required.push('hero');
  if (config.schema_version < 3) required.push('story');
  return required
    .filter((type) => !types.includes(type))
    .map((type) => brandPageBlocks[type].label);
}

export function readBrandPageConfig(v: unknown): BrandPageConfig | undefined {
  if (
    !object(v) ||
    (v.schema_version !== 1 &&
      v.schema_version !== 2 &&
      v.schema_version !== 3 &&
      v.schema_version !== 4 &&
      v.schema_version !== 5) ||
    !validBrandAppearance(v.appearance) ||
    !Array.isArray(v.blocks)
  )
    return;
  if (!validSurface(v.surface) || !validSurface(v.header_surface)) return;
  const version = v.schema_version;
  if (v.logo !== undefined && (version !== 5 || !validLogoIdentity(v.logo))) return;
  if (v.style !== undefined && (version !== 5 || !validGlobalStyle(v.style))) return;
  if (v.header !== undefined && (version < 4 || !validIdentityHeader(v.header))) return;
  if (v.typography !== undefined && (version < 4 || !validTypography(v.typography))) return;
  const blocks: unknown[] = v.blocks;
  if (
    blocks.length < (version >= 4 ? 1 : version === 3 ? 2 : 3) ||
    blocks.length > (version === 1 ? 4 : 20) ||
    !blocks.every((block) => validBlock(block, version))
  )
    return;
  if (v.phone_layout !== undefined && !validPhoneLayout(v.phone_layout, blocks)) return;
  const system = blocks.filter((b) => b.content.source !== 'editorial').map((b) => b.type);
  if (
    system.length !== new Set(system).size ||
    (version < 4 && !system.includes('hero')) ||
    !system.includes('products') ||
    (version < 3 && !system.includes('story')) ||
    new Set(blocks.map((block) => block.id)).size !== blocks.length
  )
    return;
  return {
    schema_version: version,
    ...(v.header_surface && { header_surface: v.header_surface }),
    ...(v.surface && { surface: v.surface }),
    ...(v.phone_layout && { phone_layout: v.phone_layout }),
    ...(v.logo && { logo: v.logo }),
    ...(v.style && { style: v.style }),
    blocks,
    appearance: v.appearance,
    ...(v.header && { header: v.header }),
    ...(v.typography && { typography: v.typography }),
  };
}

export function readBrandPageEditor(v: unknown): BrandPageEditorState | undefined {
  if (
    !object(v) ||
    typeof v.revision !== 'number' ||
    !Number.isSafeInteger(v.revision) ||
    v.revision < 0
  )
    return;
  const draft = readBrandPageConfig(v.draft);
  if (!draft) return;
  const published = v.published === null ? null : readBrandPageConfig(v.published);
  if (published === undefined) return;
  const revision = v.published_revision;
  if (
    published === null
      ? revision !== null
      : typeof revision !== 'number' ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        revision > v.revision
  )
    return;
  return {
    revision: v.revision,
    draft,
    published,
    media_ids: Array.isArray(v.media_ids) ? v.media_ids.filter(positiveID) : [],
    video_writes: v.video_writes === true,
    look_writes: v.look_writes === true,
    custom_section_writes: v.custom_section_writes === true,
    collection_writes_enabled: v.collection_writes_enabled === true,
    ...(positiveID(v.max_write_version) ? { max_write_version: v.max_write_version } : {}),
    published_revision: typeof revision === 'number' ? revision : null,
  };
}

type RGB = [number, number, number];
const paper: RGB = [246, 245, 241];
const ink: RGB = [23, 23, 22];
const white: RGB = [255, 255, 255];
const black: RGB = [0, 0, 0];

function composite(hex: string, surface: RGB, fallback: RGB): RGB {
  if (!hex || !isBrandColor(hex)) return fallback;
  const digits = hex.slice(1);
  const full = digits.length < 5 ? [...digits].map((digit) => digit.repeat(2)).join('') : digits;
  const opacity = full.length === 8 ? Number.parseInt(full.slice(6), 16) / 255 : 1;
  return [
    ...surface.map((channel, i) =>
      Math.round(
        Number.parseInt(full.slice(i * 2, i * 2 + 2), 16) * opacity + channel * (1 - opacity),
      ),
    ),
  ] as RGB;
}

function luminance(rgb: RGB) {
  const coefficients = [0.2126, 0.7152, 0.0722];
  return rgb.reduce((total, channel, i) => {
    const x = channel / 255;
    return total + coefficients[i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export function brandContrast(a: RGB, b: RGB) {
  const l = luminance(a),
    r = luminance(b);
  return (Math.max(l, r) + 0.05) / (Math.min(l, r) + 0.05);
}

export function brandPalette(appearance: BrandPageAppearance) {
  const background = composite(appearance.background_color, paper, paper);
  const requestedText = composite(appearance.text_color, background, ink);
  const text =
    brandContrast(requestedText, background) >= 4.5
      ? requestedText
      : brandContrast(black, background) >= brandContrast(white, background)
        ? black
        : white;
  const requestedAccent = composite(appearance.accent_color, background, text);
  const accent = brandContrast(requestedAccent, background) >= 4.5 ? requestedAccent : text;
  return {
    background,
    text,
    accent,
    adjusted: text !== requestedText || accent !== requestedAccent,
  };
}

// The server omits optional zero values and JSONB does not preserve key order.
export function pageFingerprint(config: BrandPageConfig) {
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (!object(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .flatMap((key) => {
          const child = normalize(value[key]);
          if (
            child === undefined ||
            child === '' ||
            (Array.isArray(child) && !child.length) ||
            (object(child) && !Object.keys(child).length)
          )
            return [];
          return [[key, child]];
        }),
    );
  }
  return JSON.stringify(normalize(config));
}
