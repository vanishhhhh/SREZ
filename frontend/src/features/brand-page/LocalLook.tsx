import { Media, ProductTile } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import css from './local-look.css?inline';
export const lookID = 'local:look';
export function LookPreview({
  value,
  products,
  selected,
}: {
  value: { photo?: number; ids: number[] };
  products: ProductCard[];
  selected: boolean;
}) {
  const items = value.ids.flatMap((id) => products.filter((p) => p.id === id));
  return (
    <section
      className="container local-look"
      data-block-id={lookID}
      data-preview-selected={selected || undefined}
    >
      <style>{css}</style>
      {value.photo && items.length ? (
        <>
          <Media
            authenticated
            eager
            className="look-photo"
            src={'/media/assets/' + value.photo + '/content'}
            alt="Фото образа"
          />
          <div>
            {items.map((product) => (
              <ProductTile key={product.id} product={product} preview />
            ))}
          </div>
        </>
      ) : (
        <p>Выберите фото и от одной до трёх вещей.</p>
      )}
    </section>
  );
}
