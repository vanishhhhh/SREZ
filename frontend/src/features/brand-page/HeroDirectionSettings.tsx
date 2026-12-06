import { Field } from '../../components/ui';
import { buttonTokens } from '../../lib/brand-global-style';
import { heroTokens } from '../../lib/brand-visual-identity';
import type {
  BrandPageCampaign,
  HeroDirection,
  HeroTreatment,
} from '../../lib/brand-visual-identity';
import { StyleToken } from './GlobalStyleSettings';

const labels: Record<string, string> = {
  start: 'Слева',
  center: 'По центру',
  end: 'Справа',
  top: 'Сверху',
  bottom: 'Снизу',
  srez: 'Manrope',
  serif: 'С засечками',
  sans: 'Без засечек',
  mono: 'Моноширинный',
  small: 'Малый',
  medium: 'Средний',
  large: 'Крупный',
  regular: 'Обычная',
  bold: 'Жирная',
  tight: 'Узкий',
  normal: 'Обычный',
  wide: 'Широкий',
  ...buttonTokens,
};
const fields = {
  horizontal: 'Положение по горизонтали',
  vertical: 'Положение по вертикали',
  align: 'Выравнивание текста',
  font: 'Шрифт заголовка',
  size: 'Размер заголовка',
  weight: 'Насыщенность заголовка',
  tracking: 'Трекинг заголовка',
  cta_align: 'Положение кнопки',
  button: 'Стиль кнопки',
} as const;

export function HeroDirectionSettings({
  campaign,
  photo,
  change,
}: {
  campaign: BrandPageCampaign;
  photo: boolean;
  change: (direction: HeroDirection | undefined) => void;
}) {
  const direction = campaign.direction;
  const hasHeading = campaign.heading === 'brand' || campaign.heading === 'custom';
  const desktop = direction?.desktop;
  const mobile = direction?.mobile;
  function save(next: HeroDirection) {
    change(next.cta !== undefined || next.desktop || next.mobile ? next : undefined);
  }
  function patch(device: 'desktop' | 'mobile', update: HeroTreatment) {
    const next = { ...direction?.[device], ...update };
    save({
      ...direction,
      [device]: Object.values(next).some((value) => value !== undefined) ? next : undefined,
    });
  }
  function options(device: 'desktop' | 'mobile', keys: (keyof typeof fields)[]) {
    return keys.map((key) => (
      <StyleToken<string>
        key={key}
        label={fields[key] + (device === 'mobile' ? ' на телефоне' : '')}
        choices={Object.fromEntries(
          heroTokens[key].map((token) => [token, labels[token] || token]),
        )}
        value={direction?.[device]?.[key]}
        fallback={device === 'mobile' ? 'Как на компьютере' : 'Наследовать'}
        change={(value) => patch(device, { [key]: value })}
      />
    ));
  }
  function overlayColor(device: 'desktop' | 'mobile') {
    const value = direction?.[device]?.overlay_color;
    return (
      <Field label={device === 'desktop' ? 'Цвет затемнения' : 'Цвет затемнения на телефоне'}>
        <input
          type="color"
          value={value || desktop?.overlay_color || '#000000'}
          onChange={(event) => patch(device, { overlay_color: event.target.value })}
        />
        {value && (
          <button
            type="button"
            className="text-link"
            onClick={() => patch(device, { overlay_color: undefined })}
          >
            Восстановить цвет затемнения
          </button>
        )}
      </Field>
    );
  }
  const headingFields = ['align', 'font', 'size', 'weight', 'tracking'] as const;
  return (
    <>
      {hasHeading && (
        <details className="brand-visual-controls">
          <summary>Оформление заголовка</summary>
          {options('desktop', [...headingFields])}
        </details>
      )}
      {photo && (
        <details className="brand-visual-controls">
          <summary>Цвет затемнения фото</summary>
          {overlayColor('desktop')}
          <p className="field__hint">
            Проверьте контраст заголовка на обоих размерах. Для светлой фотографии увеличьте
            затемнение.
          </p>
        </details>
      )}
      <details className="brand-visual-controls">
        <summary>Призыв к действию</summary>
        <label>
          <input
            type="checkbox"
            checked={direction?.cta !== undefined}
            onChange={(event) =>
              save({ ...direction, cta: event.target.checked ? 'Смотреть каталог' : undefined })
            }
          />{' '}
          Показывать кнопку каталога
        </label>
        {direction?.cta !== undefined && (
          <>
            <Field label="Надпись кнопки каталога">
              <input
                maxLength={48}
                value={direction.cta}
                onChange={(event) => save({ ...direction, cta: event.target.value })}
              />
            </Field>
            {options('desktop', ['cta_align', 'button'])}
          </>
        )}
      </details>
      <details className="brand-visual-controls">
        <summary>Мобильное оформление</summary>
        {options('mobile', [
          'horizontal',
          'vertical',
          ...(hasHeading ? headingFields : []),
          ...(direction?.cta !== undefined ? (['cta_align', 'button'] as const) : []),
        ])}
        {photo && (
          <>
            {overlayColor('mobile')}
            <Field label="Затемнение фото на телефоне">
              <input
                type="range"
                min={0}
                max={80}
                value={mobile?.overlay ?? campaign.overlay ?? 0}
                onChange={(event) => patch('mobile', { overlay: Number(event.target.value) })}
              />
              {mobile?.overlay !== undefined && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => patch('mobile', { overlay: undefined })}
                >
                  Как на компьютере · затемнение
                </button>
              )}
            </Field>
          </>
        )}
      </details>
    </>
  );
}
