import type { Surface } from '../../lib/brand-surface';

export function SurfaceControl({
  label,
  value,
  change,
  disabled,
  inherited,
}: {
  label: string;
  value?: Surface;
  change: (value?: Surface) => void;
  disabled?: boolean;
  inherited?: Surface;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select
        aria-label={label}
        disabled={disabled}
        value={value ?? ''}
        onChange={(event) => change((event.target.value as Surface) || undefined)}
      >
        <option value="">
          Наследовать
          {inherited ? ' · ' + (inherited === 'standard' ? 'Обычный' : 'Liquid Glass') : ''}
        </option>
        <option value="standard">Обычный</option>
        <option value="liquid-glass">Liquid Glass</option>
      </select>
    </label>
  );
}
