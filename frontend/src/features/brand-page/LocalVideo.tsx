import { useRef, useState } from 'react';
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
  return (
    <section
      className="container local-video"
      data-block-id={videoID}
      data-preview-selected={selected || undefined}
    >
      <style>{css}</style>
      {title.trim() && <h2>{title}</h2>}
      <div className="local-video-stage">
        <video
          ref={player}
          aria-label={title.trim() || 'Видео кампании'}
          muted
          playsInline
          preload="none"
          poster={poster}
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
    </section>
  );
}
