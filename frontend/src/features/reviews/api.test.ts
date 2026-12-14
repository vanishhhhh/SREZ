import { describe, expect, it, vi, afterEach } from 'vitest';
import { session } from '../../lib/client';
import { reviewsApi, showReviewPagination, validReviewText } from './api';
afterEach(() => vi.restoreAllMocks());
describe('review requests', () => {
  it('sends sort and pagination to the public endpoint', async () => {
    const request = vi.spyOn(session, 'request').mockResolvedValue({});
    const signal = new AbortController().signal;
    await reviewsApi.list(7, 2, 'rating_high', signal);
    expect(request).toHaveBeenCalledWith('/products/7/reviews?page=2&limit=10&sort=rating_high', {
      signal,
    });
  });
  it('uses the authenticated own-review endpoint for changes', async () => {
    const request = vi.spyOn(session, 'request').mockResolvedValue({});
    await reviewsApi.save(7, false, 5, 'Текст');
    expect(request).toHaveBeenLastCalledWith('/products/7/reviews', {
      method: 'POST',
      auth: true,
      body: { rating: 5, text: 'Текст' },
    });
    await reviewsApi.save(7, true, 4, 'Правка');
    expect(request).toHaveBeenLastCalledWith('/products/7/reviews/me', {
      method: 'PUT',
      auth: true,
      body: { rating: 4, text: 'Правка' },
    });
    await reviewsApi.remove(7);
    expect(request).toHaveBeenLastCalledWith('/products/7/reviews/me', {
      method: 'DELETE',
      auth: true,
    });
  });
  it('counts Unicode characters and rejects blank or oversized text', () => {
    expect(validReviewText('  ')).toBe(false);
    expect(validReviewText('😀'.repeat(2000))).toBe(true);
    expect(validReviewText('😀'.repeat(2001))).toBe(false);
  });
});

it('keeps the previous page control available after concurrent deletion', () => {
  expect(showReviewPagination(2, 9, 10)).toBe(true);
  expect(showReviewPagination(1, 9, 10)).toBe(false);
  expect(showReviewPagination(1, 11, 10)).toBe(true);
});
