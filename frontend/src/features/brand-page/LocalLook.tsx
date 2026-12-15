import type { Pins } from './LookPins';
import { Link } from 'react-router-dom';
import { money } from '../../lib/format';
import { Media } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import css from './local-look.css?inline';
export const lookID = 'local:look';
export function LookPreview({
  value,
  products,
  selected,
}: {
  value: {
    photo?: number;
    ratio?: string;
    align?: string;
    ids: number[];
    pins?: Pins;
    activePin?: number;
  };
  products: ProductCard[];
  selected: boolean;
}) {
  const items = value.ids.flatMap((id) => products.filter((p) => p.id === id));
  return (
    <section
      className="container local-look"
      data-ratio={value.ratio}
      data-align={value.align}
      data-block-id={lookID}
      data-preview-selected={selected || undefined}
    >
      <style>{css}</style>
      {value.photo ? (
        <>
          <Media
            authenticated
            eager
            className="look-photo"
            src={'/media/assets/' + value.photo + '/content'}
            alt="Фото образа"
          />
          <div className="look-items">
            {items.length ? (
              <>
                <h2>Вещи в образе</h2>
                <ul>
                  {items.map((product, i) => (
                    <li
                      key={product.id}
                      data-look-item={product.id}
                      data-active={value.activePin === product.id}
                    >
                      <Link to={`/products/${product.id}`}>
                        <Media className="look-thumb" src={product.preview_image_url} alt="" />
                        <span data-number={value.pins?.[product.id] ? i + 1 : undefined}>
                          {product.name}
                        </span>
                        <strong>{money(product.price_kopecks)}</strong>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Добавьте хотя бы одну вещь из образа</p>
            )}
          </div>
        </>
      ) : (
        <p>Выберите фото и от одной до трёх вещей.</p>
      )}
    </section>
  );
}
