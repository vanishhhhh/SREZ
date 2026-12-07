import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { OrderReviewLink } from './OrderReviewLink';
import type { Order } from './types';

const render = (status: Order['status'], productId = 42) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <OrderReviewLink status={status} productId={productId} productName="Пальто" />
    </MemoryRouter>,
  );
describe('review link in order', () => {
  it('offers a form inside each paid order item', () => {
    const html = render('paid');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Оставить отзыв о товаре Пальто');
  });
  it('does not imply an unpaid, cancelled or expired order is eligible', () => {
    for (const status of ['unpaid', 'cancelled', 'expired'] as const)
      expect(render(status)).toBe('');
    expect(render('paid', 0)).toBe('');
  });
});
