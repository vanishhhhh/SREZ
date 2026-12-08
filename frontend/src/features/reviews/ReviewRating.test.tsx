import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isRatingStarFilled, ReviewRating } from './Reviews';

describe('review rating', () => {
  it('starts with five unfilled, accessible radio stars', () => {
    const html = renderToStaticMarkup(<ReviewRating rating={0} onChange={() => {}} />);
    expect(html.match(/type="radio"/g) || []).toHaveLength(5);
    expect(html).not.toContain('reviews__star--selected');
    expect(html).not.toContain('checked');
    expect(html).toContain('1 из 5');
    expect(html).toContain('5 из 5');
  });
  it('fills only stars through the selected rating', () => {
    const html = renderToStaticMarkup(<ReviewRating rating={3} onChange={() => {}} />);
    expect(html.match(/reviews__star--selected/g) || []).toHaveLength(3);
    expect(html.match(/checked/g) || []).toHaveLength(1);
  });
});

it('previews the hovered value without changing the saved selection', () => {
  expect([1, 2, 3, 4, 5].filter((star) => isRatingStarFilled(star, 4, 2))).toEqual([1, 2]);
  expect([1, 2, 3, 4, 5].filter((star) => isRatingStarFilled(star, 4, null))).toEqual([1, 2, 3, 4]);
  expect(isRatingStarFilled(1, 0, null)).toBe(false);
});
