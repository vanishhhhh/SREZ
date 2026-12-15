import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Field } from '../../components/ui';
import css from './local-video.css?inline';

const poster = '/media/assets/1/content';
export const videoID = 'local:video';

export function VideoControls({
  title,
  change,
  remove,
}: {
  title: string;
  change: (title: string) => void;
  remove: () => void;
}) {
  return (
    <div className="studio-inspector local-controls">
      <p>Локальный прототип · Демо-ролик без звука. Только в предпросмотре.</p>
      <Field label="Название видео">
        <input maxLength={70} value={title} onChange={(event) => change(event.target.value)} />
      </Field>
      <Button variant="outline" onClick={remove}>
        Удалить видео
      </Button>
    </div>
  );
}

export function VideoPreview({ title, selected }: { title: string; selected: boolean }) {
  const player = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<'poster' | 'playing' | 'error'>('poster');
  const retry = useRef<HTMLButtonElement>(null);
  function failed(video: HTMLVideoElement) {
    if (player.current !== video || !video.hasAttribute('src')) return;
    const focused = video.ownerDocument.activeElement === video;
    video.controls = false;
    video.removeAttribute('src');
    video.load();
    setStatus('error');
    if (focused) requestAnimationFrame(() => retry.current?.focus({ preventScroll: true }));
  }
  function play() {
    const video = player.current;
    if (!video) return;
    setStatus('playing');
    video.src = '/local-tests/campaign.webm';
    video.controls = true;
    video.focus({ preventScroll: true });
    video.play().catch(() => failed(video));
  }
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // WebKit suppresses delegated events inside the sandbox. Keep the same
    // player over its slot in the parent, above the input layer but below grips.
    const parent = stage.current?.ownerDocument.defaultView?.frameElement?.parentElement;
    if (parent?.querySelector('.studio-frame-hit-layer')) setHost(parent);
  }, []);
  useLayoutEffect(() => {
    if (!host) return;
    const slot = stage.current!;
    const doc = slot.ownerDocument;
    const frame = doc.defaultView!.frameElement!;
    const node = surface.current!;
    const header = doc.querySelector('.header');
    let scale = 1;
    let offset = -1;
    const align = () => {
      const rect = slot.getBoundingClientRect();
      scale = frame.getBoundingClientRect().width / doc.documentElement.clientWidth;
      const inset = header?.getBoundingClientRect().bottom ?? 0;
      node.style.transform =
        'translate(' + rect.left * scale + 'px,' + rect.top * scale + 'px) scale(' + scale + ')';
      node.style.width = rect.width + 'px';
      node.style.clipPath = 'inset(' + Math.max(0, inset - rect.top) + 'px 0 0)';
      node.inert = rect.bottom <= inset || rect.top >= doc.documentElement.clientHeight;
    };
    // As with the canvas handles, sandbox scroll events are unreliable.
    let raf: number;
    function watch() {
      const top = doc.scrollingElement?.scrollTop ?? 0;
      if (top !== offset) {
        offset = top;
        align();
      }
      raf = requestAnimationFrame(watch);
    }
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? doc.documentElement.clientHeight : 1;
      doc.defaultView?.scrollBy({ top: (event.deltaY * unit) / scale, behavior: 'instant' });
    }
    // Preserve vertical preview swipes without capturing taps or horizontal seeking.
    let start: Touch | undefined;
    function begin(event: TouchEvent) {
      start = event.touches.length === 1 ? event.touches[0] : undefined;
    }
    function swipe(event: TouchEvent) {
      if (!start || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dy = start.clientY - touch.clientY;
      if (Math.abs(dy) <= Math.max(5, Math.abs(start.clientX - touch.clientX))) return;
      event.preventDefault();
      doc.defaultView?.scrollBy({ top: dy / scale, behavior: 'instant' });
      start = touch;
    }
    const observer = new ResizeObserver(align);
    for (const element of [host, slot, doc.body]) observer.observe(element);
    node.addEventListener('touchstart', begin, { passive: true });
    node.addEventListener('touchmove', swipe, { passive: false });
    node.addEventListener('wheel', wheel, { passive: false });
    watch();
    return () => {
      node.removeEventListener('touchstart', begin);
      node.removeEventListener('touchmove', swipe);
      node.removeEventListener('wheel', wheel);
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  });
  const content = (
    <>
      {host && <style>{css}</style>}
      <div
        ref={surface}
        className={host ? 'local-video-stage local-video-parent' : 'local-video-stage'}
      >
        <video
          ref={player}
          aria-label={title.trim() || 'Видео кампании'}
          muted
          playsInline
          preload="none"
          poster={poster}
          onKeyDown={
            host
              ? (event) => {
                  if (event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey) return;
                  event.preventDefault();
                  if (event.repeat) return;
                  const video = event.currentTarget;
                  if (video.paused) void video.play().catch(() => failed(video));
                  else video.pause();
                }
              : undefined
          }
          onError={(event) => failed(event.currentTarget)}
        />
        {status !== 'playing' && (
          <div
            style={{
              backgroundImage: 'linear-gradient(#14161245, #14161245), url(' + poster + ')',
            }}
          >
            {status === 'error' && (
              <p role="alert">Не удалось загрузить видео. Попробуйте ещё раз.</p>
            )}
            <button ref={retry} type="button" onClick={play}>
              Смотреть видео
            </button>
          </div>
        )}
      </div>
    </>
  );
  return (
    <section
      className="container local-video"
      data-block-id={videoID}
      data-preview-selected={selected || undefined}
    >
      <style>{css}</style>
      {title.trim() && <h2>{title}</h2>}
      <div ref={stage} className="local-video-slot">
        {host ? createPortal(content, host) : content}
      </div>
    </section>
  );
}
