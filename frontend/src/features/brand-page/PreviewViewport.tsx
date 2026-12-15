import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { PreviewMediaContext } from '../../components/ui';
import { positionAfterDrag } from './StudioCrop';
import type { CropSession } from './StudioCrop';
import { createPortal } from 'react-dom';

const frameHTML =
  '<!doctype html><html lang="ru"><head><meta charset="utf-8"></head><body><div id="preview-root"></div></body></html>';

function revealInPreview(target: HTMLElement, align: 'start' | 'nearest') {
  const { scrollingElement, defaultView } = target.ownerDocument;
  if (!scrollingElement || !defaultView) return;
  const topInset = parseFloat(defaultView.getComputedStyle(scrollingElement).scrollPaddingTop) || 0;
  const { top, bottom, height } = target.getBoundingClientRect();
  const viewportBottom = scrollingElement.clientHeight;
  let delta = 0;
  if (
    align === 'start' ||
    top < topInset ||
    (top >= viewportBottom && height > viewportBottom - topInset)
  ) {
    delta = top - topInset;
  } else if (bottom > viewportBottom && height <= viewportBottom - topInset) {
    delta = bottom - viewportBottom;
  }
  if (delta)
    scrollingElement.scrollTo({ top: scrollingElement.scrollTop + delta, behavior: 'instant' });
}

export function PreviewViewport({
  device,
  fullscreen,
  focus,
  selectedID,
  onSelect,
  onEscape,
  crop,
  onCatalogStep,
  overlay,
  children,
}: {
  device: 'desktop' | 'mobile';
  fullscreen: boolean;
  focus?: { id: string; keyboard?: boolean };
  selectedID?: string;
  onSelect?: (id: string) => void;
  onEscape?: () => void;
  crop?: CropSession;
  onCatalogStep?: (step: number) => void;
  overlay?: (doc: Document, scale: number) => ReactNode;
  children: ReactNode;
}) {
  const [viewport, setViewport] = useState<Document>();
  const surface = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const hitLayer = useRef<HTMLDivElement>(null);
  const touchScroll = useRef<{ x: number; y: number; moved: boolean; rail?: HTMLElement } | null>(
    null,
  );
  // WebKit does not dispatch script handlers in this script-disabled preview.
  // Hit-test from the parent to keep the same sandbox and the exact renderer.
  const webkitSandbox =
    /AppleWebKit/i.test(navigator.userAgent) &&
    !/(?:Chrome|Chromium|Edg)\//i.test(navigator.userAgent);
  const parentInput = webkitSandbox;
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    start: CropSession['point'];
    scale: number;
    frame: { width: number; height: number };
    source: { width: number; height: number };
  } | null>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const width = device === 'desktop' ? 1440 : 390;
  const referenceHeight = device === 'desktop' ? 900 : 844;
  const fitWidth = available.width ? available.width / width : 1;
  const fitHeight = fullscreen && available.height ? available.height / referenceHeight : 1;
  const scale = Math.min(1, fitWidth, fitHeight);
  const height =
    fullscreen || !available.height ? referenceHeight : Math.ceil(available.height / scale);
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    function measure({ width, height }: { width: number; height: number }) {
      setAvailable((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    }
    measure(element.getBoundingClientRect());
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const root = viewport?.getElementById('preview-root');
    if (!root) return;
    function disableLinks(node: Element) {
      if (node.matches('a')) node.setAttribute('inert', '');
      for (const link of node.querySelectorAll('a')) link.setAttribute('inert', '');
    }
    disableLinks(root);
    // The sandbox still permits native navigation within the frame. Mark links inert
    // in the parent because script-disabled WebKit can suppress delegated handlers.
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) disableLinks(node as Element);
        }
      }
    });
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [viewport]);
  const handledJump = useRef<{ document: Document; request: typeof focus }>(null);
  useLayoutEffect(() => {
    if (!viewport || !focus || !available.width || !available.height) return;
    if (handledJump.current?.document === viewport && handledJump.current.request === focus) return;
    const section = [...viewport.querySelectorAll<HTMLElement>('[data-block-id]')].find(
      (item) => item.dataset.blockId === focus.id,
    );
    if (!section) return;
    handledJump.current = { document: viewport, request: focus };
    revealInPreview(section, 'start');
    if (focus.keyboard) {
      if (parentInput) surface.current?.focus({ preventScroll: true });
      else {
        section.tabIndex = -1;
        section.focus({ preventScroll: true });
      }
    }
  }, [focus, viewport, available, parentInput]);
  const cropping = !!crop;
  const previousGeometry = useRef<{
    device: typeof device;
    fullscreen: boolean;
    width: number;
    height: number;
  }>(null);
  useLayoutEffect(() => {
    if (!viewport || !available.width || !available.height) return;
    const previous = previousGeometry.current;
    const resized =
      !!previous &&
      (Math.abs(width - previous.width) >= 48 || Math.abs(height - previous.height) >= 48);
    const changedDevice = previous?.device !== device;

    if (!previous || previous.fullscreen !== fullscreen) {
      // Opening/closing the dialog has its own scroll restoration.
      previousGeometry.current = { device, fullscreen, width, height };
      return;
    }
    if (!changedDevice && !resized) return;
    previousGeometry.current = { device, fullscreen, width, height };

    const section = [...viewport.querySelectorAll<HTMLElement>('[data-block-id]')].find(
      (item) => item.dataset.blockId === selectedID,
    );
    const scrollingElement = viewport.scrollingElement;
    if (!section || !scrollingElement || cropping) return;
    const { top, bottom, height: blockHeight } = section.getBoundingClientRect();
    const inset =
      parseFloat(viewport.defaultView!.getComputedStyle(scrollingElement).scrollPaddingTop) || 0;
    const visible = Math.min(bottom, scrollingElement.clientHeight) - Math.max(top, inset);
    if (visible < Math.min(24, blockHeight)) revealInPreview(section, 'start');
  }, [
    viewport,
    available.width,
    available.height,
    device,
    fullscreen,
    width,
    height,
    selectedID,
    cropping,
  ]);
  const blockID = crop?.target.blockID;
  const photoIndex = crop ? String(crop.target.index ?? 'hero') : undefined;
  useLayoutEffect(() => {
    drag.current = null;
    if (!viewport || !blockID || photoIndex === undefined || !available.width) return;
    const section = [...viewport.querySelectorAll<HTMLElement>('[data-block-id]')].find(
      (item) => item.dataset.blockId === blockID,
    );
    const photo = [...(section?.querySelectorAll<HTMLElement>('[data-studio-photo]') ?? [])].find(
      (item) => item.dataset.studioPhoto === photoIndex,
    );
    if (!photo) return;
    photo.dataset.studioCropping = '';
    revealInPreview(photo, 'nearest');
    return () => {
      delete photo.dataset.studioCropping;
    };
  }, [blockID, photoIndex, viewport, device, available.width]);

  function previewElement(clientX: number, clientY: number) {
    const rect = iframeRef.current?.getBoundingClientRect();
    return (
      rect &&
      viewport?.elementFromPoint((clientX - rect.left) / scale, (clientY - rect.top) / scale)
    );
  }

  useEffect(() => {
    const node = hitLayer.current;
    if (!node || !viewport || !parentInput) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      const rect = iframeRef.current?.getBoundingClientRect();
      const rail =
        rect &&
        viewport
          ?.elementFromPoint(
            (event.clientX - rect.left) / scale,
            (event.clientY - rect.top) / scale,
          )
          ?.closest<HTMLElement>('[data-studio-gallery]');
      if (rail && event.deltaX) rail.scrollLeft += (event.deltaX * units) / scale;
      viewport?.defaultView?.scrollBy({ top: (event.deltaY * units) / scale, behavior: 'instant' });
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [viewport, parentInput, height, scale]);

  function startDrag(event: PointerEvent<HTMLDivElement>, hit?: Element | null, pointerScale = 1) {
    if (!crop || event.button !== 0) return;
    const photo = (hit ?? (event.target as Element)).closest<HTMLElement>('[data-studio-cropping]');
    const image = photo?.querySelector('img');
    if (!image || !image.naturalWidth) return;
    const frame = image.getBoundingClientRect();
    if (!frame.width || !frame.height) return;
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: crop.point,
      scale: pointerScale,
      frame,
      source: { width: image.naturalWidth, height: image.naturalHeight },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!crop || !gesture || gesture.pointer !== event.pointerId) return;
    crop.update(
      positionAfterDrag(
        gesture.start,
        {
          x: (event.clientX - gesture.x) / gesture.scale,
          y: (event.clientY - gesture.y) / gesture.scale,
        },
        gesture.frame,
        gesture.source,
      ),
    );
  }
  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }
  function initialize(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument;
    if (!doc?.getElementById('preview-root')) return;
    for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
      doc.head.append(doc.importNode(node, true));
    }
    setViewport(doc);
  }
  return (
    <div
      ref={surface}
      className="studio-canvas__surface"
      role="region"
      aria-label="Прокрутка холста"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey)
          return;
        const scroll = viewport?.scrollingElement;
        if (!scroll) return;
        const page = scroll.clientHeight * 0.85;
        const positions: Record<string, number> = {
          ArrowDown: scroll.scrollTop + 40 / scale,
          ArrowUp: scroll.scrollTop - 40 / scale,
          PageDown: scroll.scrollTop + page,
          PageUp: scroll.scrollTop - page,
          ' ': scroll.scrollTop + (event.shiftKey ? -page : page),
          Home: 0,
          End: scroll.scrollHeight,
        };
        const top = positions[event.key];
        if (typeof top !== 'number') return;
        event.preventDefault();
        scroll.scrollTo({ top, behavior: 'instant' });
      }}
    >
      <div
        className={`brand-builder__frame brand-builder__frame--${device}`}
        style={{ width: width * scale, height: height * scale }}
      >
        <iframe
          ref={iframeRef}
          title="Предпросмотр витрины"
          srcDoc={frameHTML}
          sandbox="allow-same-origin"
          tabIndex={parentInput ? -1 : undefined}
          onLoad={(event) => initialize(event.currentTarget)}
          style={{ width, height, transform: `scale(${scale})` }}
        />
        {viewport && !crop && overlay?.(viewport, scale)}
        {parentInput && (
          <div
            ref={hitLayer}
            className="studio-frame-hit-layer"
            aria-hidden="true"
            onClick={(event) => {
              if (crop || touchScroll.current?.moved) return;
              const hit = previewElement(event.clientX, event.clientY);
              if (import.meta.env.DEV && hit?.matches('.look-select')) {
                (hit as HTMLButtonElement).click();
                return;
              }
              const paging = hit?.closest<HTMLButtonElement>('.pagination button');
              if (onCatalogStep && paging) {
                if (!paging.disabled) onCatalogStep(paging.matches(':first-child') ? -1 : 1);
                return;
              }
              const galleryAction = hit?.closest<HTMLButtonElement>(
                'button[data-studio-gallery-step]',
              );
              if (galleryAction) {
                const rail = galleryAction
                  .closest('section')
                  ?.querySelector<HTMLElement>('[data-studio-gallery]');
                if (rail)
                  rail.scrollBy({
                    left: Number(galleryAction.dataset.studioGalleryStep) * rail.clientWidth * 0.85,
                  });
                return;
              }
              const block = hit?.closest<HTMLElement>('[data-block-id]');
              if (block?.dataset.blockId) onSelect?.(block.dataset.blockId);
            }}
            onPointerDown={(event) => {
              touchScroll.current = null;
              if (crop) {
                startDrag(event, previewElement(event.clientX, event.clientY), scale);
              } else if (event.pointerType === 'touch') {
                touchScroll.current = {
                  x: event.clientX,
                  y: event.clientY,
                  moved: false,
                  rail:
                    previewElement(event.clientX, event.clientY)?.closest<HTMLElement>(
                      '[data-studio-gallery]',
                    ) ?? undefined,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }
            }}
            onPointerMove={(event) => {
              if (crop) {
                moveDrag(event);
              } else if (touchScroll.current && event.buttons) {
                const touch = touchScroll.current;
                const dx = touch.x - event.clientX;
                const dy = touch.y - event.clientY;
                if (Math.abs(dx) > 5 || Math.abs(dy) > 5 || touch.moved) {
                  touchScroll.current = {
                    ...touch,
                    x: event.clientX,
                    y: event.clientY,
                    moved: true,
                  };
                  if (touch.rail && Math.abs(dx) > Math.abs(dy))
                    touch.rail.scrollLeft += dx / scale;
                  else viewport?.defaultView?.scrollBy({ top: dy / scale, behavior: 'instant' });
                }
              }
            }}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
          />
        )}
        {viewport &&
          createPortal(
            <div
              onPointerDownCapture={(event) => startDrag(event)}
              onPointerMoveCapture={moveDrag}
              onLostPointerCapture={endDrag}
              onPointerCancelCapture={endDrag}
              onPointerUpCapture={endDrag}
              onKeyDownCapture={(event) => {
                if (event.key === 'Escape' && onEscape) {
                  event.preventDefault();
                  onEscape();
                }
              }}
              onClickCapture={(event) => {
                const element = event.target as Element;
                if (import.meta.env.DEV && element.matches('.look-select')) return;
                if (onCatalogStep && element.closest?.('.pagination button')) return;
                const section = element.closest?.<HTMLElement>('[data-block-id]');
                if (!crop && section?.dataset.blockId) onSelect?.(section.dataset.blockId);
                if (element.closest?.('a')) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
            >
              <PreviewMediaContext.Provider value>{children}</PreviewMediaContext.Provider>
            </div>,
            viewport.getElementById('preview-root')!,
          )}
      </div>
    </div>
  );
}
