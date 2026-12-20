import {
  brandPageBlocks,
  defaultBrandPage,
  pageFingerprint,
  readBrandPageConfig,
  type BrandPageBlock,
  type BrandPageConfig,
  type BrandPageEditorState,
} from '../../lib/brand-page';

export const starterTemplates = [
  { id: 'minimal', name: 'Минимал', description: 'Короткая обложка, каталог и контакты.' },
  { id: 'catalog', name: 'Каталог', description: 'Сначала вещи, затем обложка бренда.' },
  {
    id: 'story',
    name: 'История бренда',
    description: 'Большая обложка и история перед каталогом.',
  },
] as const;
export type StarterTemplate = (typeof starterTemplates)[number]['id'];
type Options = {
  config: BrandPageConfig;
  saved: BrandPageEditorState;
  recovered?: boolean;
  blocked?: string;
};

export function starterTemplateReason({ config, saved, recovered, blocked }: Options): string {
  if (saved.revision || saved.published || saved.published_revision !== null)
    return 'Шаблоны доступны только для новой страницы без сохранённого черновика.';
  if (recovered) return 'Сначала завершите работу с восстановленным черновиком.';
  if (config.phone_layout || saved.draft.phone_layout)
    return 'У страницы уже есть настройки макета телефона.';
  const baseline = { ...defaultBrandPage(), appearance: saved.draft.appearance };
  if (
    pageFingerprint(saved.draft) !== pageFingerprint(baseline) ||
    pageFingerprint(config) !== pageFingerprint(saved.draft)
  )
    return 'В странице уже есть свои изменения. Шаблон их не заменяет.';
  if ((saved.max_write_version ?? 3) < 1) return 'Запись оформления недоступна.';
  return blocked ?? '';
}

// Whole-page starters follow the Drop planner: no writes or ID allocation while
// browsing; the existing editor mutation/save/publish flow handles application.
export function planStarterTemplate(
  template: StarterTemplate,
  options: Options,
): {
  reason: string;
  preview?: BrandPageConfig;
  create?: () => BrandPageConfig;
} {
  const reason = starterTemplateReason(options);
  if (reason) return { reason };
  const modern = (options.saved.max_write_version ?? 3) >= 3;
  const block = (
    type: 'hero' | 'story' | 'products' | 'contacts',
    layout: string,
  ): BrandPageBlock => ({
    id: type,
    type,
    layout,
    content: { source: brandPageBlocks[type].source },
  });
  const hero = block('hero', template === 'catalog' ? 'split' : 'full-width');
  const products = block('products', 'grid');
  const contacts = block('contacts', 'inline');
  const story = block('story', modern && template === 'story' ? 'centered' : 'text');
  if (modern) {
    hero.content.size = template === 'story' ? 'large' : 'compact';
    products.composition = { spacing: template === 'catalog' ? 'compact' : 'spacious' };
    if (template === 'story') story.composition = { text_width: 'narrow', spacing: 'spacious' };
  }
  const blocks = template === 'catalog' ? [products, hero] : [hero];
  if (template === 'story' || (!modern && template === 'catalog')) blocks.push(story);
  if (template !== 'catalog') blocks.push(products);
  if (!modern && template === 'minimal') blocks.push(story);
  blocks.push(contacts);
  const preview: BrandPageConfig = {
    schema_version: modern ? 3 : 1,
    appearance: { ...options.config.appearance },
    blocks,
  };
  if (!readBrandPageConfig(preview)) return { reason: 'Эта композиция недоступна для записи.' };
  return {
    reason: '',
    preview,
    create: () => ({
      ...structuredClone(preview),
      blocks: preview.blocks.map((item) => ({
        ...structuredClone(item),
        id: 'b-' + crypto.randomUUID(),
      })),
    }),
  };
}
