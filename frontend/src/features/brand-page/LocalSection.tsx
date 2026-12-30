import { SurfaceControl } from './SurfaceControl';
import {
  emptySection,
  settings,
  orders,
  type Kind,
  type Slot,
  type Part,
  type Section,
} from '../../lib/custom-section';
import { useEffect, useState } from 'react';
import { useLoad } from '../../lib/hooks';
import { api } from '../../lib/api';
import { Link } from 'react-router-dom';
import { Button, Field, Media, ProductTile } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import { StudioMediaPicker } from './StudioMediaPicker';
import css from './local-section.css?inline';

export const sectionMode = import.meta.env.DEV && import.meta.env.MODE === 'section';
export const sectionID = 'local:section';
const labels = {
  heading: 'Заголовок',
  text: 'Текст',
  button: 'Кнопка',
  product: 'Карточка товара',
};
export function starter(photo?: number): Section {
  const section = emptySection(photo);
  if (import.meta.env.DEV)
    section.parts = [
      { id: 1, kind: 'heading', value: 'Полевые заметки' },
      {
        id: 2,
        kind: 'text',
        value:
          'Сняли осеннюю коллекцию на окраине города. Плотный хлопок, свободный крой и длинные плащи для прогулок у воды.',
      },
      { id: 3, kind: 'button', value: 'Смотреть вещи' },
    ];
  return section;
}

export function SectionControls({
  blockSurface,
  value,
  change,
  brandID,
  library,
  products,
  index,
  count,
  moveSection,
  upload,
  movePhoto,
  remove,
}: {
  blockSurface?: import('../../lib/brand-surface').Surface;
  value: Section;
  change: (value: Section) => void;
  brandID: number;
  library: number[];
  products: ProductCard[];
  index: number;
  count: number;
  upload?: { onStart: () => null | (() => void); onUpload: (id: number) => void };
  movePhoto?: (from: number, to: number) => void;
  moveSection: (index: number) => void;
  remove: () => void;
}) {
  const picker = upload
    ? { ...upload, uploadLabel: 'Загрузить фото секции' }
    : { libraryOnly: true as const };
  const photos = value.slots.filter((s) => s.image && s.photo);
  const { parts, photo } = value;
  function patch(update: Partial<Section>) {
    change({ ...value, ...update });
  }
  function setting(
    key: 'layout' | 'align' | 'space' | 'surface' | 'mobile',
    label: string,
    choices: string[],
  ) {
    return (
      <Field label={label}>
        <select value={value[key]} onChange={(e) => patch({ [key]: e.target.value })}>
          {choices.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
    );
  }
  function move(index: number, by: number) {
    const next = [...parts];
    next.splice(index + by, 0, ...next.splice(index, 1));
    patch({ parts: next });
  }
  const common = (
    <>
      <style>{css}</style>
      {sectionMode && (
        <p>Локальный прототип · Только в предпросмотре. При обновлении страницы секция исчезнет.</p>
      )}
      {setting('layout', 'Макет', settings.layout)}
    </>
  );
  const removeButton = (
    <>
      <div className="inspector-position">
        <div role="group" aria-label="Позиция секции" className="studio-segments">
          <Button variant="outline" disabled={index === 0} onClick={() => moveSection(index - 1)}>
            Выше
          </Button>
          <Button
            variant="outline"
            disabled={index === count}
            onClick={() => moveSection(index + 1)}
          >
            Ниже
          </Button>
        </div>
      </div>
      <div className="inspector-remove">
        <Button variant="outline" onClick={remove}>
          Удалить секцию
        </Button>
      </div>
    </>
  );
  if (value.layout === 'Три колонки')
    return (
      <div className="studio-inspector local-controls">
        {common}
        <Field label="Порядок на телефоне">
          <select value={value.phoneOrder} onChange={(e) => patch({ phoneOrder: e.target.value })}>
            {orders.map((order) => (
              <option key={order} value={order}>
                {order.split('').join(' → ')}
              </option>
            ))}
          </select>
        </Field>
        {value.slots.map((slot) => {
          const update = (changes: Partial<Slot>) =>
            patch({
              slots: value.slots.map((item) => (item === slot ? { ...slot, ...changes } : item)),
            });
          return (
            <div className="local-column-editor" key={slot.id}>
              <Field label={'Колонка ' + slot.id}>
                <select
                  value={slot.image ? 'Фото' : 'Текст'}
                  onChange={(e) => update({ image: e.target.value === 'Фото' })}
                >
                  <option>Текст</option>
                  <option>Фото</option>
                </select>
              </Field>
              {slot.image ? (
                <div className="local-photo-picker">
                  <StudioMediaPicker
                    {...picker}
                    brandID={brandID}
                    library={library}
                    current={slot.photo}
                    label={'Фото колонки ' + slot.id}
                    disabled={false}
                    choose={(photo) => update({ photo })}
                  />
                  {slot.photo && (
                    <SurfaceControl
                      photo
                      inherited={blockSurface}
                      label={'Стиль фото ' + slot.id}
                      value={slot.photo_surface}
                      change={(photo_surface) => update({ photo_surface })}
                    />
                  )}
                  {movePhoto && slot.photo && photos.length > 1 && (
                    <div>
                      {[-1, 1].map((by) => {
                        const i = photos.indexOf(slot);
                        return (
                          <button
                            type="button"
                            key={by}
                            disabled={!photos[i + by]}
                            aria-label={
                              'Переместить фото ' + (i + 1) + (by < 0 ? ' назад' : ' вперёд')
                            }
                            onClick={() => movePhoto(i, i + by)}
                          >
                            {by < 0 ? '↑' : '↓'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {slot.photo && (
                    <Button
                      variant="ghost"
                      onClick={() => update({ photo: undefined, photo_surface: undefined })}
                    >
                      Убрать фото
                    </Button>
                  )}
                </div>
              ) : (
                <Field label={'Текст колонки ' + slot.id}>
                  <textarea
                    rows={3}
                    maxLength={240}
                    value={slot.text}
                    onChange={(e) => update({ text: e.target.value })}
                  />
                </Field>
              )}
            </div>
          );
        })}
        {removeButton}
      </div>
    );
  return (
    <div className="studio-inspector local-controls">
      {common}
      <h4 className="studio-setting-title">Фото секции</h4>
      <div className="local-photo-picker">
        {photo && (
          <SurfaceControl
            photo
            inherited={blockSurface}
            label="Стиль фото"
            value={value.photo_surface}
            change={(photo_surface) => patch({ photo_surface })}
          />
        )}
        <StudioMediaPicker
          {...picker}
          brandID={brandID}
          library={library}
          current={photo}
          label={photo ? 'Заменить фото' : 'Выбрать фото'}
          disabled={false}
          choose={(id) => patch({ photo: id })}
        />
        {photo && (
          <>
            <Button
              variant="ghost"
              onClick={() => patch({ photo: undefined, photo_surface: undefined })}
            >
              Убрать фото
            </Button>
            {value.layout !== 'Во всю ширину' && (
              <Button variant="ghost" onClick={() => patch({ right: !value.right })}>
                {value.right ? 'Перенести фото влево' : 'Перенести фото вправо'}
              </Button>
            )}
          </>
        )}
      </div>
      {value.layout === 'Во всю ширину' && photo && (
        <label>
          <input
            type="checkbox"
            checked={value.overlay}
            onChange={(e) => patch({ overlay: e.target.checked })}
          />{' '}
          Текст поверх фото
        </label>
      )}
      {setting('mobile', 'На телефоне', settings.mobile)}
      {parts.map((part, index) => {
        const name = labels[part.kind];
        const update = (changes: Partial<Part>) =>
          patch({ parts: parts.map((p) => (p === part ? { ...part, ...changes } : p)) });
        return (
          <div className="local-part" key={part.id}>
            <div>
              <strong>{name}</strong>
              <button
                type="button"
                aria-label={name + ' выше'}
                disabled={!index}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={name + ' ниже'}
                disabled={index === parts.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={'Удалить: ' + name}
                onClick={() => patch({ parts: parts.filter((p) => p !== part) })}
              >
                ×
              </button>
            </div>
            {part.kind === 'product' ? (
              <Field label="Вещь бренда">
                <select
                  value={part.productID}
                  onChange={(e) => update({ productID: Number(e.target.value) })}
                >
                  {!products.some((p) => p.id === part.productID) && (
                    <option value={part.productID} disabled>
                      Товар недоступен
                    </option>
                  )}
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <div className="field">
                {part.kind === 'text' ? (
                  <textarea
                    rows={4}
                    aria-label={name}
                    maxLength={500}
                    value={part.value}
                    onChange={(e) => update({ value: e.target.value })}
                  />
                ) : (
                  <input
                    aria-label={name}
                    maxLength={part.kind === 'button' ? 40 : 90}
                    value={part.value}
                    onChange={(e) => update({ value: e.target.value })}
                  />
                )}
              </div>
            )}
            {part.kind === 'button' && <small>Переход в каталог бренда</small>}
          </div>
        );
      })}
      <Field label="Добавить элемент">
        <select
          disabled={parts.length >= 12}
          value=""
          onChange={(e) => {
            const kind = e.target.value as Kind;
            patch({
              parts: [
                ...parts,
                {
                  id: Math.max(0, ...parts.map((p) => p.id)) + 1,
                  kind,
                  value:
                    kind === 'product' ? '' : kind === 'button' ? 'Смотреть вещи' : labels[kind],
                  productID: kind === 'product' ? products[0].id : undefined,
                },
              ],
            });
          }}
        >
          <option value="" disabled>
            Выберите элемент
          </option>
          {(Object.keys(labels) as Kind[]).map((k) => (
            <option key={k} value={k} disabled={k === 'product' && !products.length}>
              {labels[k]}
            </option>
          ))}
        </select>
      </Field>
      <details>
        <summary>Оформление</summary>
        {setting('align', 'Выравнивание', settings.align)}
        {setting('space', 'Отступы', settings.space)}
        {setting('surface', 'Фон', settings.surface)}
      </details>
      {removeButton}
    </div>
  );
}

export function SectionPreview({
  surface,
  device,
  value,
  brandID,
  products,
  selected,
  blockID = sectionID,
  preview = true,
}: {
  surface?: import('../../lib/brand-surface').Surface;
  value: Section;
  brandID: number;
  products: ProductCard[];
  device: 'desktop' | 'mobile';
  selected: boolean;
  blockID?: string;
  preview?: boolean;
}) {
  const { photo, layout } = value;
  const photos = value.slots.filter((s) => s.image && s.photo);
  if (
    !preview &&
    layout === 'Три колонки' &&
    !value.slots.some((slot) => (slot.image ? slot.photo : slot.text.trim()))
  )
    return null;
  if (layout === 'Три колонки')
    return (
      <section
        className="local-columns"
        data-block-surface={surface}
        data-block-id={blockID}
        data-brand-block={blockID === sectionID ? undefined : 'custom-section'}
        data-preview-selected={selected || undefined}
      >
        <style>{css}</style>
        {(device === 'mobile'
          ? [...value.slots].sort(
              (a, b) =>
                value.phoneOrder.indexOf(String(a.id)) - value.phoneOrder.indexOf(String(b.id)),
            )
          : value.slots
        ).map((slot) => (
          <div
            key={slot.id}
            data-slot={slot.id}
            data-photo-surface={slot.image ? (slot.photo_surface ?? surface) : undefined}
            data-section-photo={preview && photos.includes(slot) ? photos.indexOf(slot) : undefined}
          >
            {slot.image && slot.photo ? (
              <Media
                authenticated={preview}
                eager
                src={'/media/assets/' + slot.photo + '/content'}
                alt=""
              />
            ) : !slot.image && slot.text.trim() ? (
              <p>{slot.text}</p>
            ) : (
              preview && <p>Колонка {slot.id} · Добавьте фото или текст</p>
            )}
          </div>
        ))}
      </section>
    );
  const parts = value.parts.filter((part) =>
    part.kind === 'product' ? products.some((p) => p.id === part.productID) : part.value.trim(),
  );
  if (!preview && !photo && !parts.length) return null;
  const wide = layout === 'Во всю ширину';
  return (
    <section
      className="local-section"
      data-block-surface={surface}
      data-photo-surface={value.photo_surface ?? surface}
      data-block-id={blockID}
      data-brand-block={blockID === sectionID ? undefined : 'custom-section'}
      data-preview-selected={selected || undefined}
      data-layout={wide ? 'wide' : layout}
      data-right={value.right}
      data-first={value.mobile === 'Текст первым'}
      data-space={value.space}
      data-align={value.align}
      data-surface={value.surface}
      data-overlay={!!photo && wide && value.overlay}
    >
      <style>{css}</style>
      {photo && (
        <Media
          className="local-picture"
          authenticated={preview}
          eager
          src={'/media/assets/' + photo + '/content'}
          alt=""
        />
      )}
      {parts.length > 0 && (
        <div className="local-copy">
          {parts.map((part) => {
            const text = part.value.trim();
            switch (part.kind) {
              case 'heading':
                return text && <h2 key={part.id}>{text}</h2>;
              case 'text':
                return text && <p key={part.id}>{text}</p>;
              case 'button':
                return (
                  text && (
                    <Link key={part.id} to={'/catalog?brand_id=' + brandID}>
                      {text}
                    </Link>
                  )
                );
              case 'product': {
                const product = products.find((p) => p.id === part.productID);
                return (
                  product && (
                    <div className="local-product" key={part.id}>
                      <ProductTile product={product} preview={preview} />
                    </div>
                  )
                );
              }
            }
          })}
        </div>
      )}
      {preview && !photo && !parts.length && <p>Добавьте фото или текст.</p>}
    </section>
  );
}

export function CustomSectionView({
  surface,
  value,
  brandID,
  id,
  preview,
  selected,
}: {
  surface?: import('../../lib/brand-surface').Surface;
  value: Section;
  brandID: number;
  id: string;
  preview?: 'desktop' | 'mobile';
  selected: boolean;
}) {
  const [mobile, setMobile] = useState(() => matchMedia('(max-width:760px)').matches);
  useEffect(() => {
    if (preview) return;
    const query = matchMedia('(max-width:760px)');
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [preview]);
  const ids =
    value.layout === 'Три колонки'
      ? []
      : value.parts.flatMap((p) => (p.productID ? [p.productID] : []));
  const cards = useLoad((signal) => sectionProducts(brandID, signal, ids), [brandID, ids]);
  return (
    <SectionPreview
      surface={surface}
      value={value}
      brandID={brandID}
      blockID={id}
      device={preview ?? (mobile ? 'mobile' : 'desktop')}
      products={cards.data ?? []}
      preview={!!preview}
      selected={selected}
    />
  );
}

// The editor picker still needs the entire brand catalog.
export async function sectionProducts(brandID: number, signal: AbortSignal, ids?: number[]) {
  if (ids) {
    const unique = [...new Set(ids)];
    const cards = new Map<number, ProductCard>();
    // ValidSelectionIDs accepts up to three distinct IDs per request.
    for (let i = 0; i < unique.length; i += 3) {
      const batch = unique.slice(i, i + 3);
      const result = await api.products(
        new URLSearchParams({ brand_id: String(brandID), product_ids: batch.join(',') }),
        signal,
      );
      for (const item of result.items) {
        if (item.brand_id === brandID && item.status === 'published' && batch.includes(item.id))
          cards.set(item.id, item);
      }
    }
    return unique.flatMap((id) => cards.get(id) ?? []);
  }
  const found: ProductCard[] = [];
  for (let page = 1; ; page++) {
    const result = await api.products(
      new URLSearchParams({
        brand_id: String(brandID),
        page: String(page),
        limit: '100',
        sort: 'newest',
      }),
      signal,
    );
    found.push(
      ...result.items.filter((item) => item.brand_id === brandID && item.status === 'published'),
    );
    if (page >= result.pages) return found;
  }
}
