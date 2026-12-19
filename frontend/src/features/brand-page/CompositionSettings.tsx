import { useId } from 'react';
import { spacingTokens } from '../../lib/brand-global-style';
import { Field } from '../../components/ui';
import { brandPageBlocks, imageLimits, v5EditorialLayouts } from '../../lib/brand-page';
import type { BrandComposition, BrandPageBlock } from '../../lib/brand-page';

const diagrams: Record<string, [string, string, string]> = {
  text: ['Только текст', 'one', 't'],
  centered: ['По центру', 'centered', 'it'],
  split: ['Изображение слева', 'pair', 'it'],
  'split-reversed': ['Изображение справа', 'pair', 'ti'],
  editorial: ['Узкое изображение слева', 'narrow-left', 'it'],
  'editorial-reversed': ['Узкое изображение справа', 'narrow-right', 'ti'],
  stacked: ['Изображение сверху', 'vertical', 'it'],
  'photo-left': ['Фото слева', 'pair', 'it'],
  'photo-right': ['Фото справа', 'pair', 'ti'],
  'text-first': ['Текст сверху', 'vertical', 'ti'],
  feature: ['Крупное и два малых', 'feature', 'iii'],
  diptych: ['Два равных фото', 'pair', 'ii'],
  unequal: ['Два фото 60/40', 'narrow-right', 'ii'],
  'wide-top': ['Широкое фото сверху', 'wide-top', 'iii'],
  asymmetric: ['Асимметрия', 'asymmetric', 'iii'],
  'full-width': ['На всю ширину', 'one', 'i'],
  contained: ['В полях страницы', 'centered', 'i'],
  portrait: ['Портрет', 'vertical', 'i'],
  landscape: ['Горизонтальный кадр', 'one', 'i'],
  fullscreen: ['На весь экран', 'one', 'i'],
  alternating: ['Чередование фото и текста', 'vertical', 'itti'],
  lookbook: ['Лукбук · главный и два дополнительных кадра', 'feature', 'iii'],
  staggered: ['Три высоты', 'staggered', 'iii'],
};

export function LayoutCards({
  block,
  change,
  v5,
}: {
  block: BrandPageBlock;
  change: (layout: string) => void;
  v5?: boolean;
}) {
  const name = useId();
  const layouts = brandPageBlocks[block.type].layouts.filter(
    (layout) => v5 || !v5EditorialLayouts.some((item) => item === layout),
  );
  const incompatible = (layout: string) =>
    (block.content.images?.length ?? 0) > imageLimits({ ...block, layout })[1];
  return (
    <fieldset className="composition-options">
      <legend>Композиция блока «{brandPageBlocks[block.type].label}»</legend>
      {layouts.some(incompatible) && (
        <p className="field__hint">
          Чтобы выбрать композицию с меньшим числом мест, сначала удалите лишнее фото из блока.
        </p>
      )}
      <div className="composition-options__cards">
        {layouts.map((layout) => {
          const [label, diagram, marks] = diagrams[layout];
          return (
            <label key={layout}>
              <input
                type="radio"
                name={name}
                value={layout}
                checked={block.layout === layout}
                disabled={incompatible(layout)}
                onChange={() => change(layout)}
              />
              <span className="composition-diagram" data-diagram={diagram} aria-hidden="true">
                {[...marks].map((mark, index) => (
                  <i
                    key={index}
                    className={mark === 't' ? 'composition-diagram__text' : undefined}
                  />
                ))}
              </span>
              <span>{label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const widths: Record<NonNullable<BrandComposition['text_width']>, string> = {
  narrow: 'Узкая',
  regular: 'Средняя',
  wide: 'Широкая',
};
const vertical: Record<NonNullable<BrandComposition['vertical']>, string> = {
  top: 'Сверху',
  center: 'По центру',
  bottom: 'Снизу',
};

function Preset<K extends string>({
  label,
  options,
  value,
  change,
  fallback,
}: {
  label: string;
  options: Record<K, string>;
  value?: K;
  fallback?: string;
  change: (value: K | undefined) => void;
}) {
  return (
    <Field label={label}>
      <select
        value={value || ''}
        onChange={(e) => change((e.target.value || undefined) as K | undefined)}
      >
        <option value="">{fallback || 'По умолчанию'}</option>
        {Object.keys(options).map((key) => (
          <option key={key} value={key}>
            {options[key as K]}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function PhoneOrder({
  block,
  change,
}: {
  block: BrandPageBlock;
  change: (next: BrandPageBlock) => void;
}) {
  return (
    <Preset
      label="Порядок на телефоне"
      fallback="Как на компьютере"
      options={{ 'photo-first': 'Сначала фото', 'text-first': 'Сначала текст' }}
      value={block.composition?.mobile_order}
      change={(order) => {
        const composition = { ...block.composition };
        if (order) composition.mobile_order = order;
        else delete composition.mobile_order;
        change({
          ...block,
          composition: Object.keys(composition).length ? composition : undefined,
        });
      }}
    />
  );
}

export function CompositionControls({
  block,
  change,
  spacingFallback,
}: {
  block: BrandPageBlock;
  change: (block: BrandPageBlock) => void;
  spacingFallback?: string;
}) {
  const text = ['story', 'photo-text', 'text'].includes(block.type);
  const split = [
    'split',
    'split-reversed',
    'editorial',
    'editorial-reversed',
    'photo-left',
    'photo-right',
  ].includes(block.layout);
  const patch = (next: BrandComposition) =>
    change({ ...block, composition: { ...block.composition, ...next } });
  return (
    <>
      {split && (
        <Preset
          label="По высоте"
          options={vertical}
          value={block.composition?.vertical}
          change={(value) => patch({ vertical: value })}
        />
      )}
      {text && (
        <Preset
          label="Ширина текста"
          options={widths}
          value={block.composition?.text_width}
          change={(value) => patch({ text_width: value })}
        />
      )}
      <Preset
        label="Отступы секции"
        options={spacingTokens}
        fallback={spacingFallback}
        value={block.composition?.spacing}
        change={(value) => patch({ spacing: value })}
      />
    </>
  );
}
