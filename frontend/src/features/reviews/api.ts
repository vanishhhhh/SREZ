import { session } from '../../lib/client';

export interface Review {
  id: number;
  product_id: number;
  rating: number;
  text: string;
  author: { id: number; display_name: string };
  created_at: string;
  updated_at: string;
}
export interface ReviewPage {
  reviews: Review[];
  average_rating: number;
  review_count: number;
  rating_distribution: Record<string, number>;
  page: number;
  limit: number;
}
export interface MyReview {
  review: Review | null;
  can_review: boolean;
}
export type ReviewSort = 'newest' | 'oldest' | 'rating_high' | 'rating_low';
const path = (product: number) => `/products/${product}/reviews`;
export const reviewsApi = {
  list: (product: number, page: number, sort: ReviewSort, signal: AbortSignal) =>
    session.request<ReviewPage>(
      `${path(product)}?${new URLSearchParams({ page: String(page), limit: '10', sort })}`,
      { signal },
    ),
  mine: (product: number, signal: AbortSignal) =>
    session.request<MyReview>(`${path(product)}/me`, { auth: true, signal }),
  save: (product: number, existing: boolean, rating: number, text: string) =>
    session.request<Review>(`${path(product)}${existing ? '/me' : ''}`, {
      method: existing ? 'PUT' : 'POST',
      auth: true,
      body: { rating, text },
    }),
  remove: (product: number) =>
    session.request<void>(`${path(product)}/me`, { method: 'DELETE', auth: true }),
};
export const validReviewText = (text: string) => {
  const length = Array.from(text.trim()).length;
  return length >= 1 && length <= 2000;
};

export const showReviewPagination = (page: number, count: number, limit: number) =>
  page > 1 || count > limit;
