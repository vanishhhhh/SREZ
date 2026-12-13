import { useEffect, useRef, useState } from 'react';
import type { Brand } from '../../lib/types';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { Button, Empty, Field, LoadError, Loading, Notice, useAction } from '../../components/ui';
import { Metrics } from './Dashboard';
import { useImage } from '../media/useImage';
import './qr.css';

type Code = {
  id: number;
  name: string;
  active: boolean;
  created_at: string;
  url: string;
  visits: number;
  follows: number;
};
const percent = new Intl.NumberFormat('ru', { style: 'percent', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('ru', { dateStyle: 'medium' });
const getOrigin = () => {
  const u = new URL(window.location.origin);
  if (
    (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) ||
    /(^|[.-])staging([.-]|$)|(^|[.-])internal([.-]|$)/i.test(u.hostname)
  )
    throw new Error('Публичная ссылка доступна только по HTTPS.');
  return u.origin;
};
const getPNG = (path: string, signal?: AbortSignal) =>
  session.request<Blob>(path, { auth: true, responseType: 'blob', signal });
const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join('')
    .toUpperCase() || 'S';

function Preview({ path, name }: { path: string; name: string }) {
  const result = useLoad(
    (signal) => session.request<Blob>(path + '/svg', { auth: true, responseType: 'blob', signal }),
    [path],
  );
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (!result.data) return;
    const u = URL.createObjectURL(result.data);
    setSrc(u);
    return () => URL.revokeObjectURL(u);
  }, [result.data]);
  return (
    <div className="qr-preview">
      {result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : src ? (
        <img src={src} width="220" height="220" alt={'QR-код «' + name + '»'} />
      ) : (
        <Loading />
      )}
    </div>
  );
}

function QRModal({ code, brand, onClose }: { code: Code; brand: Brand; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [fallback, setFallback] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const logo = useImage(brand.logo_url, true, true, true);
  const logoSrcRef = useRef(logo.src);
  useEffect(() => {
    logoSrcRef.current = logo.src;
  }, [logo.src]);
  const origin = (() => {
    try {
      return getOrigin();
    } catch {
      return '';
    }
  })();
  const brandURL = origin ? `${origin}/brands/${brand.slug}` : '';
  const text = brandURL ? `Смотри витрину «${brand.name}» на SREZ.\n${brandURL}` : '';
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement as HTMLElement | null;
    const controller = new AbortController();
    let live = true;
    node.showModal();
    setBusy(true);
    void (async () => {
      try {
        const origin = getOrigin();
        const publicURL = new URL(`/brands/${brand.slug}`, origin);
        if (brand.status !== 'active' || !brand.slug || publicURL.origin !== origin)
          throw new Error('Бренд недоступен для публикации.');
        const blob = await getPNG(`/brands/${brand.id}/qr/${code.id}/png`, controller.signal);
        const qrURL = URL.createObjectURL(blob);
        try {
          const qr = new Image();
          qr.src = qrURL;
          await qr.decode();
          const logoSrc = logoSrcRef.current;
          let logoImage: HTMLImageElement | undefined;
          try {
            if (
              logoSrc &&
              new URL(logoSrc, window.location.origin).origin === window.location.origin
            )
              logoImage = new Image();
          } catch {
            /* invalid logo falls back to typography */
          }
          if (logoImage && logoSrc) {
            logoImage.src = logoSrc;
            await logoImage.decode().catch(() => undefined);
          }
          const c = canvas.current;
          if (!c || !live) return;
          c.width = 1240;
          c.height = 1748;
          const x = c.getContext('2d');
          if (!x) throw new Error('Не удалось подготовить изображение.');
          x.clearRect(0, 0, c.width, c.height);
          x.fillStyle = 'rgba(255,255,255,.9)';
          x.roundRect(42, 42, 1156, 1664, 54);
          x.fill();
          x.fillStyle = '#101827';
          x.font = '700 46px Manrope,sans-serif';
          x.fillText('SREZ', 112, 155);
          x.fillStyle = '#667085';
          x.font = '600 27px Manrope,sans-serif';
          x.fillText('ОФЛАЙН-ТОЧКА', 112, 202);
          x.fillStyle = '#101827';
          x.font = '700 60px Manrope,sans-serif';
          x.fillText(brand.name.slice(0, 22), 112, 324);
          x.fillStyle = '#667085';
          x.font = '500 36px Manrope,sans-serif';
          x.fillText(code.name.slice(0, 30), 112, 382);
          x.fillStyle = '#fff';
          x.roundRect(130, 470, 980, 980, 34);
          x.fill();
          x.drawImage(qr, 178, 518, 884, 884);
          if (logoImage && logoImage.naturalWidth) x.drawImage(logoImage, 1016, 121, 88, 88);
          else {
            x.fillStyle = '#101827';
            x.beginPath();
            x.arc(1060, 165, 44, 0, Math.PI * 2);
            x.fill();
            x.fillStyle = '#fff';
            x.font = '700 30px Manrope,sans-serif';
            x.textAlign = 'center';
            x.fillText(initials(brand.name), 1060, 176);
            x.textAlign = 'start';
          }
          x.fillStyle = '#667085';
          x.font = '500 28px Manrope,sans-serif';
          x.fillText(new URL(code.url).hostname, 112, 1575);
          const png = await new Promise<Blob>((resolve, reject) =>
            c.toBlob(
              (v) => (v ? resolve(v) : reject(new Error('PNG не подготовлен.'))),
              'image/png',
            ),
          );
          if (live) setFile(new File([png], `srez-${code.id}.png`, { type: 'image/png' }));
        } finally {
          URL.revokeObjectURL(qrURL);
        }
      } catch (e) {
        if (live && (e as Error).name !== 'AbortError')
          setError(e instanceof Error ? e.message : 'Не удалось подготовить QR.');
      } finally {
        if (live) setBusy(false);
      }
    })();
    return () => {
      live = false;
      controller.abort();
      if (node.open) node.close();
      opener?.focus();
    };
  }, [brand, code]);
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
        n.style.setProperty('--qr-x', `${Math.max(-9, Math.min(9, -py * 18))}deg`);
        n.style.setProperty('--qr-y', `${Math.max(-11, Math.min(11, px * 22))}deg`);
      });
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      n.style.setProperty('--qr-x', '0deg');
      n.style.setProperty('--qr-y', '0deg');
    };
    n.addEventListener('pointermove', move);
    n.addEventListener('pointerleave', reset);
    return () => {
      cancelAnimationFrame(frame);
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
    if (!file || !brandURL) return;
    const payload = { files: [file], text };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(payload)))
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
          <span className="eyebrow">SREZ · ОФЛАЙН-ТОЧКА</span>
          <h2 id="qr-title">Готовая QR-табличка</h2>
        </div>
        <button className="qr-close" aria-label="Закрыть" onClick={onClose}>
          ×
        </button>
      </div>
      <div ref={stage} className="qr-stage">
        <canvas ref={canvas} aria-label={`QR-табличка ${code.name}`} />
      </div>
      {busy && <Loading text="Подготавливаем PNG…" />}
      {error && <Notice error>{error}</Notice>}
      <div className="qr-modal__actions">
        <Button variant="outline" disabled={!file || busy} onClick={download}>
          Скачать
        </Button>
        <Button disabled={!file || busy || !brandURL} onClick={share}>
          Поделиться
        </Button>
      </div>
      {fallback && (
        <div className="qr-share-fallback">
          <p>При переходе через обычный share URL пользователь прикрепляет фото сам.</p>
          <div className="button-row">
            <a
              className="button button--outline"
              href={`https://t.me/share/url?url=${encodeURIComponent(brandURL)}&text=${encodeURIComponent(`Смотри витрину «${brand.name}» на SREZ.`)}`}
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
            <Button
              variant="ghost"
              onClick={() => {
                void navigator.clipboard.writeText(text).then(
                  () => {
                    setCopied(true);
                    setCopyError('');
                  },
                  () => setCopyError('Не удалось скопировать текст.'),
                );
              }}
            >
              {copied ? 'Текст скопирован' : 'Скопировать текст'}
            </Button>
            {copyError && (
              <span className="field__hint" role="alert">
                {copyError}
              </span>
            )}
            <Button variant="ghost" onClick={download}>
              Скачать PNG
            </Button>
          </div>
        </div>
      )}
    </dialog>
  );
}

function CodeCard({
  code,
  path,
  reload,
  onOpen,
}: {
  code: Code;
  path: string;
  reload: () => Promise<void>;
  onOpen: (code: Code) => void;
}) {
  const [editing, setEditing] = useState(false),
    [name, setName] = useState(code.name);
  const action = useAction();
  const endpoint = path + '/' + code.id;
  const change = (body: { name: string } | { active: boolean }) =>
    void action.run(async () => {
      await session.request(endpoint, { method: 'PATCH', auth: true, body });
      setEditing(false);
      await reload();
    }, 'Изменения сохранены');
  return (
    <article className="panel qr-card">
      <Preview path={endpoint} name={code.name} />
      <div>
        <p className="muted">
          {code.active ? 'Активен' : 'Отключён'} · {date.format(new Date(code.created_at))}
        </p>
        {editing ? (
          <form
            className="workspace-range"
            onSubmit={(e) => {
              e.preventDefault();
              change({ name: name.trim() });
            }}
          >
            <Field label="Новое название">
              <input
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={!name.trim() || action.busy}>
              Сохранить
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Отмена
            </Button>
          </form>
        ) : (
          <div className="qr-tools">
            <h3>{code.name}</h3>
            <Button
              variant="ghost"
              onClick={() => {
                setName(code.name);
                setEditing(true);
              }}
            >
              Переименовать
            </Button>
          </div>
        )}
        <Metrics
          entries={[
            ['Переходы', code.visits],
            ['Подписки', code.follows],
            ['Конверсия', code.visits ? percent.format(code.follows / code.visits) : '—'],
          ]}
        />
        <p className="muted">{code.url}</p>
        <div className="qr-tools">
          <Button disabled={!code.active} onClick={() => onOpen(code)}>
            Открыть табличку
          </Button>
          <Button
            variant="ghost"
            disabled={action.busy}
            onClick={() => change({ active: !code.active })}
          >
            {code.active ? 'Деактивировать' : 'Активировать'}
          </Button>
        </div>
        {action.error && <Notice error>{action.error}</Notice>}
      </div>
    </article>
  );
}

export function BrandQR({ brand }: { brand: Brand }) {
  const path = '/brands/' + brand.id + '/qr';
  const [history, setHistory] = useState<number[]>([]),
    before = history.at(-1),
    [selected, setSelected] = useState<Code>();
  const result = useLoad(
    (signal) =>
      session.request<Code[]>(path + (before ? '?before=' + before : ''), { auth: true, signal }),
    [path, before],
  );
  const [name, setName] = useState('');
  const action = useAction();
  const create = async () => {
    await session.request(path, { auth: true, method: 'POST', body: { name: name.trim() } });
    setName('');
    if (before) setHistory([]);
    else await result.reload();
  };
  return (
    <section className="workspace-dashboard">
      <div className="panel">
        <h2>QR-коды</h2>
        <p>
          Создайте отдельный код для каждой офлайн-точки. QR ведёт в точку, а текст сообщения — на
          публичную витрину бренда.
        </p>
        <form
          className="workspace-range"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(create, 'QR-код создан');
          }}
        >
          <Field label="Название QR-кода">
            <input
              required
              maxLength={100}
              placeholder="Шоурум Москва"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Button type="submit" loading={action.busy} disabled={!name.trim()}>
            Создать QR-код
          </Button>
        </form>
        {action.error && <Notice error>{action.error}</Notice>}
      </div>
      {result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : !result.data ? (
        <Loading />
      ) : result.data.length ? (
        result.data.map((code) => (
          <CodeCard
            key={code.id}
            code={code}
            path={path}
            reload={result.reload}
            onOpen={setSelected}
          />
        ))
      ) : (
        <Empty title={before ? 'Больше кодов нет' : 'Пока нет QR-кодов'} />
      )}
      <div className="qr-tools">
        {before && (
          <Button variant="outline" onClick={() => setHistory(history.slice(0, -1))}>
            Назад
          </Button>
        )}
        {result.data?.length === 20 && (
          <Button onClick={() => setHistory([...history, result.data![19].id])}>Далее</Button>
        )}
        <Button variant="ghost" disabled={result.loading} onClick={() => void result.reload()}>
          Обновить показатели
        </Button>
      </div>
      {selected && (
        <QRModal
          key={selected.id}
          code={selected}
          brand={brand}
          onClose={() => setSelected(undefined)}
        />
      )}
    </section>
  );
}
