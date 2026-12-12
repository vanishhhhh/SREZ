import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import css from './local-handle.css?inline';

type Gesture = {
  id: string;
  pointer: number;
  start: number;
  x: number;
  y: number;
  frame?: number;
  target?: number;
};

function contains(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

// One input layer in the parent keeps pointer capture across the sandbox boundary.
export function LocalHandles({
  doc,
  scale,
  ids,
  labels,
  move,
  edit,
}: {
  doc: Document;
  scale: number;
  ids: string[];
  labels: string[];
  move: (from: number, to: number) => void;
  edit: (id: string) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [line, setLine] = useState<number>();
  function stop() {
    const drag = gesture.current;
    if (drag?.frame) cancelAnimationFrame(drag.frame);
    gesture.current = null;
    setLine(undefined);
  }
  useLayoutEffect(() => {
    const overlay = surface.current!;
    const buttons = overlay.querySelectorAll<HTMLButtonElement>('[data-handle-id]');
    const blocks = ids.map((id) => doc.querySelector<HTMLElement>('[data-block-id="' + id + '"]'));
    function place() {
      const inset = doc.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
      const height = doc.documentElement.clientHeight;
      buttons.forEach((button, index) => {
        if (gesture.current?.id === ids[index]) return;
        const rect = blocks[index]?.getBoundingClientRect();
        if (!rect) {
          button.hidden = true;
          return;
        }
        const top = Math.max(inset, rect.top) * scale + 6;
        button.hidden = top + 40 > Math.min(rect.bottom, height) * scale;
        button.style.top = top + 'px';
        button.style.left = rect.left * scale + 6 + 'px';
      });
    }
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !gesture.current) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    }
    window.addEventListener('keydown', cancel, true);
    doc.addEventListener('keydown', cancel, true);
    const observer = new ResizeObserver(place);
    for (const block of blocks) if (block) observer.observe(block);
    // WebKit can suppress iframe scroll listeners. Sample one offset from the
    // parent and measure blocks only on a change, resize or drag completion.
    let offset = -1;
    let active: Gesture | null = null;
    let refresh: number;
    function watch() {
      const current = doc.scrollingElement?.scrollTop ?? 0;
      if (current !== offset || active !== gesture.current) {
        offset = current;
        active = gesture.current;
        place();
      }
      refresh = requestAnimationFrame(watch);
    }
    watch();
    return () => {
      cancelAnimationFrame(refresh);
      observer.disconnect();
      window.removeEventListener('keydown', cancel, true);
      doc.removeEventListener('keydown', cancel, true);
      stop();
    };
  }, [doc, scale, ids]);

  function track() {
    const drag = gesture.current;
    if (!drag || !surface.current) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    const bounds = surface.current.getBoundingClientRect();
    if (!contains(bounds, drag.x, drag.y)) {
      drag.target = undefined;
      setLine(undefined);
      return;
    }
    const y = drag.y - bounds.top;
    const step = y < 42 ? -15 : y > bounds.height - 42 ? 15 : 0;
    if (step) doc.scrollingElement?.scrollBy({ top: step / scale, behavior: 'instant' });
    const others = [...doc.querySelectorAll<HTMLElement>('[data-block-id]')].filter(
      (el) => el.dataset.blockId !== drag.id,
    );
    const next = others.find((el) => {
      const rect = el.getBoundingClientRect();
      return y < (rect.top + rect.height / 2) * scale;
    });
    const last = others.at(-1);
    if (last) {
      drag.target = next ? others.indexOf(next) : others.length;
      const edge = next ? next.getBoundingClientRect().top : last.getBoundingClientRect().bottom;
      setLine(Math.max(3, Math.min(bounds.height - 3, edge * scale)));
    }
    drag.frame = requestAnimationFrame(track);
  }

  return (
    <div ref={surface} className="local-handles">
      <style>{css}</style>
      {createPortal(
        <style>{`.brand-page-content [data-block-id]{border-block-start:${52 / scale}px solid transparent}`}</style>,
        doc.head,
      )}
      {ids.map((id, index) => (
        <button
          key={id}
          type="button"
          data-handle-id={id}
          className="local-handle"
          title="Потяните за ручку или нажмите для редактирования"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary || gesture.current) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            gesture.current = {
              id,
              pointer: event.pointerId,
              x: event.clientX,
              start: event.clientY,
              y: event.clientY,
            };
          }}
          onPointerMove={(event) => {
            const drag = gesture.current;
            if (!drag || event.pointerId !== drag.pointer) return;
            drag.x = event.clientX;
            drag.y = event.clientY;
            if (drag.frame || Math.abs(drag.y - drag.start) > 4) track();
          }}
          onPointerUp={(event) => {
            const drag = gesture.current;
            if (!drag || event.pointerId !== drag.pointer) return;
            if (!contains(surface.current!.getBoundingClientRect(), event.clientX, event.clientY)) {
              stop();
              return;
            }
            drag.x = event.clientX;
            drag.y = event.clientY;
            if (drag.frame || Math.abs(drag.y - drag.start) > 4) track();
            stop();
            if (drag.target !== undefined) move(index, drag.target);
            else if (!drag.frame) edit(id);
          }}
          onPointerCancel={stop}
          onLostPointerCapture={stop}
          onClick={(event) => {
            if (event.detail === 0) edit(id);
          }}
        >
          <span aria-hidden="true">⠿</span> {labels[index]} · Изменить
        </button>
      ))}
      {line !== undefined && <div className="local-line" style={{ top: line }} />}
    </div>
  );
}
