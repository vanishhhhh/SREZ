import { expect, it } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';

it('reads old pages and photo-first looks independently of write flags', () => {
  const legacy = defaultBrandPage();
  expect(readBrandPageConfig(legacy)).toEqual(legacy);
  const look = { photo: 4, ratio: '4:5', align: 'center', pins: [] };
  const block = {
    id: 'look',
    type: 'shop-look',
    content: { source: 'look' },
    layout: 'look',
    look,
  };
  const page = { ...legacy, schema_version: 2, blocks: [...legacy.blocks, block] };
  expect(readBrandPageConfig(page)).toEqual(page);
  expect(readBrandPageConfig({ ...page, schema_version: 1 })).toBeUndefined();
  const pin = { product_id: 7, x: 0, y: 1 };
  for (const pins of [
    [pin, pin],
    [{ ...pin, x: 1.2 }],
    [{ ...pin, y: undefined }],
    [{ ...pin, product_id: -1 }],
    [1, 2, 3, 4].map((product_id) => ({ ...pin, product_id })),
  ]) {
    expect(
      readBrandPageConfig({
        ...page,
        blocks: [...legacy.blocks, { ...block, look: { ...look, pins } }],
      }),
    ).toBeUndefined();
  }
});
