import { Button, Field, Media, ProductTile } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import css from './local-collection.css?inline';

export const collectionID = 'local:collection';
export type Collection = { heading: string; ids: number[] };
type Props = { value: Collection; products: ProductCard[] };

export function CollectionControls({
  value,
  products,
  change,
  photoPicker,
  remove,
}: Props & {
  photoPicker?: React.ReactNode;
  change: (next: Collection) => void;
  remove: () => void;
}) {
  const { ids } = value;
  function move(i: number, by: number) {
    const next = ids.slice();
    next.splice(i + by, 0, ...next.splice(i, 1));
    change({ ...value, ids: next });
  }
  function picker(index: number) {
    const id = ids[index];
    return (
      <Field label={id ? 'Товар ' + (index + 1) : 'Добавить товар'}>
        <select
          value={id ?? ''}
          onChange={(e) => {
            const next = ids.slice();
            next[index] = Number(e.target.value);
            change({ ...value, ids: next });
          }}
        >
          <option value="" disabled>
            Выберите вещь
          </option>
          {products.map((product) => (
            <option
              key={product.id}
              value={product.id}
              disabled={id !== product.id && ids.includes(product.id)}
            >
              {product.name}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  return (
    <div className="studio-inspector local-curation">
      <style>{css}</style>
      <p>Локальный прототип · Только в предпросмотре</p>
      {photoPicker ?? (
        <Field label="Заголовок подборки">
          <input
            value={value.heading}
            maxLength={90}
            onChange={(e) => change({ ...value, heading: e.target.value })}
          />
        </Field>
      )}
      <strong aria-live="polite">
        {photoPicker ? 'В образе' : 'В подборке'} {ids.length} из 3
      </strong>
      {ids.map((id, i) => {
        const product = products.find((p) => p.id === id);
        return (
          <div className="local-pick" key={id}>
            {product && <Media alt="" src={product.preview_image_url} />}
            {picker(i)}
            <div>
              <button
                type="button"
                aria-label={'Товар ' + (i + 1) + ' выше'}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={'Товар ' + (i + 1) + ' ниже'}
                disabled={i === ids.length - 1}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={'Убрать товар ' + (i + 1)}
                onClick={() => change({ ...value, ids: ids.filter((item) => item !== id) })}
              >
                Убрать
              </button>
            </div>
          </div>
        );
      })}
      {ids.length < 3 && picker(ids.length)}
      <Button variant="outline" onClick={remove}>
        {photoPicker ? 'Удалить образ' : 'Удалить подборку'}
      </Button>
    </div>
  );
}

export function CollectionPreview({ value, products, selected }: Props & { selected: boolean }) {
  return (
    <section
      data-block-id={collectionID}
      data-preview-selected={selected || undefined}
      className="local-collection container"
    >
      <style>{css}</style>
      {value.heading.trim() && <h2>{value.heading}</h2>}
      {!value.ids.length && <p>Выберите до трёх вещей в свойствах блока.</p>}
      <div>
        {value.ids.map((id) => {
          const product = products.find((item) => item.id === id);
          return product && <ProductTile key={id} product={product} preview />;
        })}
      </div>
    </section>
  );
}
