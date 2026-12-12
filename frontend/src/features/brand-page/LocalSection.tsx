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
type Kind = keyof typeof labels;
type Part = { id: number; kind: Kind; value: string; productID?: number };
export function starter(after: string, photo?: number) {
  return {
    after,
    photo,
    right: false,
    layout: '70/30',
    overlay: true,
    align: 'Слева',
    space: 'Обычные',
    surface: 'Песок',
    mobile: 'Фото первым',
    parts: [
      { id: 1, kind: 'heading', value: 'Полевые заметки' },
      {
        id: 2,
        kind: 'text',
        value:
          'Сняли осеннюю коллекцию на окраине города. Плотный хлопок, свободный крой и длинные плащи для прогулок у воды.',
      },
      { id: 3, kind: 'button', value: 'Смотреть вещи' },
    ] as Part[],
  };
}
type Section = ReturnType<typeof starter>;

export function SectionControls({
  value,
  change,
  brandID,
  library,
  products,
  index,
  count,
  moveSection,
  remove,
}: {
  value: Section;
  change: (value: Section) => void;
  brandID: number;
  library: number[];
  products: ProductCard[];
  index: number;
  count: number;
  moveSection: (index: number) => void;
  remove: () => void;
}) {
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
  return (
    <div className="studio-inspector local-controls">
      <style>{css}</style>
      <p>Локальный прототип · Только в предпросмотре. При обновлении страницы секция исчезнет.</p>
      <div role="group" aria-label="Позиция секции" className="studio-segments">
        <Button variant="outline" disabled={index === 0} onClick={() => moveSection(index - 1)}>
          Выше
        </Button>
        <Button variant="outline" disabled={index === count} onClick={() => moveSection(index + 1)}>
          Ниже
        </Button>
      </div>
      {setting('layout', 'Макет', ['50/50', '70/30', 'Во всю ширину'])}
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
      {setting('mobile', 'На телефоне', ['Фото первым', 'Текст первым'])}
      <details>
        <summary>Оформление</summary>
        {setting('align', 'Выравнивание', ['Слева', 'По центру', 'Справа'])}
        {setting('space', 'Отступы', ['Компактные', 'Обычные', 'Большие'])}
        {setting('surface', 'Фон', ['Песок', 'Белый', 'Графит'])}
      </details>
      <div className="local-photo-picker">
        <StudioMediaPicker
          libraryOnly
          brandID={brandID}
          library={library}
          current={photo}
          label={photo ? 'Заменить фото' : 'Добавить фото'}
          disabled={false}
          choose={(id) => patch({ photo: id })}
        />
        {photo && (
          <>
            <Button variant="ghost" onClick={() => patch({ photo: undefined })}>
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
          value=""
          onChange={(e) => {
            const kind = e.target.value as Kind;
            patch({
              parts: [
                ...parts,
                {
                  id: Math.max(0, ...parts.map((p) => p.id)) + 1,
                  kind,
                  value: kind === 'button' ? 'Смотреть вещи' : labels[kind],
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
      <Button variant="outline" onClick={remove}>
        Удалить секцию
      </Button>
    </div>
  );
}

export function SectionPreview({
  value,
  brandID,
  products,
  selected,
}: {
  value: Section;
  brandID: number;
  products: ProductCard[];
  selected: boolean;
}) {
  const { photo, layout } = value;
  const parts = value.parts.filter((part) =>
    part.kind === 'product' ? products.some((p) => p.id === part.productID) : part.value.trim(),
  );
  const wide = layout === 'Во всю ширину';
  return (
    <section
      className="local-section"
      data-block-id={sectionID}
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
          authenticated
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
                      <ProductTile product={product} preview />
                    </div>
                  )
                );
              }
            }
          })}
        </div>
      )}
      {!photo && !parts.length && <p>Добавьте фото или текст.</p>}
    </section>
  );
}
