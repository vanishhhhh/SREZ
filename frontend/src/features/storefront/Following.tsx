import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { readBrand, readProductPage } from '../../lib/public-data';
import type { Brand, ProductPage } from '../../lib/types';
import { Button, Icon, LoadError, Media, Empty, PageTitle } from '../../components/ui';
import { BrandSkeletons, ProductCollection } from './shared';
import { BrandCover } from './BrandCover';
import './following.css';

type Item = { brand: Brand; following?: boolean; followers: number };
type Directory = { items: Item[]; total: number; subscriptions: number };
const plural = new Intl.PluralRules('ru');
export function followers(n: number) {
  const form = plural.select(n);
  return n + ' ' + (form === 'one' ? 'подписчик' : form === 'few' ? 'подписчика' : 'подписчиков');
}

function useDirectory(query: string, search = '') {
  const auth = useAuth();
  const signed = auth.status === 'authenticated';
  return useLoad(
    async (signal) => {
      if (search) {
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
        signal.throwIfAborted();
      }
      const data = await session.request<Directory>(
        (signed ? '/me/follows' : '/brand-directory') +
          query +
          (search ? '&q=' + encodeURIComponent(search) : ''),
        { auth: signed, signal },
      );
      return {
        ...data,
        items: data.items.map((item) => ({ ...item, brand: readBrand(item.brand) })),
      };
    },
    [query, search, auth.status, auth.user?.id],
  );
}

function Follow({ item, reload }: { item: Item; reload: () => Promise<void> }) {
  const navigate = useNavigate(),
    location = useLocation();
  const auth = useAuth();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  async function toggle() {
    if (busy) return;
    if (auth.status !== 'authenticated') {
      navigate('/login', { state: { from: location.pathname + location.search } });
      return;
    }
    setBusy(true);
    setError(false);
    try {
      await session.request('/me/follows/' + item.brand.id, {
        auth: true,
        method: item.following ? 'DELETE' : 'PUT',
      });
      await reload();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="follow-action">
      <span aria-live="polite">{followers(item.followers)}</span>
      <Button
        variant={item.following ? 'outline' : 'solid'}
        aria-pressed={!!item.following}
        title={item.following ? 'Отписаться' : undefined}
        loading={busy}
        disabled={auth.status === 'checking'}
        onClick={toggle}
      >
        {item.following ? 'Вы подписаны' : 'Подписаться'}
      </Button>
      {error && <span role="alert">Не удалось изменить подписку. Попробуйте ещё раз.</span>}
    </div>
  );
}

export function StoreFollow({ id }: { id: number }) {
  const result = useDirectory('/' + id);
  const item = result.data?.items[0];
  if (item) return <Follow key={id} item={item} reload={result.reload} />;
  if (result.error) return <LoadError message={result.error} retry={result.reload} />;
  return <span role="status" aria-label="Загружаем подписку" className="spinner" />;
}

// Unicode White_Space matches Go strings.Fields. FEFF remains literal.
export function normalizeBrandSearch(value: string) {
  return value.replace(/\p{White_Space}+/gu, ' ').replace(/^ | $/g, '');
}

export function BrandsPage() {
  const [params, setParams] = useSearchParams();
  const only = params.get('view') === 'following';
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.get('page') || '1', 10) || 1));
  const auth = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const raw = params.get('q') ?? '';
  const search = normalizeBrandSearch(raw);
  const result = useDirectory('?view=' + (only ? 'following' : 'all') + '&page=' + page, search);
  const { error, loading, reload } = result;
  // Retain cards while typing, never across sessions, or tabs.
  const scope = JSON.stringify([auth.status, auth.user?.id, only]);
  const [previous, setPrevious] = useState<{ scope: string; data: Directory } | null>(null);
  useLayoutEffect(() => {
    if (result.data) setPrevious({ scope, data: result.data });
    else if (!loading || previous?.scope !== scope) setPrevious(null);
  }, [scope, result.data, loading, previous?.scope]);
  const data = result.data ?? (loading && previous?.scope === scope ? previous.data : null);
  function edit(value: string) {
    const next = new URLSearchParams(params);
    next.delete('page');
    if (value) next.set('q', value);
    else next.delete('q');
    setParams(next, { replace: true });
  }
  function clear() {
    edit('');
    input.current?.focus();
  }
  function go(following: boolean, p = 1) {
    const next = new URLSearchParams(params);
    if (following) next.set('view', 'following');
    else next.delete('view');
    if (p > 1) next.set('page', String(p));
    else next.delete('page');
    setParams(next);
  }
  return (
    <div className="container page brand-discovery">
      <div className="directory-heading">
        <PageTitle title="Бренды" />
        <div className="directory-tools">
          <div className="directory-search" role="search">
            {loading ? (
              <span className="spinner" role="status" aria-label="Загружаем бренды" />
            ) : (
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="7" />
                <path d="m15 15 6 6" />
              </svg>
            )}
            <input
              ref={input}
              type="search"
              aria-label="Найти бренд"
              placeholder="Найти бренд"
              maxLength={100}
              value={raw}
              onInput={(event) => edit(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && raw && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  clear();
                }
              }}
            />
            {raw && (
              <button type="button" aria-label="Очистить поиск" onClick={clear}>
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
          <div className="follow-tabs">
            <Button
              aria-pressed={!only}
              variant={only ? 'ghost' : 'solid'}
              onClick={() => go(false)}
            >
              Все бренды
            </Button>
            <Button aria-pressed={only} variant={only ? 'solid' : 'ghost'} onClick={() => go(true)}>
              Подписки ({data?.subscriptions ?? '…'})
            </Button>
          </div>
        </div>
      </div>
      {loading && !data ? (
        <BrandSkeletons />
      ) : error ? (
        <LoadError message={error} retry={reload} />
      ) : only && auth.status !== 'authenticated' ? (
        <Link
          className="button button--outline"
          to="/login"
          state={{ from: '/brands?' + params.toString() }}
        >
          Войти, чтобы увидеть подписки
        </Link>
      ) : loading && !data?.items.length ? (
        <BrandSkeletons />
      ) : search && !data?.items.length ? (
        <div role="status">
          <Empty
            title={only ? 'В подписках ничего не найдено' : 'Бренды не найдены'}
            action={
              <Button variant="outline" onClick={clear}>
                Сбросить поиск
              </Button>
            }
          >
            Попробуйте другое название
          </Empty>
        </div>
      ) : data?.items.length ? (
        <div className="brand-directory" aria-busy={loading}>
          {data.items.map((item) => {
            const { brand } = item;
            return (
              <article key={brand.id} className="follow-row">
                <Link to={'/brands/' + brand.slug} className="brand-directory__row">
                  <div className="directory-cover">
                    <BrandCover brand={brand} />
                  </div>
                  <h2>{brand.name}</h2>
                  {brand.description && <p>{brand.description}</p>}
                </Link>
                <Follow item={item} reload={reload} />
              </article>
            );
          })}
        </div>
      ) : (
        page === 1 && (
          <>
            <Empty title={only ? 'Пока нет подписок' : 'Пока нет опубликованных брендов'} />
            {only && <Button onClick={() => go(false)}>Все бренды</Button>}
          </>
        )
      )}
      {page > 1 && (
        <Button variant="outline" onClick={() => go(only, page - 1)}>
          Назад
        </Button>
      )}
      {!loading && data && page < 1000 && page * 24 < data.total && (
        <Button onClick={() => go(only, page + 1)}>Далее</Button>
      )}
    </div>
  );
}

export function Personal() {
  const result = useDirectory('?view=following');
  if (!result.data?.items.length) return null;
  return (
    <section className="container home-section">
      <div className="section-heading">
        <h2>Твои бренды</h2>
        <Link className="text-link" to="/brands?view=following">
          Все подписки
        </Link>
      </div>
      <div className="follow-strip">
        {result.data.items.map(({ brand }) => (
          <Link className="brand-tile" key={brand.id} to={'/brands/' + brand.slug}>
            <Media
              src={brand.logo_url || brand.banner_url}
              alt=""
              className="brand-tile__cover brand-tile__cover--logo"
            />
            <span className="brand-tile__name">{brand.name}</span>
          </Link>
        ))}
      </div>
      <Arrivals />
    </section>
  );
}

function Arrivals() {
  const latest = useLoad(async (signal) => {
    const { data, headers } = await session.requestWithHeaders<ProductPage['items']>(
      '/me/following-products',
      { auth: true, signal },
    );
    return readProductPage(data, headers);
  }, []);
  if (!latest.data?.items.length) return null;
  return (
    <>
      <div className="section-heading">
        <h2>Новинки твоих брендов</h2>
      </div>
      <ProductCollection {...latest} empty={null} />
    </>
  );
}
