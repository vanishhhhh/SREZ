import { brandPageBlocks } from '../../lib/brand-page';
import type { BlockType } from '../../lib/brand-page';
import { StudioDialog } from './StudioDialog';

const cards: Record<BlockType, [string, string]> = {
  hero: ['hero', 'Фото или заголовок'],
  story: ['pair', 'История из профиля'],
  'custom-section': ['pair', 'Фото, текст и товары'],
  'campaign-video': ['image', 'WebM без звука'],
  'shop-look': ['pair', 'Фото с метками вещей'],
  collection: ['grid', 'До трёх вещей'],
  products: ['grid', 'Весь ассортимент'],
  contacts: ['text', 'Сайт, почта и соцсети'],
  image: ['hero', 'Кадр с подписью'],
  'photo-text': ['pair', 'Текст рядом с фото'],
  'horizontal-gallery': ['rail', 'Горизонтальная'],
  'vertical-gallery': ['stack', 'Вертикальная'],
  'editorial-grid': ['grid', 'Редакционная сетка'],
  text: ['text', 'Заголовок и абзац'],
};

const galleries: BlockType[] = ['horizontal-gallery', 'vertical-gallery', 'editorial-grid'];

export function BlockDiagram({ type }: { type: BlockType }) {
  return (
    <span className="studio-block-diagram" data-diagram={cards[type][0]} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

export function BlockLibrary({
  drop,
  addVideo,
  addLook,
  addCollection,
  addSection,
  types,
  selected,
  positions,
  position,
  setPosition,
  add,
  close,
}: {
  drop?: DropOptions;
  addVideo?: () => void;
  addLook?: () => void;
  addCollection?: () => void;
  addSection?: () => void;
  types: BlockType[];
  selected?: string;
  positions: { id: string; label: string }[];
  position: string;
  setPosition: (position: string) => void;
  add: (type: BlockType) => void;
  close: () => void;
}) {
  const availableGalleries = galleries.filter((type) => types.includes(type));
  return (
    <StudioDialog title="Библиотека блоков" close={close}>
      <label className="field">
        <span className="field__label">Вставить</span>
        <select value={position} onChange={(event) => setPosition(event.currentTarget.value)}>
          <option value="start">В начало страницы</option>
          {positions.map(({ id, label }, index) => (
            <option key={id} value={id}>
              После {index + 1}. {label}
              {id === selected ? ' · выбран' : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="studio-block-library">
        {drop && <DropCard drop={drop} />}
        {availableGalleries.length > 0 && (
          <div
            className="studio-block-card studio-block-variants"
            role="group"
            aria-label="Галерея"
          >
            <BlockDiagram type="horizontal-gallery" />
            <strong>Галерея</strong>
            {availableGalleries.map((type) => (
              <button
                type="button"
                key={type}
                aria-label={`Добавить: ${brandPageBlocks[type].label}`}
                onClick={() => add(type)}
              >
                {cards[type][1]}
              </button>
            ))}
          </div>
        )}
        {import.meta.env.DEV && addSection && (
          <button
            type="button"
            className="studio-block-card"
            aria-label="Добавить: Своя секция"
            onClick={addSection}
          >
            <BlockDiagram type="photo-text" />
            <strong>Своя секция</strong>
            <small>Локальный прототип</small>
          </button>
        )}
        {import.meta.env.DEV && addCollection && (
          <button
            type="button"
            className="studio-block-card"
            aria-label="Добавить: Подборка товаров"
            onClick={addCollection}
          >
            <BlockDiagram type="products" />
            <strong>Подборка товаров</strong>
            <small>Локальный прототип</small>
          </button>
        )}
        {import.meta.env.DEV && addLook && (
          <button
            type="button"
            className="studio-block-card"
            aria-label="Добавить: Образ с фото"
            onClick={addLook}
          >
            <BlockDiagram type="photo-text" />
            <strong>Образ с фото</strong>
            <small>Локальный прототип</small>
          </button>
        )}
        {import.meta.env.DEV && addVideo && (
          <button
            type="button"
            className="studio-block-card"
            aria-label="Добавить: Видео кампании"
            onClick={addVideo}
          >
            <BlockDiagram type="image" />
            <strong>Видео кампании</strong>
            <small>Локальный прототип</small>
          </button>
        )}
        {types
          .filter((type) => !galleries.includes(type))
          .map((type) => (
            <button
              type="button"
              key={type}
              className="studio-block-card"
              aria-label={`Добавить: ${brandPageBlocks[type].label}`}
              onClick={() => add(type)}
            >
              <BlockDiagram type={type} />
              <strong>{brandPageBlocks[type].label}</strong>
              <small>{cards[type][1]}</small>
            </button>
          ))}
      </div>
    </StudioDialog>
  );
}

export type DropVariant = 'collection' | 'look';
type DropOptions = {
  reason: (variant: DropVariant) => string;
  insert: (variant: DropVariant) => void;
};
function DropCard({ drop }: { drop: DropOptions }) {
  return (
    <div className="studio-block-card studio-block-variants" role="group" aria-label="Дроп">
      <BlockDiagram type="photo-text" />
      <strong>Дроп</strong>
      <small>«Своя секция» и ещё один блок</small>
      {(['collection', 'look'] as const).map((variant) => {
        const reason = drop.reason(variant);
        const list = variant === 'collection';
        return (
          <div key={variant}>
            <button
              type="button"
              aria-label={`Добавить шаблон: Дроп: вступление + ${list ? 'подборка' : 'образ'}`}
              aria-describedby={reason ? `studio-drop-${variant}` : undefined}
              disabled={!!reason}
              onClick={() => drop.insert(variant)}
            >
              {list ? 'С подборкой' : 'С образом'}
            </button>
            {reason && <small id={`studio-drop-${variant}`}>{reason}</small>}
          </div>
        );
      })}
    </div>
  );
}
