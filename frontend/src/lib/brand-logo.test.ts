import { expect, test } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from './brand-page';
import { resolveLogoFrame, validLogoIdentity } from './brand-visual-composition';

test('validates V5 logo tokens and preserves inactive text settings', () => {
  const logo = {
    mode: 'image',
    frame: { shape: 'wide' },
    text: { value: 'Север Atelier', font: 'serif' },
  };
  expect(validLogoIdentity(logo)).toBe(true);
  for (const invalid of [
    { mode: 'text', media_id: 7 },
    { mode: 'text', text: { font: 'url(example.test)' } },
    { mode: 'text', text: { value: 'Я'.repeat(81) } },
    { mode: 'text', text: { value: 'A\nB' } },
    { mode: 'image', text: { color: 'red' } },
  ])
    expect(validLogoIdentity(invalid)).toBe(false);
  const legacy = defaultBrandPage();
  const blocks = legacy.blocks.slice(1);
  expect(readBrandPageConfig({ ...legacy, blocks, schema_version: 4, logo })).toBeUndefined();
  expect(readBrandPageConfig({ ...legacy, blocks, schema_version: 5, logo })?.logo).toEqual(logo);
});

test('local frame overrides only specified fields', () => {
  expect(
    resolveLogoFrame(
      { mode: 'text', frame: { shape: 'circle', size: 'large', background: '#dddddd' } },
      { shape: 'native', size: undefined, background: 'transparent' },
    ),
  ).toEqual({ shape: 'native', size: 'large', background: 'transparent' });
});
