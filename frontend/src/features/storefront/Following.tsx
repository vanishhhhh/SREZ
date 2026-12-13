import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { readBrand, readProductPage } from '../../lib/public-data';
import type { Brand, ProductPage } from '../../lib/types';
import { Button, LoadError, Media, Empty, PageTitle } from '../../components/ui';
import { BrandSkeletons, ProductCollection } from './shared';
import './following.css';

type Item = { brand: Brand; following?: boolean; followers: number };
type Directory = { items: Item[]; total: number; subscriptions: number };
const plural = new Intl.PluralRules('ru');
export function followers(n: number) {
  const form = plural.select(n);
  return n + ' ' + (form === 'one' ? 'подписчик' : form === 'few' ? 'подписчика' : 'подписчиков');
}

function useDirectory(query: string) {
  const auth = useAuth();
  const signed = auth.status === 'authenticated';
  return useLoad(
    async (signal) => {
      const data = await session.request<Directory>(
        (signed ? '/me/follows' : '/brand-directory') + query,
        { auth: signed, signal },
      );
      return {
        ...data,
        items: data.items.map((item) => ({ ...item, brand: readBrand(item.brand) })),
      };
    },
    [query, auth.status, auth.user?.id],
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
  return (
    <div className="container storefront-follow">
      {item ? (
        <Follow key={id} item={item} reload={result.reload} />
      ) : result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : (
        <span role="status" aria-label="Загружаем подписку" className="spinner" />
      )}
    </div>
  );
}

export function BrandsPage() {
  const [params, setParams] = useSearchParams();
  const only = params.get('view') === 'following';
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.get('page') || '1', 10) || 1));
  const auth = useAuth();
  const result = useDirectory('?view=' + (only ? 'following' : 'all') + '&page=' + page);
  const { data, error, loading, reload } = result;
  function go(following: boolean, p = 1) {
    const next = new URLSearchParams(params);
    if (following) next.set('view', 'following');
    else next.delete('view');
    if (p > 1) next.set('page', String(p));
    else next.delete('page');
    setParams(next);
  }
  return (
    <div className="container page">
      <PageTitle title="Бренды" />
      <div className="follow-tabs">
        <Button aria-pressed={!only} variant={only ? 'ghost' : 'solid'} onClick={() => go(false)}>
          Все бренды
        </Button>
        <Button aria-pressed={only} variant={only ? 'solid' : 'ghost'} onClick={() => go(true)}>
          Подписки ({data?.subscriptions ?? '…'})
        </Button>
      </div>
      {loading && !data ? (
        <BrandSkeletons />
      ) : error ? (
        <LoadError message={error} retry={reload} />
      ) : only && auth.status !== 'authenticated' ? (
        <Link
          className="button button--outline"
          to="/login"
          state={{ from: '/brands?view=following' }}
        >
          Войти, чтобы увидеть подписки
        </Link>
      ) : data?.items.length ? (
        <div className="brand-directory">
          {data.items.map((item, i) => {
            const { brand } = item;
            return (
              <div key={brand.id} className="follow-row">
                <Link to={'/brands/' + brand.slug} className="brand-directory__row">
                  <span className="mono">{String((page - 1) * 24 + i + 1).padStart(2, '0')}</span>
                  <div className="brand-directory__name">
                    <Media src={brand.logo_url} alt={'Логотип ' + brand.name} />
                    <h2>{brand.name}</h2>
                  </div>
                  <p>{brand.description}</p>
                </Link>
                <Follow item={item} reload={reload} />
              </div>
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
      {data && page < 1000 && page * 24 < data.total && (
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
