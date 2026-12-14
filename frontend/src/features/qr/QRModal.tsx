import { useEffect, useRef, useState } from 'react';
import type { Brand } from '../../lib/types';
import { session } from '../../lib/client';
import { jsonRequest } from '../../lib/http';
import { useLoad } from '../../lib/hooks';
import { Button, LoadError, Loading } from '../../components/ui';
import { useImage } from '../media/useImage';
import { renderPlacard } from './placard';
import './placard.css';

type Point = { id: number; active: boolean; name: string; url: string };

const getOrigin = () => {
  const u = new URL(window.location.origin);
  if (
    (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) ||
    /(^|[.-])staging([.-]|$)|(^|[.-])internal([.-]|$)/i.test(u.hostname)
  )
    throw new Error('Публичная ссылка доступна только по HTTPS.');
  return u.origin;
};

async function loadQR(brand: Brand, code: Point | undefined, signal: AbortSignal) {
  const origin = getOrigin();
  if (brand.status !== 'active' || !/^[a-z0-9-]{3,60}$/.test(brand.slug))
    throw new Error('Витрина бренда недоступна.');
  if (code) {
    const url = new URL(code.url);
    if (
      !code.active ||
      !/^\/q\/[a-f0-9]{32}$/.test(url.pathname) ||
      code.url !== origin + url.pathname
    )
      throw new Error('QR-код недоступен.');
    return session.request<Blob>(`/brands/${brand.id}/qr/${code.id}/png`, {
      auth: true,
      responseType: 'blob',
      signal,
    });
  }
  const path = '/brands/' + brand.slug;
  const { data, headers } = await jsonRequest<Blob>(path + '/placard.png', {
    responseType: 'blob',
    signal,
  });
  if (
    headers.get('Content-Location') !== origin + path ||
    headers.get('X-Srez-Brand-Id') !== String(brand.id)
  )
    throw new Error('Витрина изменилась. Обновите страницу.');
  return data;
}

export function QRModal({
  code,
  brand,
  onClose,
}: {
  code?: Point;
  brand: Brand;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const sharePanel = useRef<HTMLDivElement>(null);
  const brandURL = `${window.location.origin}/brands/${brand.slug}`;
  const intro = `Смотри витрину «${brand.name}» на SREZ.`;
  const text = intro + '\n' + brandURL;

  const logo = useImage(brand.logo_url, !!code, true, true);
  const result = useLoad(
    async (signal) => {
      if (logo.loading || !canvas.current) return null;
      const qr = await loadQR(brand, code, signal);
      signal.throwIfAborted();
      const artwork = logo.src?.startsWith('blob:') ? logo.src : undefined;
      const png = await renderPlacard(canvas.current, brand, code?.name, qr, artwork, signal);
      return new File([png], `srez-${code?.id ?? brand.id}.png`, { type: 'image/png' });
    },
    [
      brand.id,
      brand.name,
      brand.slug,
      brand.status,
      code?.id,
      code?.active,
      code?.url,
      code?.name,
      logo.src,
      logo.loading,
    ],
  );
  const file = result.data;
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement as HTMLElement | null;
    node.showModal();
    return () => {
      if (node.open) node.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (fallback) sharePanel.current?.scrollIntoView({ block: 'nearest' });
  }, [fallback, copyState]);
  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
    } catch {
      setCopyState('manual');
    }
  };
  useEffect(() => {
    const n = stage.current;
    if (!n) return;
    let frame = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const move = (e: PointerEvent) => {
      if (reduced.matches || e.pointerType === 'touch') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = n.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5,
          py = (e.clientY - r.top) / r.height - 0.5;
        const x = Math.max(-9, Math.min(9, -py * 18));
        const y = Math.max(-11, Math.min(11, px * 22));
        n.style.setProperty('--qr-tilt', `rotateX(${x}deg) rotateY(${y}deg)`);
      });
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      n.style.removeProperty('--qr-tilt');
    };
    reduced.addEventListener('change', reset);
    window.addEventListener('blur', reset);
    n.addEventListener('pointermove', move);
    n.addEventListener('pointerleave', reset);
    return () => {
      reset();
      reduced.removeEventListener('change', reset);
      window.removeEventListener('blur', reset);
      n.removeEventListener('pointermove', move);
      n.removeEventListener('pointerleave', reset);
    };
  }, []);
  const download = () => {
    if (!file) return;
    const u = URL.createObjectURL(file),
      a = document.createElement('a');
    a.href = u;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 0);
  };
  const share = () => {
    if (!file) return;
    const payload = { files: [file], text };
    try {
      if (navigator.share && navigator.canShare?.(payload))
        void navigator.share(payload).catch((e: unknown) => {
          if ((e as Error).name !== 'AbortError') setFallback(true);
        });
      else setFallback(true);
    } catch {
      setFallback(true);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="qr-dialog"
      aria-labelledby="qr-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="qr-modal__header">
        <div>
          <span className="eyebrow">SREZ · {code ? 'ОФЛАЙН-ТОЧКА' : 'ВИТРИНА БРЕНДА'}</span>
          <h2 id="qr-title">Готовая QR-табличка</h2>
        </div>
        <button className="qr-close" aria-label="Закрыть" onClick={onClose}>
          ×
        </button>
      </div>
      <div ref={stage} className="qr-stage">
        <canvas
          ref={canvas}
          width={1240}
          height={1748}
          style={{ visibility: file ? 'visible' : 'hidden' }}
          aria-label={`QR-табличка ${brand.name}${code ? ' · ' + code.name : ''}`}
        />
        {!file && (
          <div className="qr-stage__status">
            {result.error ? (
              <LoadError message={result.error} retry={result.reload} />
            ) : (
              <Loading text="Подготавливаем PNG…" />
            )}
          </div>
        )}
      </div>
      <div className="qr-modal__actions">
        <Button variant="outline" disabled={!file} onClick={download}>
          Скачать
        </Button>
        <Button disabled={!file} onClick={share}>
          Поделиться
        </Button>
      </div>
      {fallback && (
        <div ref={sharePanel} className="qr-share-fallback">
          <p>
            Отправьте ссылку на витрину. Чтобы приложить табличку, скачайте PNG и добавьте его к
            сообщению.
          </p>
          <div className="button-row">
            <a
              className="button button--outline"
              href={`https://t.me/share/url?url=${encodeURIComponent(brandURL)}&text=${encodeURIComponent(intro)}`}
              target="_blank"
              rel="noreferrer"
            >
              Telegram
            </a>
            <a
              className="button button--outline"
              href={`https://wa.me/?text=${encodeURIComponent(text)}`}
              target="_blank"
              rel="noreferrer"
            >
              WhatsApp
            </a>
            <a
              className="button button--outline"
              href={`mailto:?subject=${encodeURIComponent('Витрина SREZ')}&body=${encodeURIComponent(text)}`}
            >
              Почта
            </a>
            <Button variant="ghost" onClick={copyText}>
              {copyState === 'copied' ? 'Текст скопирован' : 'Скопировать текст'}
            </Button>
            <Button variant="ghost" onClick={download}>
              Скачать PNG
            </Button>
          </div>
          {copyState === 'manual' && (
            <label>
              Скопируйте текст вручную
              <textarea readOnly value={text} rows={3} onFocus={(e) => e.currentTarget.select()} />
            </label>
          )}
        </div>
      )}
    </dialog>
  );
}
