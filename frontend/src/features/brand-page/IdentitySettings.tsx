import { HeroDirectionSettings } from './HeroDirectionSettings';
import { Field } from '../../components/ui';
import type { BrandPageBlock } from '../../lib/brand-page';
import { campaignLayouts } from '../../lib/brand-visual-identity';
import type {
  BrandPageCampaign,
  BrandPageCatalog,
  BrandPageHeader,
  IdentityColors,
  IdentityMode,
} from '../../lib/brand-visual-identity';
import { StudioMediaPicker } from './StudioMediaPicker';
import { CropFields, HeroSize } from './EditorialSettings';
import { LogoStyleSettings } from './VisualCompositionSettings';

const layouts = {
  'full-width': 'Фото на всю ширину',
  'split-left': 'Фото слева',
  'split-right': 'Фото справа',
  typographic: 'Типографическая обложка',
};
const campaignHeadings = {
  brand: 'Название бренда',
  logo: 'Логотип бренда',
  custom: 'Свой текст',
  hidden: 'Визуально скрыт',
};
const catalogHeadings = {
  standard: 'Вещи бренда',
  custom: 'Свой заголовок',
  hidden: 'Визуально скрыт',
};
const displayModes = {
  standard: 'Стандарт SREZ',
  inherit: 'Палитра витрины',
  custom: 'Свои цвета',
};

function Select<K extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: K;
  options: Record<K, string>;
  change: (value: K) => void;
}) {
  return (
    <Field label={label}>
      <select value={value} onChange={(event) => change(event.currentTarget.value as K)}>
        {(Object.keys(options) as K[]).map((key) => (
          <option key={key} value={key}>
            {options[key]}
          </option>
        ))}
      </select>
    </Field>
  );
}

const defaultBackground = '#f6f5f1';
const defaultText = '#171716';

function Color({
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

function ModeFields({
  section,
  value,
  changeMode,
  change,
}: {
  section: string;
  value: IdentityColors;
  changeMode: (mode: IdentityMode) => void;
  change: (fields: Partial<IdentityColors>) => void;
}) {
  return (
    <>
      <Select
        label={`Оформление ${section}`}
        value={value.mode}
        options={displayModes}
        change={changeMode}
      />
      {value.mode === 'custom' && (
        <>
          <Color
            label={`Фон ${section}`}
            value={value.background || defaultBackground}
            change={(background) => change({ background })}
          />
          <Color
            label={`Цвет текста ${section}`}
            value={value.text || defaultText}
            change={(text) => change({ text })}
          />
        </>
      )}
    </>
  );
}

function modeColors(mode: IdentityMode): IdentityColors {
  return {
    mode,
    background: mode === 'custom' ? defaultBackground : undefined,
    text: mode === 'custom' ? defaultText : undefined,
  };
}

export function HeaderSettings({
  value = { mode: 'standard' },
  change,
}: {
  value?: BrandPageHeader;
  change: (value: BrandPageHeader) => void;
}) {
  const border = value.border ? (value.border === 'none' ? 'none' : 'custom') : 'standard';
  return (
    <fieldset className="editorial-image-settings">
      <legend>Шапка</legend>
      <ModeFields
        section="шапки"
        value={value}
        changeMode={(mode) => change({ ...modeColors(mode), logo: value.logo })}
        change={(fields) => change({ ...value, ...fields })}
      />
      {value.mode === 'custom' && (
        <>
          <Select
            label="Нижняя граница шапки"
            value={border}
            options={{ standard: 'Стандартная', custom: 'Свой цвет', none: 'Без границы' }}
            change={(mode) =>
              change({
                ...value,
                border: mode === 'custom' ? '#9b978d' : mode === 'none' ? mode : undefined,
              })
            }
          />
          {border === 'custom' && (
            <Color
              label="Цвет границы шапки"
              value={value.border || '#9b978d'}
              change={(color) => change({ ...value, border: color })}
            />
          )}
        </>
      )}
      <LogoStyleSettings
        surface="шапки"
        value={value.logo}
        change={(logo) => change({ ...value, logo })}
      />
    </fieldset>
  );
}

export function CatalogSettings({
  value = { mode: 'standard' },
  change,
}: {
  value?: BrandPageCatalog;
  change: (value: BrandPageCatalog) => void;
}) {
  const cardMode = !value.card
    ? 'standard'
    : value.card === 'transparent'
      ? 'transparent'
      : 'custom';
  return (
    <fieldset className="editorial-image-settings">
      <legend>Каталог</legend>
      <Select
        label="Заголовок каталога"
        value={value.heading || 'standard'}
        options={catalogHeadings}
        change={(heading) =>
          change({ ...value, heading, title: heading === 'custom' ? value.title : undefined })
        }
      />
      {value.heading === 'custom' && (
        <Field label="Текст заголовка каталога">
          <input
            maxLength={100}
            value={value.title || ''}
            onChange={(event) => change({ ...value, title: event.currentTarget.value })}
          />
        </Field>
      )}
      <details className="inspector-options">
        <summary>Цвета и границы карточек</summary>
        <ModeFields
          section="каталога"
          value={value}
          changeMode={(mode) => change({ ...value, ...modeColors(mode) })}
          change={(fields) => change({ ...value, ...fields })}
        />
        <Select
          label="Фон карточек"
          value={cardMode}
          options={{ standard: 'По умолчанию', transparent: 'Прозрачный', custom: 'Свой цвет' }}
          change={(mode) =>
            change({
              ...value,
              card:
                mode === 'custom' ? defaultBackground : mode === 'transparent' ? mode : undefined,
            })
          }
        />
        {cardMode === 'custom' && (
          <Color
            label="Цвет фона карточек"
            value={value.card || defaultBackground}
            change={(card) => change({ ...value, card })}
          />
        )}
        <Select
          label="Границы карточек"
          value={value.border || 'none'}
          options={{ show: 'Показывать', none: 'Скрыть' }}
          change={(border) => change({ ...value, border })}
        />
      </details>
    </fieldset>
  );
}

export type CampaignMediaField = 'desktop_media_id' | 'mobile_media_id';

export function CampaignSettings({
  block,
  campaign,
  advanced,
  brandID,
  library,
  saving,
  onUploadStart,
  onUpload,
  change,
}: {
  block: BrandPageBlock;
  campaign: BrandPageCampaign;
  advanced?: boolean;
  brandID: number;
  library: number[];
  saving: boolean;
  onUploadStart: () => (() => void) | null;
  onUpload: (id: number) => void;
  change: (block: BrandPageBlock) => void;
}) {
  const patch = (fields: Partial<BrandPageCampaign>) =>
    change({ ...block, campaign: { ...campaign, ...fields } });

  return (
    <fieldset className="editorial-image-settings">
      <legend>Содержимое обложки</legend>

      <Select
        label="Композиция обложки"
        value={block.layout as (typeof campaignLayouts)[number]}
        options={layouts}
        change={(layout) =>
          change({
            ...block,
            layout,
            campaign:
              layout === 'typographic'
                ? {
                    direction: campaign.direction && {
                      ...campaign.direction,
                      desktop: campaign.direction.desktop && {
                        ...campaign.direction.desktop,
                        overlay_color: undefined,
                      },
                      mobile: campaign.direction.mobile && {
                        ...campaign.direction.mobile,
                        overlay_color: undefined,
                        overlay: undefined,
                      },
                    },
                    heading: campaign.heading,
                    logo: campaign.logo,
                    title: campaign.title,
                    horizontal: campaign.horizontal,
                    vertical: campaign.vertical,
                  }
                : campaign,
          })
        }
      />
      <HeroSize
        block={block}
        change={(size) => change({ ...block, content: { ...block.content, size } })}
      />
      {advanced && <h4 className="studio-setting-title">Заголовок и логотип</h4>}
      <Select
        label="Заголовок обложки"
        value={campaign.heading}
        options={campaignHeadings}
        change={(heading) =>
          patch({
            heading,
            title: heading === 'custom' ? campaign.title : undefined,
            logo: heading === 'logo' ? campaign.logo : undefined,
            horizontal: heading === 'hidden' ? undefined : campaign.horizontal,
            vertical: heading === 'hidden' ? undefined : campaign.vertical,
          })
        }
      />
      {campaign.heading === 'custom' && (
        <Field label="Текст заголовка обложки">
          <input
            maxLength={100}
            value={campaign.title ?? ''}
            onChange={(event) => patch({ title: event.currentTarget.value })}
          />
        </Field>
      )}
      {campaign.heading === 'logo' && (
        <LogoStyleSettings
          surface="обложки"
          value={campaign.logo}
          change={(logo) => patch({ logo })}
        />
      )}
      {block.layout !== 'typographic' && (
        <>
          {advanced && <h4 className="studio-setting-title">Фоновое фото и затемнение</h4>}
          {!campaign.desktop_media_id && (
            <p className="field__hint">
              Выберите редакционное фото. Для прежнего баннера можно загрузить исходный файл заново.
            </p>
          )}
          {(['desktop_media_id', 'mobile_media_id'] as const).map((field) => {
            const desktop = field === 'desktop_media_id';
            const device = desktop ? 'компьютера' : 'телефона';
            const id = campaign[field];
            return (
              <fieldset key={field} className="editorial-image-settings">
                <legend>Фото для {device}</legend>
                <StudioMediaPicker
                  brandID={brandID}
                  library={library}
                  current={id}
                  label={`${id ? 'Заменить' : 'Выбрать'} фото для ${device}`}
                  uploadLabel={`Загрузить фото для ${device}`}
                  disabled={saving}
                  onStart={onUploadStart}
                  onUpload={onUpload}
                  choose={(mediaID) => patch({ [field]: mediaID })}
                />
                {!desktop && id && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => patch({ mobile_media_id: undefined })}
                  >
                    Использовать основное фото
                  </button>
                )}
                {advanced && !desktop && campaign.mobile_crop && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => patch({ mobile_crop: undefined })}
                  >
                    Наследовать кадрирование компьютера
                  </button>
                )}
                {(id || (!desktop && campaign.desktop_media_id)) && (
                  <CropFields
                    label={`Кадрирование для ${device}`}
                    target={{ blockID: block.id, device: desktop ? 'desktop' : 'mobile' }}
                    crop={
                      desktop
                        ? campaign.desktop_crop
                        : (campaign.mobile_crop ?? campaign.desktop_crop)
                    }
                    change={(crop) =>
                      patch(desktop ? { desktop_crop: crop } : { mobile_crop: crop })
                    }
                  />
                )}
              </fieldset>
            );
          })}
          <Field
            label={`Затемнение фото — ${campaign.overlay ?? 0}%`}
            hint="Проверьте читаемость заголовка на фотографии в обоих предпросмотрах."
          >
            <input
              type="range"
              min={0}
              max={80}
              value={campaign.overlay ?? 0}
              onChange={(event) => patch({ overlay: Number(event.currentTarget.value) })}
            />
          </Field>
        </>
      )}
      {(campaign.heading !== 'hidden' || (advanced && campaign.direction?.cta)) && (
        <details className="inspector-options">
          <summary>Положение заголовка</summary>
          <Select
            label="Положение заголовка по горизонтали"
            value={campaign.horizontal || 'center'}
            options={{ start: 'Слева', center: 'По центру', end: 'Справа' }}
            change={(horizontal) => patch({ horizontal })}
          />
          <Select
            label="Положение заголовка по вертикали"
            value={campaign.vertical || 'center'}
            options={{ top: 'Сверху', center: 'По центру', bottom: 'Снизу' }}
            change={(vertical) => patch({ vertical })}
          />
        </details>
      )}
      {advanced && (
        <HeroDirectionSettings
          campaign={campaign}
          photo={block.layout !== 'typographic'}
          change={(direction) =>
            patch({
              direction,
              ...(campaign.heading === 'hidden' &&
                !direction?.cta && { horizontal: undefined, vertical: undefined }),
            })
          }
        />
      )}
    </fieldset>
  );
}
