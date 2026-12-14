import { useState } from 'react';
import { Button } from '../../components/ui';
import { Reviews } from '../reviews/Reviews';
import type { Order } from './types';

export function OrderReviewLink({
  status,
  productId,
  productName,
}: {
  status: Order['status'];
  productId: number;
  productName: string;
}) {
  const [open, setOpen] = useState(false);
  if (status !== 'paid' || !Number.isSafeInteger(productId) || productId < 1) return null;
  return (
    <div className="order-line-review">
      <Button
        variant="outline"
        aria-expanded={open}
        aria-label={`${open ? 'Закрыть отзыв о товаре' : 'Оставить отзыв о товаре'} ${productName}`}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Закрыть отзыв' : 'Оставить отзыв'}
      </Button>
      {open && <Reviews productId={productId} inline />}
    </div>
  );
}
