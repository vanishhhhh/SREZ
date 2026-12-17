import { useImage } from '../media/useImage';
import { session } from '../../lib/client';
import type { BrandPageBlock } from '../../lib/brand-page';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Field } from '../../components/ui';
import css from './local-video.css?inline';

const demoPoster = '/media/assets/1/content';
export const videoID = 'local:video';

export type LocalCampaign = { title: string; clip?: File; poster?: File };
type Change = (update: (current: LocalCampaign | undefined) => LocalCampaign | undefined) => void;

function FileChoice({
  kind,
  value,
  change,
}: {
  kind: 'clip' | 'poster';
  value: LocalCampaign;
  change: Change;
}) {
  const clip = kind === 'clip';
  const file = value[kind];
  const formats = clip
    ? ['video/mp4', 'video/webm', 'video/quicktime']
    : ['image/jpeg', 'image/png', 'image/webp'];
  const [error, setError] = useState('');
  const selection = useRef(0);
  function update(next?: File) {
    selection.current++;
    setError('');
    change((current) => current && { ...current, [kind]: next });
  }
  async function choose(input: HTMLInputElement) {
    const next = input.files?.[0];
    input.value = '';
    if (!next) return;
    const request = ++selection.current;
    setError('');
    if (!next.size || !formats.includes(next.type)) {
      setError(
        clip
          ? 'Выберите непустое видео MP4, WebM или MOV.'
          : 'Выберите изображение JPEG, PNG или WebP.',
      );
      return;
    }
    if (clip) {
      if (!document.createElement('video').canPlayType(next.type)) {
        setError('Браузер не поддерживает этот формат видео.');
        return;
      }
    } else {
      try {
        const bitmap = await createImageBitmap(next);
        bitmap.close();
      } catch {
        if (selection.current === request)
          setError('Не удалось открыть изображение. Выберите другой постер.');
        return;
      }
      if (!input.isConnected || selection.current !== request) return;
    }
    update(next);
  }
  return (
    <div className="campaign-file">
      <strong>{clip ? 'Видео' : 'Постер'}</strong>
      <span aria-live="polite">{file?.name ?? (clip ? 'Демо-ролик' : 'Демо-постер')}</span>
      <div>
        <label className="button button--outline">
          {file ? 'Заменить' : 'Выбрать'} {clip ? 'видео' : 'постер'}
          <input
            type="file"
            aria-label={clip ? 'Файл видео' : 'Файл постера'}
            accept={formats.join(',')}
            onChange={(event) => void choose(event.currentTarget)}
          />
        </label>
        {file && (
          <Button variant="ghost" onClick={() => update()}>
            {clip ? 'Убрать видео' : 'Убрать постер'}
          </Button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function VideoControls({
  value,
  change,
  remove,
}: {
  value: LocalCampaign;
  change: Change;
  remove: () => void;
}) {
  return (
    <div className="studio-inspector local-controls">
      <style>{css}</style>
      <p>
        Локальный прототип · Файлы видны только в этом окне и не сохраняются. Уберите файл, чтобы
        вернуть демо.
      </p>
      <Field label="Название видео">
        <input
          maxLength={70}
          value={value.title}
          onChange={(event) => {
            const title = event.target.value;
            change((current) => current && { ...current, title });
          }}
        />
      </Field>
      <FileChoice kind="clip" value={value} change={change} />
      <FileChoice kind="poster" value={value} change={change} />
      <Button variant="outline" onClick={remove}>
        Удалить блок видео
      </Button>
    </div>
  );
}

export function VideoPreview({ value, selected }: { value: LocalCampaign; selected: boolean }) {
  const { title, clip } = value;
  const [poster, setPoster] = useState(demoPoster);
  useLayoutEffect(() => {
    const url = value.poster && URL.createObjectURL(value.poster);
    setPoster(url || demoPoster);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [value.poster]);
  return (
    <Player
      id={videoID}
      title={title}
      selected={selected}
      poster={poster}
      clip={clip}
      path="/local-tests/campaign.webm"
    />
  );
}

export function CampaignPlayer({
  id,
  value,
  selected,
  preview,
}: {
  id: string;
  value: NonNullable<BrandPageBlock['video']>;
  selected: boolean;
  preview: boolean;
}) {
  const [attempt, retry] = useState(0);
  const cover = useImage(
    value.cover ? '/media/assets/' + value.cover + '/content' : undefined,
    preview,
    true,
    true,
    attempt,
  );
  if (!preview && (!value.clip || !value.cover)) return null;
  return (
    <Player
      id={id}
      title=""
      selected={selected}
      poster={cover.src}
      preview={preview}
      path={value.clip ? '/media/assets/' + value.clip + '/content' : undefined}
      retryCover={value.cover && cover.failed ? () => retry((n) => n + 1) : undefined}
    />
  );
}

function Player({
  id,
  title,
  selected,
  poster,
  clip,
  path,
  preview,
  retryCover,
}: {
  id: string;
  title: string;
  selected: boolean;
  poster?: string;
  clip?: File;
  path?: string;
  preview?: boolean;
  retryCover?: () => void;
}) {
  const local = id === videoID;
  const request = useRef<AbortController | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<'poster' | 'loading' | 'playing' | 'error'>('poster');
  const retry = useRef<HTMLButtonElement>(null);
  const source = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const video = player.current;
    if (video?.hasAttribute('src')) {
      video.pause();
      video.controls = false;
      video.removeAttribute('src');
      video.load();
    }
    setStatus('poster');
    return () => {
      request.current?.abort();
      if (source.current) URL.revokeObjectURL(source.current);
      source.current = undefined;
    };
  }, [clip, path]);
  function failed(video: HTMLVideoElement) {
    if (player.current !== video || !video.hasAttribute('src')) return;
    const focused = video.ownerDocument.activeElement === video;
    video.controls = false;
    video.removeAttribute('src');
    video.load();
    setStatus('error');
    if (focused) requestAnimationFrame(() => retry.current?.focus({ preventScroll: true }));
  }
  async function play() {
    const video = player.current;
    if (!video || !path) return;
    if (preview && !source.current) {
      const controller = new AbortController();
      request.current = controller;
      setStatus('loading');
      try {
        const blob = await session.request<Blob>(path, {
          auth: true,
          responseType: 'blob',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        source.current = URL.createObjectURL(blob);
      } catch {
        if (!controller.signal.aborted) setStatus('error');
        return;
      }
    }
    setStatus('playing');
    if (clip) source.current ??= URL.createObjectURL(clip);
    video.src = source.current ?? path;
    video.controls = true;
    video.focus({ preventScroll: true });
    const requested = video.src;
    video.play().catch(() => {
      if (video.src === requested) failed(video);
    });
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
              backgroundImage: poster
                ? 'linear-gradient(#14161245, #14161245), url(' + poster + ')'
                : undefined,
            }}
          >
            {status === 'error' && (
              <p role="alert">
                {clip
                  ? 'Не удалось воспроизвести файл. Проверьте формат или замените видео.'
                  : 'Не удалось загрузить видео. Попробуйте ещё раз.'}
              </p>
            )}
            {retryCover ? (
              <button type="button" onClick={retryCover}>
                Повторить загрузку обложки
              </button>
            ) : !path ? (
              <p>Выберите видео</p>
            ) : (
              <button ref={retry} type="button" disabled={status === 'loading'} onClick={play}>
                {local
                  ? 'Смотреть видео'
                  : status === 'loading'
                    ? 'Загрузка…'
                    : status === 'error'
                      ? 'Повторить'
                      : 'Смотреть'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
  return (
    <section
      className="container local-video"
      data-block-id={id}
      data-brand-block={local ? undefined : 'campaign-video'}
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
