import { useLayoutEffect, useRef, useState } from 'react';
import { sectionID } from './LocalSection';
import css from './local-handle.css?inline';

type Gesture = { pointer: number; start: number; y: number; frame?: number; target?: number };

// Keep the handle in the parent frame so pointer capture also works over
// the script-disabled WebKit preview. All measurements below are in CSS pixels.
export function LocalHandle({
  doc,
  scale,
  ids,
  move,
  edit,
}: {
  doc: Document;
  scale: number;
  ids: string[];
  move: (index: number) => void;
  edit: () => void;
}) {
  const handle = useRef<HTMLButtonElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [line, setLine] = useState<number>();
  function stop() {
    const drag = gesture.current;
    if (drag?.frame) cancelAnimationFrame(drag.frame);
    gesture.current = null;
    setLine(undefined);
  }
  useLayoutEffect(() => {
    const button = handle.current!;
    const block = doc.querySelector<HTMLElement>('[data-block-id="' + sectionID + '"]');
    if (!block) return;
    block.style.setProperty('--grip-space', 52 / scale + 'px');
    function place() {
      if (gesture.current) return;
      const photo = block!.querySelector('.local-picture');
      const rect = (photo ?? block!).getBoundingClientRect();
      button.style.left = rect.left * scale + 8 + 'px';
      const inset = (doc.querySelector('.header')?.getBoundingClientRect().bottom ?? 0) * scale;
      const top = Math.max(inset, rect.top * scale) + 6;
      button.hidden = top + 40 > Math.min(rect.bottom, doc.documentElement.clientHeight) * scale;
      button.style.top = top + 'px';
    }
    const observer = new ResizeObserver(place);
    const changes = new MutationObserver(place);
    changes.observe(block, { attributes: true, childList: true, subtree: true });
    observer.observe(doc.body);
    observer.observe(block);
    doc.addEventListener('scroll', place);
    place();
    return () => {
      changes.disconnect();
      block.style.removeProperty('--grip-space');
      observer.disconnect();
      doc.removeEventListener('scroll', place);
      if (gesture.current?.frame) cancelAnimationFrame(gesture.current.frame);
      gesture.current = null;
    };
  }, [doc, scale, ids]);
  function track() {
    const drag = gesture.current;
    const frame = handle.current?.parentElement;
    if (!drag || !frame) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    const bounds = frame.getBoundingClientRect();
    const y = drag.y - bounds.top;
    const step = y < 42 ? -15 : y > bounds.height - 42 ? 15 : 0;
    if (step) doc.scrollingElement?.scrollBy({ top: step / scale, behavior: 'instant' });
    const blocks = [...doc.querySelectorAll<HTMLElement>('[data-block-id]')].filter((el) =>
      ids.includes(el.dataset.blockId!),
    );
    const next = blocks.find((el) => {
      const rect = el.getBoundingClientRect();
      return y < (rect.top + rect.height / 2) * scale;
    });
    const last = blocks.at(-1);
    if (last) {
      drag.target = next
        ? ids.indexOf(next.dataset.blockId!)
        : ids.indexOf(last.dataset.blockId!) + 1;
      const edge = next ? next.getBoundingClientRect().top : last.getBoundingClientRect().bottom;
      setLine(Math.max(3, Math.min(bounds.height - 3, edge * scale)));
    }
    drag.frame = requestAnimationFrame(track);
  }
  return (
    <>
      <style>{css}</style>
      <button
        type="button"
        ref={handle}
        className="local-handle"
        title="Потяните за ручку или нажмите для редактирования"
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          gesture.current = { pointer: event.pointerId, start: event.clientY, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const drag = gesture.current;
          if (!drag || event.pointerId !== drag.pointer) return;
          drag.y = event.clientY;
          if (drag.frame || Math.abs(drag.y - drag.start) > 4) track();
        }}
        onPointerUp={(event) => {
          const drag = gesture.current;
          if (!drag || event.pointerId !== drag.pointer) return;
          if (drag.frame) {
            drag.y = event.clientY;
            track();
          }
          stop();
          if (drag.target !== undefined) move(drag.target);
          else edit();
        }}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onClick={(event) => {
          if (event.detail === 0) edit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') stop();
        }}
      >
        <span aria-hidden="true">⠿</span> Своя секция · Изменить
      </button>
      {line !== undefined && <div className="local-line" style={{ top: line }} />}
    </>
  );
}
