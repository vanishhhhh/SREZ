import {
  brandPageBlocks,
  type BlockType,
  type BrandPageConfig,
  type BrandPageBlock,
} from '../../lib/brand-page';
import { emptySection } from '../../lib/custom-section';
import type { DropVariant } from './BlockLibrary';

type Options = {
  variant: DropVariant;
  config: BrandPageConfig;
  addable: BlockType[];
  insertIndex: number;
  library: number[];
  productIDs: number[];
  blocked: string;
};

// Use the same eligible block list as individual insertions. Allocate IDs only on click.
export function planDrop({
  variant,
  config,
  addable,
  insertIndex,
  library,
  productIDs,
  blocked,
}: Options): { reason: string; create?: () => BrandPageConfig } {
  const second = variant === 'look' ? 'shop-look' : 'collection';
  const pair = ['custom-section', second] as const;
  if (config.blocks.length + pair.length > 20)
    return { reason: 'Нужны два свободных места. На странице может быть до 20 блоков.' };
  for (const type of pair) {
    const label = brandPageBlocks[type].label;
    if (config.blocks.some((block) => block.type === type))
      return { reason: 'На странице уже есть «' + label + '».' };
    if (!addable.includes(type)) return { reason: 'Добавление блока «' + label + '» отключено.' };
  }
  if (blocked) return { reason: blocked };
  if (!library.length || (variant === 'look' && library.length < 2))
    return {
      reason:
        variant === 'look' ? 'Нужны два фото в медиабиблиотеке.' : 'Нужно фото в медиабиблиотеке.',
    };
  if (!productIDs.length) return { reason: 'Нужен опубликованный товар бренда.' };

  return {
    reason: '',
    create() {
      const [intro, feature] = pair.map((type): BrandPageBlock => ({
        id: 'b-' + crypto.randomUUID(),
        type,
        layout: brandPageBlocks[type].layouts[0],
        content: { source: brandPageBlocks[type].source },
      }));
      intro.custom = dropIntro(library[0]);
      if (variant === 'collection') {
        feature.content.title = 'Вещи дропа';
        feature.content.product_ids = productIDs.slice(0, 3);
      } else {
        feature.look = {
          photo: library[1],
          ratio: '4:5',
          align: 'center',
          pins: [{ product_id: productIDs[0], x: 0.5, y: 0.5 }],
        };
      }
      const blocks = config.blocks.slice();
      blocks.splice(insertIndex, 0, intro, feature);
      return {
        ...config,
        blocks,
        schema_version: config.schema_version === 1 ? 2 : config.schema_version,
      };
    },
  };
}

export function dropIntro(photo: number) {
  const section = emptySection(photo);
  section.parts = [
    { id: 1, kind: 'heading', value: 'Новый дроп' },
    { id: 2, kind: 'text', value: 'Верхняя одежда для прохладных дней.' },
  ];
  return section;
}
