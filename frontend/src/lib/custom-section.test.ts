import { expect, it } from 'vitest';
import { emptySection, validSection } from './custom-section';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';

it('reads custom sections without write permission and preserves older snapshots', () => {
  const legacy = defaultBrandPage();
  expect(readBrandPageConfig(legacy)).toEqual(legacy);
  const block = {
    id: 'custom',
    type: 'custom-section',
    layout: 'section',
    content: { source: 'custom' },
    custom: emptySection(),
  };
  const config = { ...legacy, schema_version: 2, blocks: [...legacy.blocks, block] };
  expect(readBrandPageConfig(config)).toEqual(config);
  expect(readBrandPageConfig({ ...config, schema_version: 1 })).toBeUndefined();
  expect(
    readBrandPageConfig({ ...config, blocks: [...config.blocks, { ...block, id: 'other' }] }),
  ).toBeUndefined();
});
it('rejects invalid photo references, slots, phone order and unsafe element types', () => {
  const section = emptySection();
  for (const patch of [
    { photo: -1 },
    { phoneOrder: '112' },
    { slots: [] },
    { layout: 'absolute' },
    { parts: [{ kind: 'html', id: 1, value: 'html' }] },
    { parts: [{ kind: 'product', value: '', id: 1 }] },
  ]) {
    expect(validSection({ ...section, ...patch })).toBe(false);
  }
});
