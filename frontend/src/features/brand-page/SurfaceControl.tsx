import type { Surface } from '../../lib/brand-surface';

export function SurfaceControl({
  label,
  value,
  change,
  disabled,
  inherited = 'standard',
  photo = false,
}: {
  label: string;
  value?: Surface;
  change: (value?: Surface) => void;
  disabled?: boolean;
  inherited?: Surface;
  photo?: boolean;
}) {
  const effective = value ?? inherited;
  const source = photo ? 'От блока' : 'По умолчанию';
  return (
    <div className="surface-choice" role="group" aria-label={label}>
      <div className="surface-choice__title">
        <span>{photo ? 'Рамка фото' : label}</span>
        <button
          type="button"
          disabled={disabled || !value}
          onClick={() => change(undefined)}
          aria-label={value ? 'Сбросить' : source}
          title={source + ' · ' + (inherited === 'standard' ? 'Обычное' : 'Liquid Glass')}
        >
          {value ? 'Сбросить' : source}
        </button>
      </div>
      <div className="surface-choice__options">
        {(['standard', 'liquid-glass'] as const).map((option) => (
          <button
            type="button"
            key={option}
            disabled={disabled}
            aria-pressed={option === effective}
            onClick={() => change(option)}
          >
            {option === 'standard' ? 'Обычное' : 'Liquid Glass'}
          </button>
        ))}
      </div>
    </div>
  );
}
