import { useState } from 'react';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { Pagination } from '../storefront/shared';
import type { compositionAttributes } from './Composition';
import { Button, Field, Media, ProductTile } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import css from './local-collection.css?inline';

export const collectionID = import.meta.env.DEV ? 'local:collection' : '';
export type Collection = { heading: string; ids: number[] };
type Props = { value: Collection; products: ProductCard[] };

export function useSelectionProducts(brandID: number, ids: number[]) {
  return useLoad(
    async (signal) => {
      if (!ids.length) return [];
      const page = await api.products(
        new URLSearchParams({ brand_id: String(brandID), product_ids: ids.join(',') }),
        signal,
      );
      return page.items.filter(
        (item) => item.brand_id === brandID && item.status === 'published' && ids.includes(item.id),
      );
    },
    [brandID, ids],
  );
}

type Actions = {
  placePin?: (product: ProductCard, index: number) => void;
  change: (next: Collection) => void;
  remove: () => void;
};
export function SelectionControls({
  brandID,
  value,
  ...actions
}: Actions & { brandID: number; photoPicker?: React.ReactNode; value: Collection }) {
  const [page, setPage] = useState(1);
  const selected = useSelectionProducts(brandID, value.ids);
  const catalog = useLoad(
    (signal) =>
      api.products(
        new URLSearchParams({
          brand_id: String(brandID),
          page: String(page),
          sort: 'newest',
          limit: '30',
        }),
        signal,
      ),
    [brandID, page],
  );
  const choices = catalog.data?.items ?? [];
  const products = [
    ...choices,
    ...(selected.data ?? []).filter((item) => !choices.some((p) => p.id === item.id)),
  ];
  return (
    <>
      {(catalog.error || selected.error) && <p role="alert">{catalog.error || selected.error}</p>}
      {catalog.data && catalog.data.pages > 1 && (
        <Pagination data={catalog.data} onPage={setPage} />
      )}
      {catalog.data?.total === 0 && <p>Пока нет опубликованных товаров.</p>}
      <CollectionControls publishedBlock value={value} products={products} {...actions} />
    </>
  );
}

export function CollectionControls({
  value,
  products,
  change,
  publishedBlock,
  placePin,
  photoPicker,
  remove,
}: Props &
  Actions & {
    publishedBlock?: boolean;
    photoPicker?: React.ReactNode;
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
            if (placePin) {
              const item = products.find((p) => p.id === Number(e.target.value));
              if (item) placePin(item, index);
              return;
            }
            const next = ids.slice();
            next[index] = Number(e.target.value);
            change({ ...value, ids: next });
          }}
        >
          <option value="" disabled>
            Выберите вещь
          </option>
          {id && !products.some((item) => item.id === id) && (
            <option value={id} disabled>
              Товар недоступен
            </option>
          )}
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
      {import.meta.env.DEV && !publishedBlock && <p>Локальный прототип · Только в предпросмотре</p>}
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
            {product ? <Media alt="" src={product.preview_image_url} /> : <span />}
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
      <div className="inspector-remove">
        <Button variant="outline" onClick={remove}>
          {photoPicker ? 'Удалить образ' : 'Удалить подборку'}
        </Button>
      </div>
    </div>
  );
}

export function CollectionPreview({
  value,
  products,
  selected,
  attributes,
  preview = true,
}: Props & {
  selected?: boolean;
  attributes?: ReturnType<typeof compositionAttributes>;
  preview?: boolean;
}) {
  return (
    <section
      {...(attributes ?? {
        'data-block-id': collectionID,
        'data-preview-selected': selected || undefined,
      })}
      className="local-collection container"
    >
      <style>{css}</style>
      {value.heading.trim() && <h2>{value.heading}</h2>}
      {!value.ids.length && <p>Выберите до трёх вещей в свойствах блока.</p>}
      <div>
        {value.ids.map((id) => {
          const product = products.find((item) => item.id === id);
          return product && <ProductTile key={id} product={product} preview={preview} />;
        })}
      </div>
    </section>
  );
}
