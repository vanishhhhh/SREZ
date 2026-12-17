import { brandPageBlocks } from '../../lib/brand-page';
import type { BlockType } from '../../lib/brand-page';
import { StudioDialog } from './StudioDialog';

const cards: Record<BlockType, [string, string]> = {
  hero: ['hero', 'Первая фотография или типографическая обложка'],
  story: ['pair', 'История марки из профиля бренда'],
  'custom-section': ['pair', 'Фото, текст, кнопка и карточка товара'],
  'campaign-video': ['image', 'Видео WebM без звука с обложкой'],
  'shop-look': ['pair', 'Фото образа с метками для трёх вещей'],
  collection: ['grid', 'До трёх опубликованных вещей в выбранном порядке'],
  products: ['grid', 'Товары марки и переход к фильтрам'],
  contacts: ['text', 'Сайт, почта и социальные каналы'],
  image: ['hero', 'Один сильный кадр с подписью'],
  'photo-text': ['pair', 'Редакционный текст рядом с фотографией'],
  'horizontal-gallery': ['rail', 'Серия кадров с горизонтальной прокруткой'],
  'vertical-gallery': ['stack', 'Серия кадров друг под другом'],
  'editorial-grid': ['grid', 'Два или три кадра в композиции'],
  text: ['text', 'Редакционный заголовок и текст'],
};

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
        {drop && <DropCards drop={drop} />}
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
        {types.map((type) => (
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
function DropCards({ drop }: { drop: DropOptions }) {
  return (['collection', 'look'] as const).map((variant) => {
    const reason = drop.reason(variant);
    const list = variant === 'collection';
    const title = list ? 'Дроп: вступление + подборка' : 'Дроп: вступление + образ';
    return (
      <button
        type="button"
        className="studio-block-card"
        key={variant}
        aria-label={`Добавить шаблон: ${title}`}
        aria-describedby={`studio-drop-${variant}`}
        disabled={!!reason}
        onClick={() => drop.insert(variant)}
      >
        <BlockDiagram type={list ? 'products' : 'photo-text'} />
        <strong>{title}</strong>
        <small id={`studio-drop-${variant}`}>
          «Своя секция» и {list ? '«Подборка товаров»' : '«Образ с фото»'}. {reason}
        </small>
      </button>
    );
  });
}
