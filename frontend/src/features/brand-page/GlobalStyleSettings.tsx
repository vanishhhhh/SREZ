import { Field } from '../../components/ui';
import {
  buttonTokens,
  spacingTokens,
  supportsStorefrontButtons,
} from '../../lib/brand-global-style';
import type { BlockStyle, GlobalStyle } from '../../lib/brand-global-style';
import type { BrandPageBlock } from '../../lib/brand-page';

export function StyleToken<K extends string>({
  label,
  choices,
  value,
  fallback,
  change,
}: {
  label: string;
  choices: Record<K, string>;
  value: K | undefined;
  fallback: string;
  change: (value: K | undefined) => void;
}) {
  return (
    <Field label={label}>
      <select
        value={value || ''}
        onChange={(event) => change((event.target.value || undefined) as K | undefined)}
      >
        <option value="">{fallback}</option>
        {(Object.keys(choices) as K[]).map((token) => (
          <option value={token} key={token}>
            {choices[token]}
          </option>
        ))}
      </select>
    </Field>
  );
}

function cleanStyle(value: GlobalStyle): GlobalStyle | undefined {
  return value.spacing || value.button ? value : undefined;
}

export function GlobalStyleSettings({
  value,
  change,
}: {
  value?: GlobalStyle;
  change: (value: GlobalStyle | undefined) => void;
}) {
  return (
    <fieldset className="editorial-image-settings">
      <legend>Интервалы и кнопки</legend>
      <StyleToken
        label="Общие отступы секций"
        choices={spacingTokens}
        value={value?.spacing}
        fallback="По умолчанию для каждого блока"
        change={(spacing) => change(cleanStyle({ ...value, spacing }))}
      />
      <StyleToken
        label="Общий вид кнопок"
        choices={buttonTokens}
        value={value?.button}
        fallback="По умолчанию для витрины"
        change={(button) => change(cleanStyle({ ...value, button }))}
      />
    </fieldset>
  );
}

export function BlockStyleSettings({
  block,
  global,
  change,
}: {
  block: BrandPageBlock;
  global?: GlobalStyle;
  change: (style: BlockStyle | undefined) => void;
}) {
  const buttons = supportsStorefrontButtons(block.type);
  const local = block.style;
  const inheritedSpacing = block.composition?.spacing || global?.spacing;
  const inheritedButton = local?.button || global?.button;
  const reset = (next: BlockStyle) => change(next.button || next.mobile ? next : undefined);
  const mobile = (patch: GlobalStyle) =>
    reset({ ...local, mobile: cleanStyle({ ...local?.mobile, ...patch }) });
  if (block.type === 'hero') return null;
  return (
    <fieldset className="editorial-image-settings">
      <legend>Оформление блока</legend>
      {buttons && (
        <StyleToken
          label="Вид кнопок блока"
          choices={buttonTokens}
          value={local?.button}
          fallback={
            global?.button
              ? 'Из стиля страницы · ' + buttonTokens[global.button]
              : 'По умолчанию для витрины'
          }
          change={(button) => reset({ ...local, button })}
        />
      )}
      <details>
        <summary>На телефоне{local?.mobile ? ' · Изменено' : ' · Как на компьютере'}</summary>
        <StyleToken
          label="Отступы на телефоне"
          choices={spacingTokens}
          value={local?.mobile?.spacing}
          fallback={
            inheritedSpacing
              ? 'Как на компьютере · ' + spacingTokens[inheritedSpacing]
              : 'Как на компьютере'
          }
          change={(spacing) => mobile({ spacing })}
        />
        {buttons && (
          <StyleToken
            label="Вид кнопок на телефоне"
            choices={buttonTokens}
            value={local?.mobile?.button}
            fallback={
              inheritedButton
                ? 'Как на компьютере · ' + buttonTokens[inheritedButton]
                : 'Как на компьютере'
            }
            change={(button) => mobile({ button })}
          />
        )}
      </details>
    </fieldset>
  );
}
