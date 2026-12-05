import type { BlockType, BrandPageBlock, BrandPageConfig } from './brand-page';

export const spacingTokens = {
  compact: 'Компактные',
  default: 'Стандартные',
  spacious: 'Просторные',
} as const;
export const buttonTokens = { filled: 'Заливка', outline: 'Контур', soft: 'Мягкий фон' } as const;

export type GlobalStyle = {
  spacing?: keyof typeof spacingTokens;
  button?: keyof typeof buttonTokens;
};
export type BlockStyle = { button?: GlobalStyle['button']; mobile?: GlobalStyle };

export function supportsStorefrontButtons(type: BlockType) {
  return type === 'products' || type === 'horizontal-gallery';
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalToken = (value: unknown, tokens: object) =>
  value === undefined ||
  value === '' ||
  (typeof value === 'string' && Object.hasOwn(tokens, value));

export function validGlobalStyle(value: unknown): value is GlobalStyle {
  return (
    isObject(value) &&
    Object.keys(value).every((key) => key === 'spacing' || key === 'button') &&
    optionalToken(value.spacing, spacingTokens) &&
    optionalToken(value.button, buttonTokens)
  );
}

export function validBlockStyle(value: unknown, type: BlockType): value is BlockStyle {
  if (
    !isObject(value) ||
    !Object.keys(value).every((key) => key === 'button' || key === 'mobile') ||
    !optionalToken(value.button, buttonTokens) ||
    (value.mobile !== undefined && !validGlobalStyle(value.mobile))
  )
    return false;
  const mobile = value.mobile as GlobalStyle | undefined;
  return (
    ((!value.button && !mobile?.button) || supportsStorefrontButtons(type)) &&
    (!mobile?.spacing || type !== 'hero')
  );
}

export function resolveBlockStyle(config: BrandPageConfig, block: BrandPageBlock) {
  const tokens = config.schema_version === 5 ? config.style : undefined;
  return {
    spacing: block.composition?.spacing || (block.type !== 'hero' ? tokens?.spacing : undefined),
    button: supportsStorefrontButtons(block.type)
      ? block.style?.button || tokens?.button
      : undefined,
    mobileSpacing: block.style?.mobile?.spacing || undefined,
    mobileButton: block.style?.mobile?.button || undefined,
  };
}
