import { expect, test } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';
import { resolveBlockStyle } from './brand-global-style';
import type { BrandPageConfig } from './brand-page';

const legacy: BrandPageConfig = {
  ...defaultBrandPage(),
  schema_version: 4,
  blocks: defaultBrandPage().blocks.filter((block) => block.type !== 'hero'),
};

test('V5 inherits existing defaults without adding style to converted drafts', () => {
  const page = { ...legacy, schema_version: 5 as const };
  expect(readBrandPageConfig(page)).toEqual(page);
  for (const block of page.blocks) {
    expect(resolveBlockStyle(page, block)).toEqual(resolveBlockStyle(legacy, block));
  }
});

test('V5 resolves desktop and mobile overrides independently', () => {
  const page: BrandPageConfig = {
    ...legacy,
    schema_version: 5,
    style: { spacing: 'spacious', button: 'filled' },
  };
  const catalog = page.blocks.find((block) => block.type === 'products')!;
  expect(resolveBlockStyle(page, catalog)).toMatchObject({ spacing: 'spacious', button: 'filled' });
  const override = {
    ...catalog,
    composition: { spacing: 'default' as const },
    style: {
      button: 'outline' as const,
      mobile: { button: 'soft' as const, spacing: 'compact' as const },
    },
  };
  expect(resolveBlockStyle(page, override)).toEqual({
    spacing: 'default',
    button: 'outline',
    mobileSpacing: 'compact',
    mobileButton: 'soft',
  });
  expect(resolveBlockStyle(page, { ...override, style: { mobile: { button: 'soft' } } })).toEqual({
    spacing: 'default',
    button: 'filled',
    mobileSpacing: undefined,
    mobileButton: 'soft',
  });
});

test('V5 validates scoped tokens and V4 rejects new style fields', () => {
  expect(readBrandPageConfig({ ...legacy, style: { spacing: 'compact' } })).toBeUndefined();
  expect(
    readBrandPageConfig({ ...legacy, schema_version: 5, style: { arbitrary: 'CSS' } }),
  ).toBeUndefined();
  expect(
    readBrandPageConfig({
      ...legacy,
      schema_version: 5,
      blocks: legacy.blocks.map((block) =>
        block.type === 'contacts' ? { ...block, style: { mobile: { button: 'filled' } } } : block,
      ),
    }),
  ).toBeUndefined();
});
