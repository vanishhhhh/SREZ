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
  blocked: string;
};

// Use the same eligible block list as individual insertions. Allocate IDs only on click.
export function planDrop({ variant, config, addable, insertIndex, blocked }: Options): {
  reason: string;
  create?: () => BrandPageConfig;
} {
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
  return {
    reason: '',
    create() {
      const [intro, feature] = pair.map((type): BrandPageBlock => ({
        id: 'b-' + crypto.randomUUID(),
        type,
        layout: brandPageBlocks[type].layouts[0],
        content: { source: brandPageBlocks[type].source },
      }));
      intro.custom = dropIntro();
      if (variant === 'collection') {
        feature.content.title = 'Вещи дропа';
      } else {
        feature.look = {
          ratio: '4:5',
          align: 'center',
          pins: [],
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

export function dropIntro(photo?: number) {
  const section = emptySection(photo);
  section.parts = [
    { id: 1, kind: 'heading', value: 'Новый дроп' },
    { id: 2, kind: 'text', value: 'Верхняя одежда для прохладных дней.' },
  ];
  return section;
}
