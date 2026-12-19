import { describe, expect, it } from 'vitest';
import {
  defaultBrandPage,
  readBrandPageConfig,
  type BrandPageEditorState,
} from '../../lib/brand-page';
import {
  planStarterTemplate,
  starterTemplates,
  starterTemplateReason,
} from './planStarterTemplate';

function options(max = 3) {
  const config = defaultBrandPage();
  config.appearance.accent_color = '#334455';
  const saved: BrandPageEditorState = {
    draft: structuredClone(config),
    revision: 0,
    published: null,
    published_revision: null,
    media_ids: [],
    max_write_version: max,
    video_writes: false,
    look_writes: false,
    collection_writes_enabled: false,
    custom_section_writes: false,
  };
  return { config, saved };
}

describe('starter page planning', () => {
  for (const maximum of [1, 2, 3, 4, 5])
    for (const template of starterTemplates) {
      it(`validates ${template.id} within the V${maximum} write gate`, () => {
        const input = options(maximum),
          before = JSON.stringify(input);
        const plan = planStarterTemplate(template.id, input);
        expect(plan.reason).toBe('');
        expect(plan.preview).toBeDefined();
        expect(readBrandPageConfig(plan.preview)).toEqual(plan.preview);
        expect(plan.preview!.schema_version).toBeLessThanOrEqual(maximum);
        expect(JSON.stringify(input)).toBe(before);
        const next = plan.create!();
        expect(readBrandPageConfig(next)).toEqual(next);
        expect(next.appearance).toEqual(input.config.appearance);
        expect(next.phone_layout).toBeUndefined();
        expect(new Set(next.blocks.map((block) => block.id)).size).toBe(next.blocks.length);
        expect(next.blocks.every((block) => /^[a-z][a-z0-9-]{0,39}$/.test(block.id))).toBe(true);
        expect(
          next.blocks.every((block) =>
            ['hero', 'story', 'products', 'contacts'].includes(block.type),
          ),
        ).toBe(true);
        expect(
          next.blocks.every(
            (block) =>
              !block.content.product_ids &&
              !block.content.images &&
              !block.video &&
              !block.look &&
              !block.custom,
          ),
        ).toBe(true);
        expect(JSON.stringify(input)).toBe(before);
      });
    }
  it('creates three distinct compositions without changing the saved snapshot', () => {
    for (const maximum of [1, 2, 3, 4, 5]) {
      const input = options(maximum);
      const configurations = starterTemplates.map(
        (template) => planStarterTemplate(template.id, input).preview,
      );
      expect(new Set(configurations.map((config) => JSON.stringify(config))).size).toBe(3);
      expect(configurations[1]!.blocks[0].type).toBe('products');
      expect(configurations[2]!.blocks.some((block) => block.type === 'story')).toBe(true);
      expect(input.saved.revision).toBe(0);
    }
  });
  it('refuses existing, modified, recovered and phone drafts', () => {
    const cases = [
      (input: ReturnType<typeof options>) => {
        input.saved.revision = 1;
      },
      (input: ReturnType<typeof options>) => {
        input.saved.published = defaultBrandPage();
      },
      (input: ReturnType<typeof options>) => {
        input.config.blocks.reverse();
      },
      (input: ReturnType<typeof options>) => {
        input.saved.draft.blocks.reverse();
      },
      (input: ReturnType<typeof options>) => {
        input.config.appearance.text_color = '#444';
      },
      (input: ReturnType<typeof options>) => {
        input.config.phone_layout = { mode: 'separate', block_ids: [] };
      },
      (input: ReturnType<typeof options>) => {
        input.saved.draft.phone_layout = { mode: 'shared', block_ids: ['products'] };
      },
    ];
    for (const change of cases) {
      const input = options();
      change(input);
      const before = JSON.stringify(input);
      for (const template of starterTemplates) {
        const plan = planStarterTemplate(template.id, input);
        expect(plan.reason).not.toBe('');
        expect(plan.create).toBeUndefined();
        expect(plan.preview).toBeUndefined();
      }
      expect(JSON.stringify(input)).toBe(before);
    }
    expect(starterTemplateReason({ ...options(), recovered: true })).not.toBe('');
    expect(
      planStarterTemplate('minimal', { ...options(), blocked: 'Загрузка фото' }).create,
    ).toBeUndefined();
  });
});
