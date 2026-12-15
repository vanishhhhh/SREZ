import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { Button, Loading, LoadError, Media, ProductTile } from '../../components/ui';
import { session } from '../../lib/client';
import type { ProductCard } from '../../lib/types';
import { EditorialMedia } from '../brand-page/ResponsiveMedia';
import { countdown } from '../drops/model';
import { useDropLoad } from '../drops/refresh';
import './public-drops.css';

type Drop = {
  id: number;
  slug: string;
  brand_slug: string;
  brand_name: string;
  title: string;
  description: string;
  cover_url?: string;
  status: 'scheduled' | 'released' | 'archived';
  release_at: string;
  released_at?: string;
  server_time: string;
  teasers?: { position: number; name: string; image_url?: string }[];
  cards?: ProductCard[];
};
export function serverNow(time: string, elapsed: number) {
  return Date.parse(time) + elapsed;
}

function useReleases(path: string, detail = false) {
  const load = useDropLoad(
    async (signal) => {
      const options = { signal, auth: path.startsWith('/me/') };
      const items = detail
        ? [await session.request<Drop>(path, options)]
        : (await session.request<{ items: Drop[] }>(path, options)).items;
      return { items, start: performance.now() };
    },
    [path],
  );
  const [tick, setTick] = useState(0);
  const scheduled = load.data?.items.filter((d) => d.status === 'scheduled') ?? [];
  const elapsed = Math.max(0, tick - (load.data?.start ?? 0));
  // Keep the dependency stable across snapshots and distinguish rescheduled releases.
  const due = scheduled
    .filter((d) => serverNow(d.server_time, elapsed) >= Date.parse(d.release_at))
    .map((d) => d.id + '@' + d.release_at)
    .sort()
    .join(',');
  const running = scheduled.some(
    (d) => serverNow(d.server_time, elapsed) < Date.parse(d.release_at),
  );
  useEffect(() => {
    if (!running) return;
    const update = () => setTick(performance.now());
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [running]);
  const { poll } = load;
  const pending = useRef<{ poll: typeof poll; read: Promise<void> } | null>(null);
  const lastPollEnd = useRef(0);
  const attempts = useRef(new Map<string, number>());
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    setFinished(false);
    if (!due) {
      attempts.current.clear();
      return;
    }
    const keys = due.split(',');
    const counts = attempts.current;
    for (const key of counts.keys()) if (!keys.includes(key)) counts.delete(key);
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    function schedule() {
      // A shared read covers all due releases. Removing one must not shorten the delay.
      const completed = Math.min(...keys.map((key) => counts.get(key) ?? 0));
      if (completed >= 5) {
        setFinished(true);
        return;
      }
      const wait = lastPollEnd.current + completed * 5000 - performance.now();
      if (completed && wait > 0) timer = setTimeout(() => void refresh(), wait);
      else void refresh();
    }
    async function refresh() {
      // Deadlines can change while the same feed is still loading. Join its read.
      if (pending.current?.poll !== poll) pending.current = { poll, read: poll() };
      const current = pending.current;
      await current.read;
      if (pending.current === current) pending.current = null;
      if (stopped) return;
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
      lastPollEnd.current = performance.now();
      schedule();
    }
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [due, poll]);
  return { ...load, elapsed, finished };
}

function ReleaseTime({
  drop: d,
  elapsed,
  campaign,
}: {
  drop: Drop;
  elapsed: number;
  campaign?: boolean;
}) {
  const date = d.released_at ?? d.release_at;
  const now = serverNow(d.server_time, elapsed);
  return (
    <div className="release-time">
      <time dateTime={date}>
        {campaign && d.status === 'scheduled' && 'Релиз · '}
        {new Date(date).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })}
      </time>
      <strong>
        {d.status === 'scheduled'
          ? now >= Date.parse(d.release_at)
            ? 'Ожидаем релиз'
            : countdown(d.release_at, now)
          : d.status === 'archived'
            ? 'В архиве'
            : 'Вышел'}
      </strong>
    </div>
  );
}

function Cover({ src }: { src?: string }) {
  return (
    <div className="release-photo">
      {src?.startsWith('/media/assets/') ? (
        <EditorialMedia src={src} alt="" authenticated={false} />
      ) : (
        <Media src={src} alt="" />
      )}
    </div>
  );
}

export function DropsPage() {
  return <DropFeed />;
}

export function DropFeed({ home = false, brand }: { home?: boolean; brand?: number }) {
  const auth = useAuth();
  const [filter, setFilter] = useState('scheduled');
  const [page, setPage] = useState(0);
  const following = filter === 'following';
  const size = home || brand ? 3 : 12;
  const query = new URLSearchParams({
    limit: String(home ? size : size + 1),
    offset: String(page * size),
  });
  if (brand) query.set('brand_id', String(brand));
  if (!following) query.set('status', filter);
  const path = (following ? '/me/drops?' : '/drops?') + query;
  const tabs = [
    ['scheduled', 'Предстоящие'],
    ['released', 'Недавно вышедшие'],
    brand ? ['archived', 'Архив'] : ['following', 'Мои бренды'],
  ];
  if (home) return <Listing path={path} size={size} page={page} setPage={setPage} home campaign />;
  return (
    <section className={brand ? 'container releases' : 'container releases campaigns'}>
      {brand ? <h2>Дропы бренда</h2> : <h1>Дропы</h1>}
      <div className="release-tabs">
        {tabs.map(([value, label]) => (
          <button
            key={value}
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setPage(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {following && auth.status !== 'authenticated' ? (
        auth.status === 'checking' ? (
          <Loading />
        ) : (
          <p>
            <Link className="button" to="/login">
              Войти
            </Link>{' '}
            чтобы увидеть дропы брендов, на которые вы подписаны.
          </p>
        )
      ) : (
        <Listing
          campaign={!brand}
          key={path + (following ? auth.user?.id : '')}
          path={path}
          size={size}
          page={page}
          setPage={setPage}
        />
      )}
    </section>
  );
}

function Listing({
  path,
  size,
  page,
  setPage,
  home,
  campaign,
}: {
  path: string;
  size: number;
  page: number;
  setPage: (n: number) => void;
  home?: boolean;
  campaign?: boolean;
}) {
  const load = useReleases(path);
  const items = load.data?.items ?? [];
  useEffect(() => {
    if (page > 0 && load.data?.items.length === 0) setPage(page - 1);
  }, [page, load.data, setPage]);
  if (home && !items.length) return null;
  if (load.error) return <LoadError message="Не удалось загрузить дропы." retry={load.reload} />;
  if (!load.data) return <Loading />;
  const more = items.length > size && page * size + size <= 100000;
  return (
    <div className={home ? 'container releases campaigns' : ''}>
      {home && (
        <div className="release-heading">
          <h2>Предстоящие дропы</h2>
          <Link to="/drops">Все дропы →</Link>
        </div>
      )}
      {!items.length && <p>Пока нет дропов</p>}
      <div className="release-grid">
        {items.slice(0, size).map((d) => {
          const details = (
            <>
              <span className="eyebrow">{d.brand_name}</span>
              <h3>{d.title}</h3>
              {campaign && items.length === 1 && d.description && <p>{d.description}</p>}
              <ReleaseTime drop={d} elapsed={load.elapsed} campaign={campaign} />
              {campaign && (
                <span className="release-link">
                  К дропу <span aria-hidden="true">↗</span>
                </span>
              )}
            </>
          );
          return (
            <Link
              key={d.id}
              data-release-status={campaign ? d.status : undefined}
              to={'/drops/' + encodeURIComponent(d.slug)}
            >
              <Cover src={d.cover_url} />
              {campaign ? <div className="release-copy">{details}</div> : details}
            </Link>
          );
        })}
      </div>
      {load.finished && (
        <Button disabled={load.loading} onClick={load.reload}>
          Обновить
        </Button>
      )}
      {!home && (page > 0 || more) && (
        <nav className="pagination" aria-label="Страницы дропов">
          <Button disabled={!page} onClick={() => setPage(page - 1)}>
            Назад
          </Button>
          {page + 1}
          <Button disabled={!more} onClick={() => setPage(page + 1)}>
            Далее
          </Button>
        </nav>
      )}
    </div>
  );
}

export function DropPage() {
  const { slug = '' } = useParams();
  const load = useReleases('/drops/' + encodeURIComponent(slug), true);
  const d = load.data?.items[0];
  if (load.errorStatus === 404)
    return (
      <section className="container page">
        <h1>Дроп недоступен</h1>
        <Link to="/drops">Все дропы</Link>
      </section>
    );
  if (load.error) return <LoadError message="Не удалось загрузить дроп." retry={load.reload} />;
  if (!d) return <Loading />;
  const published = d.status === 'released' || d.status === 'archived';
  return (
    <article className="container releases">
      <div className="release-story">
        <Cover src={d.cover_url} />
        <div>
          <Link className="eyebrow" to={'/brands/' + encodeURIComponent(d.brand_slug)}>
            {d.brand_name} ↗
          </Link>
          <h1>{d.title}</h1>
          <ReleaseTime drop={d} elapsed={load.elapsed} />
          {load.finished && (
            <Button disabled={load.loading} onClick={load.reload}>
              Обновить
            </Button>
          )}
          <p>{d.description}</p>
        </div>
      </div>
      <h2>Состав дропа</h2>
      {published ? (
        <div className="product-grid">
          {d.cards?.length ? (
            d.cards.map((product) => <ProductTile key={product.id} product={product} />)
          ) : (
            <p>Нет доступных товаров</p>
          )}
        </div>
      ) : (
        <div className="release-grid">
          {d.teasers?.map((t) => (
            <div key={t.position}>
              <Media src={t.image_url} alt="" />
              <h3>{t.name}</h3>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}
