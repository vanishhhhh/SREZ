import { useState } from 'react';
import { Button, Notice } from '../../components/ui';
import { SiteHeader } from '../../components/SiteHeader';
import type { Brand } from '../../lib/types';
import { StudioDialog } from './StudioDialog';
import { BlockDiagram } from './BlockLibrary';
import { BrandPageRenderer, type useBrandPageProducts } from './BrandPageRenderer';
import { PreviewViewport } from './PreviewViewport';
import { planStarterTemplate, starterTemplates, type StarterTemplate } from './planStarterTemplate';
import type { BrandPageConfig, BrandPageEditorState } from '../../lib/brand-page';
import './starter-templates.css';

export function StarterTemplatePicker({
  brand,
  config,
  saved,
  recovered,
  blocked,
  products,
  apply,
  close,
}: {
  brand: Brand;
  config: BrandPageConfig;
  saved: BrandPageEditorState;
  recovered: boolean;
  blocked: string;
  products: ReturnType<typeof useBrandPageProducts>;
  apply: (template: StarterTemplate) => void;
  close: () => void;
}) {
  const [selected, setSelected] = useState<StarterTemplate>('minimal');
  const [device, setDevice] = useState<'desktop' | 'mobile'>(() =>
    window.matchMedia('(max-width: 760px)').matches ? 'mobile' : 'desktop',
  );
  const options = { config, saved, recovered, blocked };
  const plan = planStarterTemplate(selected, options);
  const name = starterTemplates.find((item) => item.id === selected)!.name;
  return (
    <StudioDialog title="Шаблоны страницы" close={close}>
      <div className="studio-template-picker">
        <div className="studio-template-options" role="group" aria-label="Шаблоны страницы">
          {starterTemplates.map((template) => {
            const candidate = planStarterTemplate(template.id, options);
            return (
              <button
                key={template.id}
                type="button"
                className="studio-template-card"
                aria-pressed={selected === template.id}
                aria-label={'Предпросмотр шаблона «' + template.name + '»'}
                onClick={() => setSelected(template.id)}
              >
                <span
                  className="studio-template-thumbnail"
                  data-template={template.id}
                  aria-hidden="true"
                >
                  <span>{brand.name}</span>
                  {(candidate.preview?.blocks ?? []).map((block) => (
                    <BlockDiagram key={block.id} type={block.type} />
                  ))}
                </span>
                <span>
                  <strong>{template.name}</strong>
                  <small>{template.description}</small>
                </span>
              </button>
            );
          })}
        </div>
        <section className="studio-template-preview" aria-label={'Предпросмотр: ' + name}>
          <div
            className="studio-template-devices"
            role="group"
            aria-label="Размер предпросмотра шаблона"
          >
            <Button
              variant="ghost"
              aria-pressed={device === 'desktop'}
              onClick={() => setDevice('desktop')}
            >
              Компьютер
            </Button>
            <Button
              variant="ghost"
              aria-pressed={device === 'mobile'}
              onClick={() => setDevice('mobile')}
            >
              Телефон
            </Button>
          </div>
          {plan.preview && (
            <PreviewViewport key={selected} onEscape={close} device={device} fullscreen={false}>
              <SiteHeader brand={brand} config={plan.preview} preview />
              <main>
                <BrandPageRenderer
                  brand={brand}
                  config={plan.preview}
                  products={products}
                  onPage={() => {}}
                  preview={device}
                />
              </main>
            </PreviewViewport>
          )}
          <Notice error>{plan.reason}</Notice>
        </section>
      </div>
      <footer className="studio-template-actions">
        <small>Страница изменится после публикации.</small>
        <Button variant="ghost" onClick={close}>
          Назад
        </Button>
        <Button disabled={!plan.create} onClick={() => apply(selected)}>
          Применить шаблон
        </Button>
      </footer>
    </StudioDialog>
  );
}
