import type { Ref } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, LoadError, Loading } from '../components/ui';
import { useLoad } from '../lib/hooks';
import { session } from '../lib/client';
import type { Profile } from '../lib/types';
import { ApiError } from '../lib/http';

interface Statistics {
  joined_at: string;
  days: number;
  purchases: number;
  favorites: number;
  subscriptions: number;
}
async function statistics(signal: AbortSignal) {
  const value = await session.request<Statistics>('/profile/statistics', { auth: true, signal });
  if (
    !value ||
    typeof value.joined_at !== 'string' ||
    !Number.isFinite(Date.parse(value.joined_at)) ||
    ![value.days, value.purchases, value.favorites, value.subscriptions].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw new ApiError(502, 'invalid response');
  return value;
}
const days = new Intl.PluralRules('ru');
function dayLabel(count: number) {
  const form = days.select(count);
  return form === 'one' ? 'день' : form === 'few' ? 'дня' : 'дней';
}
const metrics = [
  ['purchases', 'Завершённые покупки', '/orders'],
  ['favorites', 'В избранном', '/favorites'],
  ['subscriptions', 'Подписки на бренды', '/brands?view=following'],
] as const;
export function PersonalProfile({
  user,
  editLink,
}: {
  user: Profile;
  editLink: Ref<HTMLAnchorElement>;
}) {
  const { data, error, reload } = useLoad(statistics, [user.id]);
  const name = user.display_name || user.username;
  return (
    <div className="container page personal">
      <div className="personal-heading">
        <h1>Мой профиль</h1>
        <Link ref={editLink} className="button button--outline" to="/account#edit">
          Редактировать профиль
        </Link>
      </div>
      <section className="personal-print" data-tone={user.id % 5} aria-labelledby="personal-name">
        <svg
          className="personal-fold"
          viewBox="0 0 500 320"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path fill="currentColor" opacity=".24" d="M22 320 223 0H476L208 320Z" />
          <path fill="currentColor" opacity=".44" d="M192 0H476L292 140Z" />
          <path fill="#161819" opacity=".34" d="M292 140 476 0h24v320H414Z" />
          <path fill="currentColor" opacity=".32" d="M0 320 500 90v230Z" />
          <path
            fill="none"
            stroke="currentColor"
            opacity=".75"
            d="M55 320 302 0M0 320 500 90M192 0 414 320"
          />
        </svg>
        <span className="personal-mark" aria-hidden="true">
          SREZ<sup>®</sup>
        </span>
        <div className="personal-identity">
          <Avatar large name={name} url={user.avatar_url} />
          <div>
            <h2 id="personal-name">{name}</h2>
            <p>@{user.username}</p>
          </div>
        </div>
        {data && (
          <div className="personal-tenure">
            {data.days === 0 ? (
              <span>Твоя история начинается</span>
            ) : (
              <div>
                <strong>{data.days.toLocaleString('ru-RU')}</strong>
                <span>{dayLabel(data.days)} в SREZ</span>
              </div>
            )}
            <time dateTime={data.joined_at}>
              С {new Date(data.joined_at).toLocaleDateString('ru-RU', { dateStyle: 'long' })}
            </time>
          </div>
        )}
      </section>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="personal-metrics">
          {metrics.map(([key, label, to]) => (
            <Link key={key} to={to}>
              <strong>{data[key].toLocaleString('ru-RU')}</strong>
              <span>{label}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
