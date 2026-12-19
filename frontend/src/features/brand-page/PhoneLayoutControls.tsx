import { Field } from '../../components/ui';
import { brandPageBlocks, type BrandPageConfig, type PhoneLayout } from '../../lib/brand-page';

export function PhoneLayoutControls({
  config,
  disabled,
  change,
}: {
  config: BrandPageConfig;
  disabled: boolean;
  change: (layout: PhoneLayout) => void;
}) {
  const layout = config.phone_layout;
  const separate = layout?.mode === 'separate';
  const remaining = config.blocks.filter((b) => !layout?.block_ids.includes(b.id));
  return (
    <div className="studio-inspector">
      {separate && (
        <>
          <p className="field__hint">
            Порядок меняется только на телефоне. Содержимое блоков общее.
          </p>
          {remaining.length > 0 && (
            <Field label="Добавить на телефон">
              <select
                disabled={disabled}
                value=""
                onChange={(event) => {
                  const id = event.currentTarget.value;
                  if (id) change({ ...layout, block_ids: [...layout.block_ids, id] });
                }}
              >
                <option value="">Выберите блок</option>
                {remaining.map((b) => (
                  <option key={b.id} value={b.id}>
                    {config.blocks.indexOf(b) + 1}. {brandPageBlocks[b.type].label}{' '}
                    {b.content.title}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}
    </div>
  );
}
