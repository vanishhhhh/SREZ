import { expect, it } from 'vitest';
import { defaultBrandPage, readBrandPageConfig } from '../../lib/brand-page';
import { planDrop } from './planDrop';

function options(): Parameters<typeof planDrop>[0] {
  return {
    variant: 'collection',
    config: defaultBrandPage(),
    addable: ['custom-section', 'collection', 'shop-look'],
    insertIndex: 0,
    library: [24, 36],
    productIDs: [4, 3, 7, 9],
    blocked: '',
  };
}

for (const variant of ['collection', 'look'] as const) {
  it('creates a valid editable ' + variant + ' pair without changing the source', () => {
    const input = options();
    input.variant = variant;
    const next = planDrop(input).create!();
    expect(readBrandPageConfig(next)).toEqual(next);
    expect(next.schema_version).toBe(2);
    expect(next.blocks[0].custom?.photo).toBe(24);
    if (variant === 'look')
      expect(next.blocks[1].look).toMatchObject({
        photo: 36,
        pins: [{ product_id: 4, x: 0.5, y: 0.5 }],
      });
    else expect(next.blocks[1].content.product_ids).toEqual([4, 3, 7]);
    expect(next.blocks.slice(2)).toEqual(input.config.blocks);
    expect(input.config).toEqual(defaultBrandPage());
  });
  it('rejects duplicate or gated members of the ' + variant + ' pair atomically', () => {
    const input = options();
    input.variant = variant;
    const pair = planDrop(input).create!().blocks.slice(0, 2);
    for (const block of pair) {
      const config = {
        ...input.config,
        schema_version: 2 as const,
        blocks: [...input.config.blocks, block],
      };
      const previous = structuredClone(config);
      const duplicate = planDrop({ ...input, config });
      expect(duplicate.reason).toContain('уже есть');
      expect(duplicate.create).toBeUndefined();
      expect(config).toEqual(previous);
      const limited = planDrop({
        ...input,
        addable: input.addable.filter((t) => t !== block.type),
      });
      expect(limited.reason).toContain('отключено');
      expect(limited.create).toBeUndefined();
    }
  });
}

it('needs both slots and all starter assets', () => {
  const input = options();
  input.config.schema_version = 2;
  for (let i = 0; i < 15; i++)
    input.config.blocks.push({
      id: 'extra-' + i,
      type: 'text',
      layout: 'text',
      content: { source: 'editorial', text: 'A' },
    });
  const previous = structuredClone(input.config);
  expect(planDrop(input).reason).toContain('два свободных');
  expect(planDrop(input).create).toBeUndefined();
  expect(input.config).toEqual(previous);
  input.config.blocks.pop();
  expect(planDrop(input).create!().blocks).toHaveLength(20);
  expect(planDrop({ ...input, productIDs: [] }).create).toBeUndefined();
  expect(planDrop({ ...input, variant: 'look', library: [1] }).create).toBeUndefined();
  expect(planDrop({ ...input, blocked: 'Загрузка' }).create).toBeUndefined();
});
