import { SurfaceControl } from './SurfaceControl';
import { CompositionControls, LayoutCards, PhoneOrder } from './CompositionSettings';
import { Button, Field } from '../../components/ui';
import { brandPageBlocks, imageLimits, photoTextColumns } from '../../lib/brand-page';
import type { BrandPageBlock, BrandPageCrop, BrandPageImage } from '../../lib/brand-page';
import { useContext } from 'react';
import { StudioMediaPicker } from './StudioMediaPicker';
import { StudioCropContext } from './StudioCrop';
import type { CropTarget } from './StudioCrop';
import { gridCapabilities } from '../../lib/brand-visual-composition';
import { PhotoGridSettings, SectionStyleSettings } from './VisualCompositionSettings';

const labels: Record<string, string> = {
  'full-width': 'На всю ширину',
  contained: 'В пределах страницы',
  portrait: 'Портрет',
  landscape: 'Пейзаж',
  'photo-left': 'Фото слева',
  'photo-right': 'Фото справа',
  stacked: 'Друг под другом',
  feature: 'Крупное фото и два малых',
  diptych: 'Два фото рядом',
  'wide-top': 'Широкое фото сверху',
  asymmetric: 'Асимметрия',
  compact: 'Компактный',
  medium: 'Средний',
  large: 'Большой',
  viewport: 'По высоте экрана',
  start: 'По левому краю',
  center: 'По центру',
  end: 'По правому краю',
  equal: 'Равные',
  'wide-photo': 'Фото шире',
  'wide-text': 'Текст шире',
  tight: 'Узкий',
  normal: 'Обычный',
  loose: 'Широкий',
  wide: '16:9',
  square: '1:1',
  'photo-55': 'Фото 55 / текст 45',
  'photo-65': 'Фото 65 / текст 35',
  'photo-70': 'Фото 70 / текст 30',
  'text-55': 'Текст 55 / фото 45',
  'text-65': 'Текст 65 / фото 35',
  'text-70': 'Текст 70 / фото 30',
};
const sizes = ['compact', 'medium', 'large', 'viewport'];
const alignment = ['start', 'center', 'end'];

export function EditorialSelect({
  label,
  value,
  choices,
  change,
  optional = true,
}: {
  label: string;
  value: string;
  choices: readonly string[];
  change: (value: string) => void;
  optional?: boolean;
}) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => change(e.target.value)}>
        {optional && <option value="">По умолчанию</option>}
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {labels[choice] || choice}
          </option>
        ))}
      </select>
    </Field>
  );
}

export const HeroSize = ({
  block,
  change,
}: {
  block: BrandPageBlock;
  change: (value: string) => void;
}) => (
  <EditorialSelect
    label="Высота обложки"
    value={block.content.size || ''}
    choices={sizes}
    change={change}
  />
);

type Props = {
  phonePreview: boolean;
  movePhoto: (from: number, to: number) => void;
  spacingFallback?: string;
  v5?: boolean;
  block: BrandPageBlock;
  brandID: number;
  blockLabel: string;
  visualComposition?: boolean;
  library: number[];
  onUploadStart: () => (() => void) | null;
  saving: boolean;
  onUpload: (id: number) => void;
  change: (block: BrandPageBlock, compositionVersion?: 3) => void;
};

export function EditorialSettings({
  phonePreview,
  movePhoto,
  block,
  spacingFallback,
  v5,
  brandID,
  blockLabel,
  visualComposition,
  library,
  onUpload,
  onUploadStart,
  saving,
  change,
}: Props) {
  const c = block.content;
  const images = c.images ?? [];
  const [min, max] = imageLimits(block);
  const gallery = max > 1;
  const single = block.type === 'image';
  const story = block.type === 'photo-text';
  const brandStory = block.type === 'story';
  const horizontal = block.type === 'horizontal-gallery';
  const text = block.type === 'text';
  const patch = (fields: Partial<BrandPageBlock['content']>) =>
    change({ ...block, content: { ...c, ...fields } }, brandStory ? 3 : undefined);
  function setImage(index: number, image: BrandPageImage) {
    const next = [...images];
    next[index] = image;
    patch({ images: next });
  }
  const layoutOptions = brandPageBlocks[block.type].layouts;
  return (
    <div className="brand-editorial-settings">
      {story && phonePreview && <PhoneOrder block={block} change={(next) => change(next, 3)} />}
      {brandStory && <p className="field__hint">Текст истории берётся из описания бренда.</p>}
      {!single && !brandStory && (
        <Field label="Заголовок">
          <input
            maxLength={100}
            value={c.title || ''}
            onChange={(e) => patch({ title: e.target.value })}
          />
        </Field>
      )}
      {(single || story || text) && (
        <Field label={single ? 'Подпись фотографии' : 'Текст'}>
          <textarea
            rows={4}
            maxLength={1200}
            value={c.text || ''}
            onChange={(e) => patch({ text: e.target.value })}
          />
        </Field>
      )}
      {brandStory && max > 0 && (
        <p className="field__hint">Без выбранного фото отображается только текст истории.</p>
      )}
      {images.length > max && (
        <p className="field__hint">Уберите лишние фото для этой композиции.</p>
      )}
      {max > 0 && images.length < min && (
        <p className="field__hint">
          Добавьте {min === 1 ? 'фотографию' : `минимум ${min} фотографии`}.
        </p>
      )}

      {Array.from(
        { length: Math.max(images.length, Math.min(images.length + 1, max)) },
        (_, index) => {
          const image = images[index];
          const select = (id: number) => {
            if (id > 0) setImage(index, { ...image, media_id: id });
          };
          return (
            <fieldset key={index} className="editorial-image-settings photo-slot">
              <legend>Фото {index + 1}</legend>
              <StudioMediaPicker
                brandID={brandID}
                library={library}
                current={image?.media_id}
                label={`Библиотека фото ${index + 1}, ${blockLabel}`}
                uploadLabel={`Загрузить фото ${index + 1}, ${blockLabel}`}
                disabled={saving}
                onStart={onUploadStart}
                onUpload={onUpload}
                choose={select}
              />
              {image && (
                <>
                  <div className="photo-actions">
                    {gallery && (
                      <>
                        <Button
                          variant="outline"
                          aria-label={`Переместить фото ${index + 1} назад`}
                          disabled={index === 0}
                          onClick={() => movePhoto(index, index - 1)}
                        >
                          ↑
                        </Button>
                        <Button
                          variant="outline"
                          aria-label={`Переместить фото ${index + 1} вперёд`}
                          disabled={index === images.length - 1}
                          onClick={() => movePhoto(index, index + 1)}
                        >
                          ↓
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      aria-label={`Убрать фото ${index + 1}`}
                      onClick={() => patch({ images: images.filter((_, at) => at !== index) })}
                    >
                      Убрать
                    </Button>
                  </div>
                  <SurfaceControl
                    photo
                    inherited={block.surface}
                    label={'Стиль фото ' + (index + 1)}
                    value={image.surface}
                    disabled={saving}
                    change={(surface) => setImage(index, { ...image, surface })}
                  />
                  <details className="inspector-options">
                    <summary>Описание и кадрирование</summary>
                    <Field
                      label="Альтернативное описание"
                      hint="Для скринридера. Оставьте пустым, если фото декоративное."
                    >
                      <input
                        value={image.alt || ''}
                        maxLength={160}
                        onChange={(e) => setImage(index, { ...image, alt: e.target.value })}
                      />
                    </Field>
                    <EditorialSelect
                      label="Пропорции"
                      value={image.ratio || ''}
                      choices={['portrait', 'landscape', 'square', 'wide']}
                      change={(ratio) => setImage(index, { ...image, ratio })}
                    />
                    <CropFields
                      label="Кадрирование"
                      target={{ blockID: block.id, index, device: 'desktop' }}
                      crop={image.crop}
                      change={(crop) => setImage(index, { ...image, crop })}
                    />
                  </details>
                  <label className="crop-mobile-toggle">
                    <input
                      type="checkbox"
                      checked={!!image.mobile_crop}
                      onChange={(e) =>
                        setImage(index, {
                          ...image,
                          mobile_crop: e.target.checked
                            ? (image.crop ?? { x: 0.5, y: 0.5 })
                            : undefined,
                        })
                      }
                    />{' '}
                    Отдельное кадрирование для телефона
                  </label>
                  {image.mobile_crop && (
                    <CropFields
                      label="Кадрирование телефона"
                      target={{ blockID: block.id, index, device: 'mobile' }}
                      crop={image.mobile_crop}
                      change={(mobile_crop) => setImage(index, { ...image, mobile_crop })}
                    />
                  )}
                </>
              )}
            </fieldset>
          );
        },
      )}
      {!(story && phonePreview) &&
        (brandStory || story || block.type === 'editorial-grid' || (v5 && single) ? (
          <LayoutCards
            block={block}
            v5={v5}
            change={(layout) => {
              const caps = gridCapabilities(layout);
              const grid = block.photo_grid;
              const sideBySide =
                layout === 'photo-left' || layout === 'photo-right' || layout === 'alternating';
              const newPhotoWidth = photoTextColumns.some((columns) => columns === c.columns);
              change(
                {
                  ...block,
                  layout,
                  photo_grid:
                    grid && (caps.columns || caps.align)
                      ? {
                          columns: caps.columns ? grid.columns : undefined,
                          mirror: caps.columns ? grid.mirror : undefined,
                          align: caps.align ? grid.align : undefined,
                          offset: caps.pair ? grid.offset : undefined,
                        }
                      : undefined,
                  content: story && !sideBySide && newPhotoWidth ? { ...c, columns: undefined } : c,
                },
                3,
              );
            }}
          />
        ) : (
          layoutOptions.length > 1 && (
            <EditorialSelect
              label="Композиция"
              value={block.layout}
              choices={layoutOptions}
              optional={false}
              change={(layout) => change({ ...block, layout })}
            />
          )
        ))}
      {visualComposition && block.type === 'editorial-grid' && (
        <PhotoGridSettings
          layout={block.layout}
          value={block.photo_grid}
          change={(photo_grid) => change({ ...block, photo_grid })}
        />
      )}
      {visualComposition && (
        <SectionStyleSettings
          value={block.section_style}
          change={(section_style) => change({ ...block, section_style })}
        />
      )}
      <details className="inspector-options">
        <summary>Размеры и отступы</summary>
        {((single && block.layout !== 'fullscreen') || horizontal) && (
          <EditorialSelect
            label="Размер"
            value={c.size || ''}
            choices={horizontal ? sizes.slice(0, 3) : sizes}
            change={(size) => patch({ size })}
          />
        )}
        {(single || story || text || brandStory) && (
          <EditorialSelect
            label="Выравнивание"
            value={c.align || ''}
            choices={alignment}
            change={(align) => patch({ align })}
          />
        )}
        {story && (block.layout === 'photo-left' || block.layout === 'photo-right') && (
          <EditorialSelect
            label="Ширина колонок"
            value={c.columns || ''}
            choices={
              visualComposition
                ? ['equal', 'wide-photo', 'wide-text', ...photoTextColumns]
                : ['equal', 'wide-photo', 'wide-text']
            }
            change={(columns) => patch({ columns })}
          />
        )}
        {gallery && (
          <EditorialSelect
            label="Интервал"
            value={c.gap || ''}
            choices={['tight', 'normal', 'loose']}
            change={(gap) => patch({ gap })}
          />
        )}
        <CompositionControls
          block={block}
          change={(next) => change(next, 3)}
          spacingFallback={spacingFallback}
        />
      </details>
    </div>
  );
}

export function CropFields({
  label,
  crop,
  change,
  target,
}: {
  label: string;
  target: CropTarget;
  crop?: BrandPageCrop;
  change: (value: BrandPageCrop) => void;
}) {
  const point = crop ?? { x: 0.5, y: 0.5 };
  const open = useContext(StudioCropContext);
  return (
    <fieldset className="editorial-image-settings">
      <legend>{label}</legend>
      {open && (
        <Button variant="outline" onClick={() => open(target)}>
          Кадрировать на холсте
        </Button>
      )}
      <Button variant="ghost" onClick={() => change({ x: 0.5, y: 0.5 })}>
        По центру
      </Button>
      {(['x', 'y'] as const).map((axis) => (
        <Field key={axis} label={axis === 'x' ? 'По горизонтали' : 'По вертикали'}>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(point[axis] * 100)}
            onChange={(e) => change({ ...point, [axis]: Number(e.target.value) / 100 })}
          />
        </Field>
      ))}
    </fieldset>
  );
}
