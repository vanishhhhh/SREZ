import type { BrandLogoIdentity } from '../../lib/brand-visual-composition';
import { logoTextChoices } from '../../lib/brand-visual-composition';
import { Field } from '../../components/ui';
import {
  gridCapabilities,
  logoChoices,
  photoGridChoices,
  sectionChoices,
  typographyChoices,
} from '../../lib/brand-visual-composition';
import type {
  BrandLogoStyle,
  BrandPhotoGrid,
  BrandSectionStyle,
  BrandTypography,
} from '../../lib/brand-visual-composition';

const descriptions: Record<string, string> = {
  srez: 'SREZ Default',
  classic: 'Classic Serif',
  modern: 'Modern Sans',
  architectural: 'Architectural',
  editorial: 'Editorial',
  mono: 'Monospace',
  serif: 'С засечками',
  sans: 'Без засечек',
  small: 'Малый',
  medium: 'Средний',
  large: 'Крупный',
  regular: 'Обычная',
  bold: 'Полужирная',
  tight: 'Плотный',
  normal: 'Обычный',
  wide: 'Широкий',
  start: 'Слева',
  center: 'По центру',
  end: 'Справа',
  native: 'Исходные пропорции',
  square: 'Квадрат',
  circle: 'Круг с обрезкой',
  tall: 'Вертикальный контейнер',
  none: 'Нет',
  top: 'По верхнему краю',
  bottom: 'По нижнему краю',
  first: 'Опустить первое фото',
  second: 'Опустить второе фото',
  inherit: 'Палитра витрины',
  custom: 'Свои цвета',
  contained: 'В пределах страницы',
  full: 'На всю ширину',
  flush: 'Без полей',
  standard: 'Стандартные',
};

function Options<K extends string>({
  label,
  choices,
  value,
  change,
  empty = 'По умолчанию',
  labels = descriptions,
}: {
  label: string;
  choices: readonly K[];
  value?: K;
  change: (value: K | undefined) => void;
  empty?: string | false;
  labels?: Record<string, string>;
}) {
  return (
    <Field label={label}>
      <select
        value={value ?? ''}
        onChange={(event) => change((event.currentTarget.value || undefined) as K | undefined)}
      >
        {empty && <option value="">{empty}</option>}
        {choices.map((item) => (
          <option key={item} value={item}>
            {labels[item] || item}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ColorValue({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <input type="color" value={value} onChange={(event) => change(event.currentTarget.value)} />
    </Field>
  );
}

export function LogoStyleSettings({
  surface,
  value,
  change,
}: {
  surface: string;
  value?: BrandLogoStyle;
  change: (value?: BrandLogoStyle) => void;
}) {
  const patch = (fields: Partial<BrandLogoStyle>) => change({ ...value, ...fields });
  const border = value?.border?.startsWith('#')
    ? 'custom'
    : value?.border === 'auto'
      ? 'auto'
      : 'none';
  return (
    <details className="brand-visual-controls">
      <summary>Логотип {surface}</summary>
      <Options
        label={`Форма логотипа ${surface}`}
        choices={logoChoices.shape}
        labels={{ ...descriptions, wide: 'Горизонтальный контейнер' }}
        value={value?.shape}
        change={(shape) => patch({ shape })}
      />
      <Options
        label={`Размер логотипа ${surface}`}
        choices={logoChoices.size}
        value={value?.size}
        change={(size) => patch({ size })}
      />
      <Options
        label={`Отступ логотипа ${surface}`}
        choices={logoChoices.padding}
        value={value?.padding}
        change={(padding) => patch({ padding })}
      />
      <Options
        label={`Выравнивание логотипа ${surface}`}
        choices={logoChoices.align}
        value={value?.align}
        change={(align) => patch({ align })}
      />
      <Options
        label={`Фон логотипа ${surface}`}
        choices={['transparent', 'custom'] as const}
        value={value?.background?.startsWith('#') ? 'custom' : 'transparent'}
        empty={false}
        labels={{ transparent: 'Прозрачный', custom: 'Свой цвет' }}
        change={(mode) => patch({ background: mode === 'custom' ? '#f6f5f1' : 'transparent' })}
      />
      {value?.background?.startsWith('#') && (
        <ColorValue
          label={`Цвет фона логотипа ${surface}`}
          value={value.background}
          change={(background) => patch({ background })}
        />
      )}
      <Options
        label={`Рамка логотипа ${surface}`}
        choices={['none', 'auto', 'custom'] as const}
        value={border}
        empty={false}
        labels={{ none: 'Без рамки', auto: 'Цвет текста', custom: 'Свой цвет' }}
        change={(mode) => patch({ border: mode === 'custom' ? '#837f77' : mode })}
      />
      {border === 'custom' && (
        <ColorValue
          label={`Цвет рамки логотипа ${surface}`}
          value={value?.border || '#837f77'}
          change={(border) => patch({ border })}
        />
      )}
      {value && (
        <button type="button" className="button button--ghost" onClick={() => change()}>
          Восстановить исходный вид логотипа
        </button>
      )}
    </details>
  );
}

export function TypographySettings({
  value,
  change,
}: {
  value?: BrandTypography;
  change: (value?: BrandTypography) => void;
}) {
  const patch = (fields: Partial<BrandTypography>) =>
    change({ preset: 'srez', ...value, ...fields });
  return (
    <fieldset className="editorial-image-settings">
      <legend>Типографика</legend>
      <Options
        label="Пресет типографики"
        choices={typographyChoices.preset}
        value={value?.preset}
        change={(preset) => change(preset ? { preset } : undefined)}
        empty="Текущая типографика SREZ"
      />
      {value && (
        <>
          <Options
            label="Шрифт заголовков"
            choices={typographyChoices.heading_font}
            value={value.heading_font}
            change={(heading_font) => patch({ heading_font })}
          />
          <Options
            label="Шрифт редакционного текста"
            choices={typographyChoices.body_font}
            value={value.body_font}
            change={(body_font) => patch({ body_font })}
          />
          <Options
            label="Размер заголовков"
            choices={typographyChoices.size}
            value={value.size}
            change={(size) => patch({ size })}
          />
          <Options
            label="Насыщенность заголовков"
            choices={typographyChoices.weight}
            value={value.weight}
            change={(weight) => patch({ weight })}
          />
          <Options
            label="Межбуквенный интервал"
            choices={typographyChoices.tracking}
            value={value.tracking}
            change={(tracking) => patch({ tracking })}
          />
          <Options
            label="Выравнивание редакционного текста"
            choices={typographyChoices.align}
            value={value.align}
            change={(align) => patch({ align })}
          />
        </>
      )}
    </fieldset>
  );
}

export function PhotoGridSettings({
  layout,
  value,
  change,
}: {
  layout: string;
  value?: BrandPhotoGrid;
  change: (value: BrandPhotoGrid) => void;
}) {
  const options = gridCapabilities(layout);
  const patch = (fields: Partial<BrandPhotoGrid>) => change({ ...value, ...fields });
  if (!options.columns && !options.align) return null;
  return (
    <fieldset className="editorial-image-settings">
      <legend>Положение фотографий</legend>
      {options.columns && (
        <>
          <div className="brand-grid-diagrams" role="group" aria-label="Ширина колонок">
            {(['', ...photoGridChoices.columns] as const).map((columns) => (
              <button
                key={columns}
                type="button"
                className="button button--outline"
                aria-pressed={(value?.columns || '') === columns}
                onClick={() => patch({ columns: columns || undefined })}
                data-grid-diagram={columns || undefined}
              >
                {columns && (
                  <span className="brand-grid-diagram" aria-hidden="true">
                    <i />
                    <i />
                  </span>
                )}
                {columns ? columns.replace('-', ' / ') : 'Как в композиции'}
              </button>
            ))}
          </div>
          <label>
            <input
              type="checkbox"
              checked={!!value?.mirror}
              onChange={(e) => patch({ mirror: e.currentTarget.checked })}
            />{' '}
            Зеркально на компьютере
          </label>
        </>
      )}
      {options.align && (
        <Options
          label="Выравнивание кадров"
          choices={photoGridChoices.align}
          value={value?.align}
          change={(align) => patch({ align })}
        />
      )}
      {options.pair && (
        <Options
          label="Ступень между фото"
          choices={photoGridChoices.offset}
          value={value?.offset}
          change={(offset) => patch({ offset })}
        />
      )}
    </fieldset>
  );
}

export function SectionStyleSettings({
  value,
  change,
}: {
  value?: BrandSectionStyle;
  change: (value?: BrandSectionStyle) => void;
}) {
  return (
    <details className="brand-visual-controls">
      <summary>Оформление секции</summary>
      <Options
        label="Цвета секции"
        choices={sectionChoices.mode}
        value={value?.mode}
        change={(mode) =>
          change(
            mode
              ? {
                  ...value,
                  mode,
                  background: mode === 'custom' ? '#f6f5f1' : undefined,
                  text: mode === 'custom' ? '#171716' : undefined,
                }
              : undefined,
          )
        }
      />
      {value?.mode === 'custom' && (
        <>
          <ColorValue
            label="Фон секции"
            value={value.background || '#f6f5f1'}
            change={(background) => change({ ...value, background })}
          />
          <ColorValue
            label="Цвет текста секции"
            value={value.text || '#171716'}
            change={(text) => change({ ...value, text })}
          />
        </>
      )}
      {value && (
        <>
          <Options
            label="Ширина содержимого"
            choices={sectionChoices.width}
            value={value.width}
            change={(width) => change({ ...value, width })}
          />
          <Options
            label="Внешние поля секции"
            choices={sectionChoices.gutter}
            value={value.gutter}
            change={(gutter) => change({ ...value, gutter })}
          />
        </>
      )}
    </details>
  );
}

export function LogoIdentitySettings({
  name,
  value,
  change,
}: {
  name: string;
  value?: BrandLogoIdentity;
  change: (value?: BrandLogoIdentity) => void;
}) {
  const logo = value ?? { mode: 'image' };
  const labels = {
    ...descriptions,
    image: 'Изображение',
    text: 'Текст',
    original: 'Как введено',
    upper: 'ПРОПИСНЫЕ',
    lower: 'строчные',
  };
  return (
    <fieldset className="editorial-image-settings">
      <legend>Логотип бренда</legend>
      <Options
        label="Режим логотипа"
        choices={['image', 'text'] as const}
        value={logo.mode}
        empty={false}
        labels={labels}
        change={(mode) => mode && change({ ...logo, mode })}
      />
      {logo.mode === 'text' ? (
        <>
          <Field label="Текст логотипа">
            <input
              placeholder={name}
              value={logo.text?.value ?? ''}
              onChange={(event) =>
                change({
                  ...logo,
                  text: {
                    ...logo.text,
                    value: [...event.currentTarget.value].slice(0, 80).join(''),
                  },
                })
              }
            />
          </Field>
          <p>Если надпись не помещается, выберите более широкую рамку или короткий текст.</p>
          <details className="brand-visual-controls">
            <summary>Типографика логотипа</summary>
            {(
              [
                ['font', 'Шрифт логотипа'],
                ['size', 'Размер текста логотипа'],
                ['weight', 'Насыщенность текста логотипа'],
                ['tracking', 'Трекинг логотипа'],
                ['case', 'Регистр логотипа'],
                ['align', 'Выравнивание текста логотипа'],
              ] as const
            ).map(([field, label]) => (
              <Options
                key={field}
                label={label}
                choices={logoTextChoices[field]}
                value={logo.text?.[field]}
                labels={labels}
                change={(token) => change({ ...logo, text: { ...logo.text, [field]: token } })}
              />
            ))}
            <ColorValue
              label="Цвет текста логотипа"
              value={logo.text?.color || '#171716'}
              change={(color) => change({ ...logo, text: { ...logo.text, color } })}
            />
            <button
              type="button"
              className="button button--ghost"
              disabled={!logo.text?.color}
              onClick={() => change({ ...logo, text: { ...logo.text, color: undefined } })}
            >
              Наследовать цвет текста
            </button>
          </details>
        </>
      ) : (
        <p className="field__hint">Используется изображение из профиля бренда.</p>
      )}
      <LogoStyleSettings
        surface="витрины"
        value={logo.frame}
        change={(frame) => change({ ...logo, frame })}
      />
      {value && (
        <button type="button" className="button button--ghost" onClick={() => change()}>
          Сбросить фирменный логотип
        </button>
      )}
    </fieldset>
  );
}
