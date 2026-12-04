import { describe, expect, it } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';
import {
  validLogoStyle,
  validPhotoGrid,
  validSectionStyle,
  validTypography,
} from './brand-visual-composition';

describe('visual composition presets', () => {
  it('accepts only V4 and keeps independent logo presentations', () => {
    const legacy = defaultBrandPage();
    const typography = { preset: 'architectural', heading_font: 'sans', tracking: 'wide' };
    expect(readBrandPageConfig({ ...legacy, typography })).toBeUndefined();
    const v4 = {
      ...legacy,
      schema_version: 4,
      typography,
      header: { mode: 'standard', logo: { shape: 'circle' } },
      blocks: [
        {
          ...legacy.blocks[0],
          layout: 'typographic',
          content: { source: 'campaign' },
          campaign: {
            heading: 'logo',
            logo: { shape: 'wide', size: 'small', background: 'transparent' },
          },
        },
        ...legacy.blocks.slice(1),
      ],
    };
    expect(readBrandPageConfig(v4)).toEqual(v4);
  });

  it('validates sizes, colours, and fields against the selected layout', () => {
    expect(validLogoStyle({ shape: 'tall', border: '#ab12ef' })).toBe(true);
    expect(validLogoStyle({ shape: 'native', border: 'url(test)' })).toBe(false);
    expect(validTypography({ preset: 'classic', body_font: 'serif' })).toBe(true);
    expect(validTypography({ preset: 'classic', weight: 900 })).toBe(false);
    expect(validPhotoGrid({ columns: '55-45', mirror: true, offset: 'second' }, 'unequal')).toBe(
      true,
    );
    expect(validPhotoGrid({ columns: '55-45', mirror: true }, 'staggered')).toBe(false);
    expect(validPhotoGrid({ align: 'bottom' }, 'staggered')).toBe(true);
    expect(
      validSectionStyle({ mode: 'custom', background: '#121212', text: '#ffffff', gutter: 'wide' }),
    ).toBe(true);
    expect(validSectionStyle({ mode: 'inherit', background: '#121212' })).toBe(false);
  });
});
