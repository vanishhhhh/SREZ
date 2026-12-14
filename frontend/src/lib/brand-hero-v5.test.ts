import { expect, test } from 'vitest';
import { validCampaign } from './brand-visual-identity';

test('V5 Hero accepts zero as a mobile override without expanding the V4 contract', () => {
  const campaign = {
    heading: 'brand',
    desktop_media_id: 1,
    overlay: 50,
    direction: { cta: 'Каталог', mobile: { overlay: 0, font: 'mono' } },
  };
  expect(validCampaign('full-width', campaign, true)).toBe(true);
  expect(validCampaign('full-width', campaign)).toBe(false);
  expect(
    validCampaign(
      'full-width',
      { ...campaign, direction: { cta: 'Каталог', url: '/other' } },
      true,
    ),
  ).toBe(false);
  expect(
    validCampaign('full-width', { ...campaign, direction: { mobile: { overlay: 81 } } }, true),
  ).toBe(false);
  expect(
    validCampaign(
      'typographic',
      { heading: 'brand', direction: { desktop: { overlay_color: '#abcdef' } } },
      true,
    ),
  ).toBe(false);
});
