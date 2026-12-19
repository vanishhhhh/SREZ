import { it, expect } from 'vitest';
import {
  defaultBrandPage,
  readBrandPageConfig,
  phoneBlocks,
  missingPhoneBlocks,
  pageFingerprint,
} from './brand-page';

it('keeps canonical content and a dormant phone order through mode changes', () => {
  const legacy = defaultBrandPage();
  expect(phoneBlocks(legacy)).toBe(legacy.blocks);
  const shared = {
    ...legacy,
    phone_layout: { mode: 'shared' as const, block_ids: ['products', 'hero'] },
  };
  expect(readBrandPageConfig(shared)).toEqual(shared);
  expect(phoneBlocks(shared)).toBe(shared.blocks);
  expect(missingPhoneBlocks(shared)).toEqual([]);
  const separate = {
    ...shared,
    phone_layout: { ...shared.phone_layout, mode: 'separate' as const },
  };
  expect(phoneBlocks(separate)[0]).toBe(legacy.blocks[2]);
  expect(missingPhoneBlocks(separate)).toHaveLength(1);
  expect(pageFingerprint(separate)).not.toBe(pageFingerprint(shared));
  expect(missingPhoneBlocks({ ...separate, schema_version: 3 })).toEqual([]);
});
it('validates references in either mode and accepts an empty draft', () => {
  const page = defaultBrandPage();
  for (const mode of ['shared', 'separate']) {
    const config = (block_ids: unknown) => ({ ...page, phone_layout: { mode, block_ids } });
    expect(readBrandPageConfig(config([]))).toEqual(config([]));
    for (const invalid of [null, undefined, ['missing'], ['hero', 'hero'], [1]])
      expect(readBrandPageConfig(config(invalid))).toBeUndefined();
  }
});
