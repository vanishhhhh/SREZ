import { describe, expect, it } from 'vitest';
import { defaultBrandPage, pageFingerprint, readBrandPageConfig } from './brand-page';
import { campaignFromLegacy } from './brand-visual-identity';

function v4() {
  const baseline = defaultBrandPage();
  const hero = campaignFromLegacy({ ...baseline.blocks[0], layout: 'split' });
  return {
    ...baseline,
    schema_version: 4 as const,
    header: { mode: 'custom', background: '#162032', text: '#ffffff', border: 'none' } as const,
    blocks: [
      {
        ...hero,
        campaign: {
          heading: 'brand' as const,
          desktop_media_id: 5,
          mobile_media_id: 9,
          overlay: 0,
        },
      },
      ...baseline.blocks.slice(1),
    ],
  };
}

describe('V4 brand visual identity', () => {
  it('retains settings and zero overlay, and allows a catalog-only page', () => {
    const page = v4();
    const read = readBrandPageConfig(page);
    expect(read?.blocks[0].layout).toBe('split-left');
    expect(read?.blocks[0].campaign?.overlay).toBe(0);
    expect(read && pageFingerprint(read)).toBe(pageFingerprint(page));
    expect(readBrandPageConfig({ ...page, blocks: [page.blocks[2]] })).toBeDefined();
  });

  it('rejects incomplete or inapplicable campaigns and disallows V4 fields in older layouts', () => {
    const page = v4();
    const [hero, ...rest] = page.blocks;
    const config = (campaign: Record<string, unknown>, layout = hero.layout) =>
      readBrandPageConfig({ ...page, blocks: [{ ...hero, layout, campaign }, ...rest] });
    expect(config({ heading: 'brand' })).toBeUndefined();
    expect(config({ ...hero.campaign, overlay: 81 })).toBeUndefined();
    expect(config({ ...hero.campaign, mobile_crop: { x: 0.5, y: 1.1 } })).toBeUndefined();
    expect(config({ ...hero.campaign, url: '/test' })).toBeUndefined();
    expect(config(hero.campaign!, 'typographic')).toBeUndefined();
    expect(config({ heading: 'custom', title: '   ' }, 'typographic')).toBeUndefined();
    expect(config({ heading: 'custom', title: 'Коллекция' }, 'typographic')).toBeDefined();
    expect(readBrandPageConfig({ ...page, schema_version: 3 })).toBeUndefined();
    expect(readBrandPageConfig({ ...defaultBrandPage(), header: page.header })).toBeUndefined();
  });
});
