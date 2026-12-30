import { emptySection } from './custom-section';
import { inheritedSurface } from './brand-surface';
import { describe, expect, it } from 'vitest';
import {
  brandContrast,
  brandPalette,
  defaultBrandPage,
  readBrandPageConfig,
  readBrandPageEditor,
} from './brand-page';

describe('brand page configuration', () => {
  it('keeps the storefront surface independent of legacy block versions', () => {
    const page = defaultBrandPage();
    expect(readBrandPageConfig(page)?.surface).toBeUndefined();
    for (const surface of ['standard', 'liquid-glass'])
      expect(readBrandPageConfig({ ...page, surface })?.surface).toBe(surface);
    for (const surface of ['', null, false, 'glass', {}])
      expect(readBrandPageConfig({ ...page, surface })).toBeUndefined();
  });
  it('preserves block order and rejects unsupported sources, versions and duplicates', () => {
    const config = defaultBrandPage();
    config.blocks.reverse();
    expect(readBrandPageConfig(config)).toEqual(config);
    expect(readBrandPageConfig({ ...config, schema_version: 4 })).toBeUndefined();
    expect(
      readBrandPageConfig({ ...config, blocks: [config.blocks[0], ...config.blocks] }),
    ).toBeUndefined();
    const blocks: unknown[] = [...config.blocks];
    blocks[0] = { ...config.blocks[0], content: { source: 'https://example.test/media' } };
    expect(readBrandPageConfig({ ...config, blocks })).toBeUndefined();
    expect(
      readBrandPageEditor({ revision: 2, draft: config, published: config, published_revision: 3 }),
    ).toBeUndefined();
  });

  it('reads repeated V2 blocks and rejects invalid focal points and incomplete galleries', () => {
    const v1 = defaultBrandPage();
    const photo = {
      id: 'one',
      type: 'image',
      layout: 'contained',
      content: {
        source: 'editorial',
        images: [{ media_id: 12, crop: { x: 0.12, y: 1 } }],
      },
    };
    const v2 = { ...v1, schema_version: 2, blocks: [...v1.blocks, photo, { ...photo, id: 'two' }] };
    expect(readBrandPageConfig(v2)).toEqual(v2);
    expect(readBrandPageConfig({ ...v2, schema_version: 1 })).toBeUndefined();
    const invalid = {
      ...photo,
      content: { ...photo.content, images: [{ media_id: 12, crop: { x: -1, y: 0 } }] },
    };
    expect(readBrandPageConfig({ ...v2, blocks: [...v1.blocks, invalid] })).toBeUndefined();
    const gallery = { ...photo, type: 'horizontal-gallery', layout: 'carousel' };
    expect(readBrandPageConfig({ ...v2, blocks: [...v1.blocks, gallery] })).toBeUndefined();
  });

  it('composites short and long alpha HEX and replaces unreadable colors', () => {
    const palette = brandPalette({
      background_color: '#0008',
      text_color: '#ffffff22',
      accent_color: '#fff0',
    });
    expect(palette.background).toEqual([115, 114, 112]);
    expect(palette.adjusted).toBe(true);
    expect(brandContrast(palette.text, palette.background)).toBeGreaterThanOrEqual(4.5);
    expect(brandContrast(palette.accent, palette.background)).toBeGreaterThanOrEqual(4.5);
    expect(brandPalette(defaultBrandPage().appearance).adjusted).toBe(false);
  });
});

it('reads ordered selections on supported snapshots without accepting copied catalog data', () => {
  const legacy = defaultBrandPage();
  const content = { source: 'brand_selection', title: 'Выбор марки', product_ids: [8, 3, 6] };
  const block = { id: 'selection', type: 'collection', layout: 'grid', content };
  for (const schema_version of [2, 3, 4, 5]) {
    const blocks =
      schema_version < 4 ? legacy.blocks : legacy.blocks.filter((item) => item.type !== 'hero');
    const config = { ...legacy, schema_version, blocks: [...blocks, block] };
    expect(readBrandPageConfig(config)).toEqual(config);
  }
  for (const invalid of [
    { product_ids: [1, 1] },
    { product_ids: [0] },
    { product_ids: [1, 2, 3, 4] },
    { product_ids: [1.2] },
    { price: 123 },
  ]) {
    expect(
      readBrandPageConfig({
        ...legacy,
        schema_version: 2,
        blocks: [...legacy.blocks, { ...block, content: { ...content, ...invalid } }],
      }),
    ).toBeUndefined();
  }
});

it('requires explicit collection write permission without gating reads', () => {
  const legacy = defaultBrandPage();
  const draft = {
    ...legacy,
    schema_version: 2,
    blocks: [
      ...legacy.blocks,
      {
        id: 'selection',
        type: 'collection',
        layout: 'grid',
        content: { source: 'brand_selection' },
      },
    ],
  };
  const state = {
    revision: 2,
    published_revision: 1,
    draft,
    published: draft,
    max_write_version: 3,
  };
  for (const value of [undefined, false, 'true', true]) {
    const editor = readBrandPageEditor({ ...state, collection_writes_enabled: value });
    expect(editor?.collection_writes_enabled).toBe(value === true);
    expect(editor?.draft).toEqual(draft);
    expect(editor?.published).toEqual(draft);
  }
});

it('reads campaign drafts independently of the write gate and rejects malformed video blocks', () => {
  const v1 = defaultBrandPage();
  const block = {
    id: 'video',
    type: 'campaign-video',
    content: { source: 'video' },
    layout: 'video',
    video: { clip: 2, cover: 3 },
  };
  const page = (...blocks: unknown[]) => ({
    ...v1,
    schema_version: 2,
    blocks: [...v1.blocks, ...blocks],
  });
  for (const video of [{}, { clip: 2 }, { cover: 3 }, block.video]) {
    const draft = page({ ...block, video });
    expect(readBrandPageConfig(draft)).toEqual(draft);
    expect(
      readBrandPageEditor({ revision: 1, draft, published: null, published_revision: null })
        ?.video_writes,
    ).toBe(false);
  }
  for (const video of [{ clip: 0 }, { cover: -1 }, { clip: 'url' }, { src: 'url' }]) {
    expect(readBrandPageConfig(page({ ...block, video }))).toBeUndefined();
  }
  expect(readBrandPageConfig(page(block, { ...block, id: 'another' }))).toBeUndefined();
  expect(readBrandPageConfig({ ...page(block), schema_version: 1 })).toBeUndefined();
});

it('accepts phone order only on photo-text compositions and keeps legacy layouts intact', () => {
  const page = defaultBrandPage();
  const pair = {
    id: 'pair',
    type: 'photo-text',
    layout: 'photo-right',
    content: { source: 'editorial', images: [{ media_id: 9 }] },
  };
  const config = { ...page, schema_version: 3, blocks: [...page.blocks, pair] };
  expect(readBrandPageConfig(config)).toEqual(config);
  for (const mobile_order of ['photo-first', 'text-first']) {
    const composition = { mobile_order };
    const next = { ...config, blocks: [...page.blocks, { ...pair, composition }] };
    expect(readBrandPageConfig(next)).toEqual(next);
    expect(readBrandPageConfig({ ...next, schema_version: 2 })).toBeUndefined();
    expect(
      readBrandPageConfig({
        ...config,
        blocks: page.blocks.map((b) => (b.type === 'story' ? { ...b, composition } : b)),
      }),
    ).toBeUndefined();
  }
  expect(
    readBrandPageConfig({
      ...config,
      blocks: [...page.blocks, { ...pair, composition: { mobile_order: 'reverse' } }],
    }),
  ).toBeUndefined();
});

it('limits legacy glass to its original targets and keeps local overrides on mobile', () => {
  const page = defaultBrandPage();
  expect(page.blocks.map((block) => inheritedSurface(block, 'liquid-glass'))).toEqual([
    'liquid-glass',
    'standard',
    'liquid-glass',
    'liquid-glass',
  ]);
  expect(inheritedSurface({ type: 'hero', campaign: {} }, 'liquid-glass')).toBe('standard');
  const gallery = {
    id: 'photos',
    type: 'horizontal-gallery',
    layout: 'carousel',
    surface: 'standard',
    content: {
      source: 'editorial',
      images: [
        { media_id: 1, surface: 'liquid-glass' },
        { media_id: 1, surface: 'standard' },
      ],
    },
  };
  const mixed = {
    ...page,
    schema_version: 3,
    header_surface: 'standard',
    surface: 'liquid-glass',
    blocks: [...page.blocks, gallery],
    phone_layout: { mode: 'separate', block_ids: ['photos'] },
  };
  expect(readBrandPageConfig(mixed)).toEqual(mixed);
  for (const bad of [null, '', 'glass', false]) {
    expect(readBrandPageConfig({ ...mixed, header_surface: bad })).toBeUndefined();
    expect(
      readBrandPageConfig({ ...mixed, blocks: [...page.blocks, { ...gallery, surface: bad }] }),
    ).toBeUndefined();
    expect(
      readBrandPageConfig({
        ...mixed,
        blocks: [
          ...page.blocks,
          { ...gallery, content: { ...gallery.content, images: [{ media_id: 1, surface: bad }] } },
        ],
      }),
    ).toBeUndefined();
  }
});

describe('local block surfaces in Studio snapshots', () => {
  const page = defaultBrandPage();
  const snapshot = (block: object) => ({
    ...page,
    schema_version: 3,
    blocks: [...page.blocks, { id: 'feature', ...block }],
  });
  describe.each([
    {
      type: 'shop-look',
      layout: 'look',
      content: { source: 'look' },
      look: { ratio: '4:5', align: 'center', pins: [], photo: 1, photo_surface: 'standard' },
    },
    {
      type: 'custom-section',
      layout: 'section',
      content: { source: 'custom' },
      custom: { ...emptySection(1), photo_surface: 'standard' },
    },
  ])('$type', (block) => {
    it.each([undefined, 'standard', 'liquid-glass'])(
      'reads %s in drafts and publications',
      (surface) => {
        const draft = snapshot(surface === undefined ? block : { ...block, surface });
        expect(readBrandPageConfig(draft)).toEqual(draft);
        expect(
          readBrandPageEditor({ revision: 2, published_revision: 1, draft, published: draft }),
        ).toMatchObject({ draft, published: draft });
      },
    );
    it('rejects invalid surfaces and unrelated keys', () => {
      for (const surface of [null, '', 'glass', false, {}])
        expect(readBrandPageConfig(snapshot({ ...block, surface }))).toBeUndefined();
      expect(readBrandPageConfig(snapshot({ ...block, unexpected: true }))).toBeUndefined();
    });
  });
  it('still excludes video from surface overrides', () => {
    const video = {
      type: 'campaign-video',
      layout: 'video',
      content: { source: 'video' },
      video: {},
    };
    expect(readBrandPageConfig(snapshot(video))).toBeDefined();
    expect(readBrandPageConfig(snapshot({ ...video, surface: 'liquid-glass' }))).toBeUndefined();
  });
});
