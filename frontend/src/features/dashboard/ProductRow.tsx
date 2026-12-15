import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Media, Status } from '../../components/ui';
import { api } from '../../lib/api';
import { money } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import { categoryName, type Product } from '../../lib/types';

// The list contract omits colors and sizes. Limit concurrent detail reads while scrolling.
const waiting: Array<() => void> = [];
let running = 0;
async function readDetails(id: number, signal: AbortSignal) {
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    signal.throwIfAborted();
    const colors = await api.colors(id, signal);
    const image = colors.find((color) => color.images.length)?.images[0];
    let total = 0;
    for (const color of colors) {
      signal.throwIfAborted();
      const sizes = await api.variants(id, color.id, signal);
      for (const size of sizes) total += size.stock;
    }
    return { image, total: Number.isSafeInteger(total) ? total : undefined };
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
export function ProductRow({ product }: { product: Product }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const details = useLoad(
    (signal) => (visible ? readDetails(product.id, signal) : Promise.resolve(null)),
    [product.id, visible],
  );
  return (
    <Link
      ref={ref}
      className="product-table__row"
      to={'/studio/brands/' + product.brand_id + '/products/' + product.id}
    >
      <div className="product-name">
        <span className="product-photo">
          {details.data?.image ? <Media authenticated src={details.data.image} alt="" /> : '—'}
        </span>
        <div>
          <strong>{product.name}</strong>
          <small>{categoryName(product.category)}</small>
        </div>
      </div>
      <span className="product-stock" title={details.error || undefined}>
        <small>Доступно </small>
        {details.loading || !visible ? '…' : (details.data?.total ?? 'Нет данных')}
      </span>
      <span className="product-price">{money(product.price_kopecks)}</span>
      <Status value={product.status} />
    </Link>
  );
}
