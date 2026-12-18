import type { resolveBlockStyle } from '../../lib/brand-global-style';
import type { ReactNode } from 'react';
import { photoTextColumns } from '../../lib/brand-page';
import type { BrandPageBlock } from '../../lib/brand-page';
import type { CSSProperties } from 'react';

export function compositionAttributes(
  block: BrandPageBlock,
  selectedID?: string,
  style?: ReturnType<typeof resolveBlockStyle>,
) {
  return {
    'data-block-id': block.id,
    'data-brand-block': block.type,
    'data-layout': block.layout,
    'data-mobile-order': block.composition?.mobile_order,
    'data-spacing': style?.spacing || block.composition?.spacing,
    'data-mobile-spacing': style?.mobileSpacing,
    'data-button-style': style?.button,
    'data-mobile-button-style': style?.mobileButton,
    'data-vertical': block.composition?.vertical,
    'data-text-width': block.composition?.text_width,
    'data-align': block.content.align || undefined,
    'data-preview-selected': block.id === selectedID || undefined,
  };
}

export type PairColumns =
  'equal' | 'wide-photo' | 'wide-text' | 'narrow-photo' | (typeof photoTextColumns)[number];

export function CompositionPair({
  visual,
  copy,
  flow,
  columns,
}: {
  visual: ReactNode;
  copy: ReactNode;
  flow: 'visual-left' | 'visual-right' | 'visual-first' | 'text-first';
  columns?: PairColumns;
}) {
  const image = visual && <div className="composition-pair__visual">{visual}</div>;
  const text = copy && <div className="composition-pair__copy">{copy}</div>;
  const reverse = flow === 'visual-right' || flow === 'text-first';
  const share =
    columns && photoTextColumns.includes(columns as (typeof photoTextColumns)[number])
      ? Number(columns.slice(-2))
      : 0;
  const photoShare = columns?.startsWith('text-') ? 100 - share : share;
  const first = reverse ? 100 - photoShare : photoShare;
  const style = share
    ? ({
        '--pair-first': `${first}fr`,
        '--pair-second': `${100 - first}fr`,
      } as CSSProperties)
    : undefined;
  return (
    <div
      className="composition-pair"
      data-flow={flow}
      data-proportions={columns}
      style={style}
      data-single={!visual || !copy || undefined}
    >
      {reverse ? text : image}
      {reverse ? image : text}
    </div>
  );
}
