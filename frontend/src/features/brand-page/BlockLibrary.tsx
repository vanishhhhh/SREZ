import { useState } from 'react';
import { Button } from '../../components/ui';
import { brandPageBlocks } from '../../lib/brand-page';
import type { BlockType } from '../../lib/brand-page';
import { StudioDialog } from './StudioDialog';

const cards: Record<BlockType, [string, string]> = {
  hero: ['hero', 'Первая фотография или типографическая обложка'],
  story: ['pair', 'История марки из профиля бренда'],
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
      {import.meta.env.DEV && drop && <DropChoices drop={drop} />}
      <div className="studio-block-library">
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
function DropChoices({ drop }: { drop: DropOptions }) {
  const [choice, setChoice] = useState<DropVariant>('collection');
  const selected = drop.reason(choice) ? (choice === 'collection' ? 'look' : 'collection') : choice;
  return (
    <section aria-label="Шаблоны">
      <div className="studio-dialog__bar">
        <h4>Шаблоны · Дроп</h4>
        <Button disabled={!!drop.reason(selected)} onClick={() => drop.insert(selected)}>
          Вставить дроп
        </Button>
      </div>
      <div className="studio-block-library" style={{ marginBottom: 16 }}>
        {(['collection', 'look'] as const).map((variant) => {
          const reason = drop.reason(variant);
          const list = variant === 'collection';
          const title = list ? 'Вступление + подборка' : 'Вступление + образ';
          return (
            <label
              className="studio-block-card"
              key={variant}
              style={{
                cursor: reason ? 'not-allowed' : 'pointer',
                borderColor: !reason && selected === variant ? 'var(--ink)' : undefined,
              }}
            >
              <BlockDiagram type={list ? 'products' : 'photo-text'} />
              <strong>
                <input
                  type="radio"
                  style={{
                    width: 16,
                    height: 16,
                    minHeight: 0,
                    padding: 0,
                    margin: 0,
                    verticalAlign: 'middle',
                    accentColor: 'var(--ink)',
                  }}
                  name="drop"
                  aria-label={title}
                  aria-describedby={'drop-' + variant}
                  checked={!reason && selected === variant}
                  disabled={!!reason}
                  onChange={() => setChoice(variant)}
                />{' '}
                {title}
              </strong>
              <small id={'drop-' + variant}>
                «Своя секция» и {list ? '«Подборка товаров»' : '«Образ с фото»'}. {reason}
              </small>
            </label>
          );
        })}
      </div>
    </section>
  );
}
