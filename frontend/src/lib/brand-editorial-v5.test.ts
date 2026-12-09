import { expect, test } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';
import type { BrandPageBlock } from './brand-page';

test.each([
  ['image', 'fullscreen', 1],
  ['photo-text', 'alternating', 1],
  ['editorial-grid', 'lookbook', 3],
] as const)('validates %s / %s version and slot count', (type, layout, count) => {
  const block: BrandPageBlock = {
    id: 'editorial',
    type,
    layout,
    content: {
      source: 'editorial',
      images: Array.from({ length: count }, (_, index) => ({ media_id: index + 1 })),
    },
  };
  const page = defaultBrandPage();
  const config = { ...page, schema_version: 5, blocks: [...page.blocks.slice(1), block] };
  expect(readBrandPageConfig(config)?.blocks.at(-1)).toEqual(block);
  expect(readBrandPageConfig({ ...config, schema_version: 4 })).toBeUndefined();
  expect(
    readBrandPageConfig({
      ...config,
      blocks: [
        ...page.blocks.slice(1),
        {
          ...block,
          content: { ...block.content, images: block.content.images!.slice(1) },
        },
      ],
    }),
  ).toBeUndefined();
});
