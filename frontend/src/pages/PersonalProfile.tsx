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
export function PersonalProfile({ user }: { user: Profile }) {
  const { data, error, reload } = useLoad(statistics, [user.id]);
  const name = user.display_name || user.username;
  return (
    <div className="container page personal">
      <div className="personal-heading">
        <h1>Мой профиль</h1>
        <Link className="button button--outline" to="/account#edit">
          Редактировать профиль
        </Link>
      </div>
      <section className="personal-print" aria-labelledby="personal-name">
        <div className="personal-identity">
          <Avatar large name={name} url={user.avatar_url} />
          <div>
            <p>@{user.username}</p>
            <h2 id="personal-name">{name}</h2>
          </div>
        </div>
        {data && (
          <div className="personal-tenure">
            <div>
              <strong>{data.days.toLocaleString('ru-RU')}</strong>
              <span>{dayLabel(data.days)} в SREZ</span>
            </div>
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
