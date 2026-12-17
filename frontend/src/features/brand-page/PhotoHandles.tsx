import { useLayoutEffect, useRef } from 'react';
import type { BrandPageBlock } from '../../lib/brand-page';

export function photoSlots(block: BrandPageBlock) {
  return block.custom?.layout === 'Три колонки'
    ? block.custom.slots.filter((s) => s.image && s.photo)
    : [];
}

// Keep capture in the parent, including on WebKit's sandbox input layer.
export function PhotoHandles({
  doc,
  scale,
  blocks,
  move,
}: {
  doc: Document;
  scale: number;
  blocks: BrandPageBlock[];
  move: (id: string, from: number, to: number) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const commit = useRef(move);
  useLayoutEffect(() => {
    commit.current = move;
  });
  useLayoutEffect(() => {
    const root = surface.current!;
    const marker = root.querySelector('output')!;
    let drag:
      | {
          button: HTMLButtonElement;
          pointer: number;
          moved?: boolean;
          x: number;
          y: number;
          target?: number;
        }
      | undefined;
    const buttons = [...root.querySelectorAll('button')];
    const groups = new Map<string, HTMLElement[]>();
    const rails = new Set<HTMLElement>();
    function scan() {
      groups.clear();
      rails.clear();
      doc
        .querySelectorAll<HTMLElement>('[data-studio-photo],[data-section-photo]')
        .forEach((photo) => {
          const id = photo.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
          if (!id) return;
          const list = groups.get(id) ?? [];
          list[Number(photo.dataset.sectionPhoto ?? photo.dataset.studioPhoto)] = photo;
          groups.set(id, list);
          const rail = photo.closest<HTMLElement>('[data-studio-gallery]');
          if (rail) rails.add(rail);
        });
      place();
    }
    function place() {
      const top = doc.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
      for (const button of buttons) {
        if (button === drag?.button) continue;
        const photo = groups.get(button.dataset.block!)?.[Number(button.dataset.index)];
        const r = photo?.getBoundingClientRect();
        const rail = photo?.closest('[data-studio-gallery]')?.getBoundingClientRect();
        if (!r) {
          button.hidden = true;
          continue;
        }
        const x = Math.max(rail?.left ?? 0, r.left) * scale + 5;
        const y = Math.max(top, r.top) * scale + 5;
        button.hidden =
          x + 40 > Math.min(r.right, rail?.right ?? doc.documentElement.clientWidth) * scale ||
          y + 40 > Math.min(r.bottom, doc.documentElement.clientHeight) * scale;
        button.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      }
    }
    function cancel() {
      drag = undefined;
      marker.hidden = true;
      place();
    }
    function track(scroll: boolean) {
      if (!drag) return;
      const box = root.getBoundingClientRect();
      const x = (drag.x - box.left) / scale,
        y = (drag.y - box.top) / scale;
      marker.hidden = true;
      drag.target = undefined;
      if (x < 0 || y < 0 || x >= box.width / scale || y >= box.height / scale) return;
      const photos = groups.get(drag.button.dataset.block!) ?? [];
      const rail = photos[0]?.closest<HTMLElement>('[data-studio-gallery]');
      if (scroll) {
        const step = (v: number, size: number) =>
          v * scale < 28 ? -12 : v * scale > size - 28 ? 12 : 0;
        if (rail) {
          const r = rail.getBoundingClientRect();
          rail.scrollLeft += step(x - r.left, r.width * scale);
        }
        doc.scrollingElement?.scrollBy({ top: step(y, box.height), behavior: 'instant' });
      }
      const from = Number(drag.button.dataset.index);
      const to = photos.findIndex((photo) => {
        const r = photo?.getBoundingClientRect();
        return r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      });
      if (to < 0 || from === to) return;
      drag.target = to;
      const r = photos[to].getBoundingClientRect();
      const a = photos[from].getBoundingClientRect();
      const horizontal = r.top < a.bottom && r.bottom > a.top;
      const end = horizontal ? r.left > a.left : r.top > a.top;
      Object.assign(marker.style, {
        left:
          Math.min(box.width - 4, Math.max(0, (horizontal && end ? r.right : r.left) * scale)) +
          'px',
        top:
          Math.min(box.height - 4, Math.max(0, (!horizontal && end ? r.bottom : r.top) * scale)) +
          'px',
        width: horizontal ? '4px' : r.width * scale + 'px',
        height: horizontal ? r.height * scale + 'px' : '4px',
      });
      marker.hidden = false;
    }
    function start(e: PointerEvent) {
      if (!(e.target instanceof HTMLButtonElement) || drag || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.target.setPointerCapture(e.pointerId);
      drag = { button: e.target, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    }
    function update(e: PointerEvent) {
      if (!drag || drag.pointer !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) {
        if (e.type === 'pointerup') cancel();
        return;
      }
      drag.moved = true;
      drag.x = e.clientX;
      drag.y = e.clientY;
      track(false);
      if (e.type === 'pointerup') {
        const { button, target } = drag;
        cancel();
        if (target !== undefined)
          commit.current(button.dataset.block!, Number(button.dataset.index), target);
      }
    }
    function escape(e: KeyboardEvent) {
      if (drag && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    }
    // Iframe scroll events are suppressed on some WebKit versions.
    let last = '',
      frame = 0;
    function watch() {
      const offsets = [
        doc.scrollingElement?.scrollTop,
        ...Array.from(rails, (r) => r.scrollLeft),
      ].join(',');
      if (offsets !== last) {
        last = offsets;
        place();
      }
      if (drag?.moved) track(true);
      frame = requestAnimationFrame(watch);
    }
    const observer = new ResizeObserver(place);
    const changes = new MutationObserver(scan);
    changes.observe(doc.body, { childList: true, subtree: true });
    observer.observe(doc.body);
    scan();
    watch();
    root.addEventListener('pointerdown', start);
    root.addEventListener('pointermove', update);
    root.addEventListener('pointerup', update);
    root.addEventListener('lostpointercapture', cancel);
    window.addEventListener('keydown', escape, true);
    doc.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
      root.removeEventListener('pointerdown', start);
      root.removeEventListener('pointermove', update);
      root.removeEventListener('pointerup', update);
      root.removeEventListener('lostpointercapture', cancel);
      window.removeEventListener('keydown', escape, true);
      doc.removeEventListener('keydown', escape, true);
      marker.hidden = true;
    };
  }, [doc, scale, blocks]);
  return (
    <div ref={surface} className="studio-photo-handles">
      {blocks.map((block) => {
        const items = block.content.images ?? photoSlots(block);
        return (
          items.length > 1 &&
          items.map((_, index) => (
            <button
              type="button"
              key={block.id + index}
              tabIndex={-1}
              data-block={block.id}
              data-index={index}
              aria-label={'Перетащить фото ' + (index + 1)}
            >
              ⠿
            </button>
          ))
        );
      })}
      <output hidden />
    </div>
  );
}
