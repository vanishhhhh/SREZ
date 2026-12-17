import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Field, Media } from '../../components/ui';
import type { ProductCard } from '../../lib/types';
import css from './look-pins.css?inline';

type Point = { x: number; y: number };
export type Pins = Partial<Record<number, Point>>;
type Props = { items: ProductCard[]; pins: Pins };

export function PinEditor({
  expanded,
  photo,
  items,
  pins,
  change,
}: Props & { expanded?: boolean; photo: number; change: (pins: Pins) => void }) {
  const [choice, choose] = useState<number>();
  const id = items.find((item) => item.id === choice)?.id ?? items[0]?.id;
  if (!id) return null;
  const point = pins[id];
  function put(x: number, y: number) {
    choose(id);
    change({ ...pins, [id]: { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) } });
  }
  return (
    <details className="pin-editor" open={expanded}>
      <style>{css}</style>
      <summary>Метки на фото</summary>
      <Field label="Вещь для метки">
        <select value={id} onChange={(event) => choose(Number(event.target.value))}>
          {items.map((item, i) => (
            <option key={item.id} value={item.id}>
              {i + 1}. {item.name}
            </option>
          ))}
        </select>
      </Field>
      <p>
        Нажмите на фото, чтобы поставить или переместить метку. Для точной настройки используйте
        стрелки.
      </p>
      <button
        type="button"
        className="pin-source"
        aria-label="Поставить метку на фото"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!event.detail) {
            if (!point) put(0.5, 0.5);
            return;
          }
          put((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
        }}
        onKeyDown={(event) => {
          const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
          const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
          if (!dx && !dy) return;
          event.preventDefault();
          put((point?.x ?? 0.5) + dx * 0.01, (point?.y ?? 0.5) + dy * 0.01);
        }}
      >
        <Media authenticated eager src={'/media/assets/' + photo + '/content'} alt="" />
        {items.map((item, i) => {
          const pin = pins[item.id];
          return (
            pin && (
              <span
                key={item.id}
                className="look-pin"
                data-current={id === item.id}
                style={{ left: pin.x * 100 + '%', top: pin.y * 100 + '%' }}
              >
                {i + 1}
              </span>
            )
          );
        })}
      </button>
      {point && items.some((item) => !pins[item.id]) && (
        <Field label="Перенести метку на">
          <select
            value=""
            onChange={(event) => {
              const target = Number(event.target.value);
              const next = { ...pins, [target]: point };
              delete next[id];
              choose(target);
              change(next);
            }}
          >
            <option value="" disabled>
              Выберите другую вещь
            </option>
            {items.map(
              (item, i) =>
                !pins[item.id] && (
                  <option key={item.id} value={item.id}>
                    {i + 1}. {item.name}
                  </option>
                ),
            )}
          </select>
        </Field>
      )}
      {point && (
        <Button
          variant="ghost"
          onClick={() => {
            const next = { ...pins };
            delete next[id];
            change(next);
          }}
        >
          Убрать метку
        </Button>
      )}
      <p>Метки за границами кадра скрыты.</p>
    </details>
  );
}

// Project normalized source coordinates through the same cover crop as the image.
export function project(pin: Point, image: HTMLImageElement, rect: DOMRect, vertical: number) {
  const zoom = Math.max(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const w = image.naturalWidth * zoom,
    h = image.naturalHeight * zoom;
  const x = pin.x * w + (rect.width - w) / 2,
    y = pin.y * h + (rect.height - h) * vertical;
  if (x < 0 || x > rect.width || y < 0 || y > rect.height) return;
  return { x: rect.left + x, y: rect.top + y };
}

export function PreviewPins({
  doc,
  scale,
  items,
  pins,
  active,
  activate,
}: Props & { doc: Document; scale: number; active?: number; activate: (id: number) => void }) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const buttons = layer.current!.querySelectorAll<HTMLButtonElement>('button');
    let frame: number;
    // Script-disabled WebKit frames can suppress scroll and image load events.
    function place() {
      const img = doc.querySelector<HTMLImageElement>('.local-look .look-photo img');
      const rect = img?.getBoundingClientRect();
      const inset = doc.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
      const position = img && doc.defaultView?.getComputedStyle(img).objectPosition;
      const vertical = position ? parseFloat(position.split(' ')[1]) / 100 : 0.5;
      buttons.forEach((button) => {
        const pin = pins[Number(button.dataset.pin)];
        const p =
          pin && img?.naturalWidth && rect?.width ? project(pin, img, rect, vertical) : undefined;
        if (!p || p.y < inset || p.y > doc.documentElement.clientHeight) {
          if (!button.hidden) button.hidden = true;
          return;
        }
        if (button.hidden) button.hidden = false;
        const left = Math.round(p.x * scale) + 'px',
          top = Math.round(p.y * scale) + 'px';
        if (button.style.left !== left) button.style.left = left;
        if (button.style.top !== top) button.style.top = top;
      });
      frame = requestAnimationFrame(place);
    }
    place();
    return () => cancelAnimationFrame(frame);
  }, [doc, scale, pins, items]);
  return (
    <div className="preview-pins" ref={layer}>
      <style>{css}</style>
      {items.map(
        (item, i) =>
          pins[item.id] && (
            <button
              key={item.id}
              data-pin={item.id}
              className="look-pin"
              type="button"
              aria-label={'Метка ' + (i + 1) + ': ' + item.name}
              aria-pressed={active === item.id}
              onClick={() => {
                activate(item.id);
                // Focus the row before scrolling can hide its pin. Preview links remain inert.
                const row = doc.querySelector<HTMLElement>('[data-look-item="' + item.id + '"]');
                row
                  ?.querySelector<HTMLButtonElement>('.look-select')
                  ?.focus({ preventScroll: true });
                row?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
              }}
            >
              {i + 1}
            </button>
          ),
      )}
    </div>
  );
}
