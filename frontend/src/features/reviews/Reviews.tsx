import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/Auth';
import { Button, Field, LoadError, Notice } from '../../components/ui';
import { errorText } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import { reviewsApi, showReviewPagination, validReviewText } from './api';
import type { ReviewSort } from './api';
import './reviews.css';

export function Reviews({ productId, inline = false }: { productId: number; inline?: boolean }) {
  const auth = useAuth();
  const { hash } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const formHeadingId = useId();
  const initialized = useRef(false);
  useEffect(() => {
    if (!inline && hash === '#reviews' && heading.current) {
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'start' });
    }
  }, [hash, inline]);
  const [sort, setSort] = useState<ReviewSort>('newest');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const list = useLoad(
    (signal) => (inline ? Promise.resolve(null) : reviewsApi.list(productId, page, sort, signal)),
    [productId, page, sort, inline],
  );
  const mine = useLoad(
    (signal) =>
      auth.status === 'authenticated' ? reviewsApi.mine(productId, signal) : Promise.resolve(null),
    [productId, auth.status, auth.user?.id],
  );
  const own = mine.data?.review;
  useEffect(() => {
    if (!inline || initialized.current || mine.loading || mine.error || !mine.data) return;
    initialized.current = true;
    if (mine.data.review || mine.data.can_review) {
      setRating(mine.data.review?.rating ?? 0);
      setText(mine.data.review?.text ?? '');
      setEditing(true);
    }
  }, [inline, mine.loading, mine.error, mine.data]);
  const refresh = async () => {
    await Promise.all([list.reload(), mine.reload()]);
  };
  const start = () => {
    setRating(own?.rating ?? 0);
    setText(own?.text ?? '');
    setError('');
    setMessage('');
    setEditing(true);
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!rating || !validReviewText(text)) {
      setError('Выберите оценку и напишите отзыв длиной до 2000 символов.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await reviewsApi.save(productId, !!own, rating, text.trim());
      setEditing(false);
      setMessage('Отзыв сохранён.');
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (busy || !window.confirm('Удалить отзыв?')) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await reviewsApi.remove(productId);
      setEditing(false);
      setMessage('Отзыв удалён.');
      if (page > 1) {
        setPage(1);
        await mine.reload();
      } else {
        await refresh();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      id={inline ? undefined : 'reviews'}
      className={inline ? 'reviews reviews--inline' : 'reviews'}
      aria-labelledby={headingId}
    >
      <h2 id={headingId} ref={heading} tabIndex={-1}>
        {inline ? 'Отзыв о товаре' : 'Отзывы'}
      </h2>
      {!inline &&
        (list.error ? (
          <LoadError message={list.error} retry={list.reload} />
        ) : list.data ? (
          <>
            <div className="reviews__summary">
              <div>
                <strong className="reviews__average">
                  {list.data.review_count ? list.data.average_rating.toFixed(1) : '—'}
                </strong>
                <p>Отзывов: {list.data.review_count}</p>
              </div>
              <div className="reviews__distribution" aria-label="Распределение оценок">
                {[5, 4, 3, 2, 1].map((n) => (
                  <div key={n} className="reviews__distribution-row">
                    <span>{n} ★</span>
                    <meter
                      aria-label={`Оценок ${n}: ${list.data!.rating_distribution[String(n)] || 0}`}
                      min="0"
                      max={Math.max(list.data!.review_count, 1)}
                      value={list.data!.rating_distribution[String(n)] || 0}
                    >
                      {list.data!.rating_distribution[String(n)] || 0}
                    </meter>
                    <span>{list.data!.rating_distribution[String(n)] || 0}</span>
                  </div>
                ))}
              </div>
            </div>
            {list.data.review_count === 0 && <p>Пока нет отзывов.</p>}
            <label className="reviews__sort">
              Сортировка{' '}
              <select
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as ReviewSort);
                  setPage(1);
                }}
              >
                <option value="newest">Сначала новые</option>
                <option value="oldest">Сначала старые</option>
                <option value="rating_high">Сначала высокая оценка</option>
                <option value="rating_low">Сначала низкая оценка</option>
              </select>
            </label>
            <div className="reviews__list">
              {list.data.reviews.map((review) => (
                <article className="reviews__item" key={review.id}>
                  <div className="reviews__item-heading">
                    <strong>{review.author.display_name}</strong>
                    <time dateTime={review.created_at}>
                      {new Date(review.created_at).toLocaleDateString('ru-RU')}
                    </time>
                  </div>
                  <p aria-label={`Оценка ${review.rating} из 5`}>
                    {'★'.repeat(review.rating)}
                    {'☆'.repeat(5 - review.rating)}
                  </p>
                  <p className="reviews__text">{review.text}</p>
                </article>
              ))}
            </div>
            {showReviewPagination(page, list.data.review_count, list.data.limit) && (
              <nav className="reviews__pagination" aria-label="Страницы отзывов">
                <Button
                  variant="outline"
                  disabled={page <= 1 || list.loading}
                  onClick={() => setPage(page - 1)}
                >
                  Назад
                </Button>
                <span>Страница {page}</span>
                <Button
                  variant="outline"
                  disabled={page * list.data.limit >= list.data.review_count || list.loading}
                  onClick={() => setPage(page + 1)}
                >
                  Далее
                </Button>
              </nav>
            )}
          </>
        ) : (
          <p>Загружаем отзывы…</p>
        ))}
      <div className="reviews__action">
        <Notice>{message}</Notice>
        <Notice error>{error}</Notice>
        {auth.status === 'authenticated' ? (
          mine.error ? (
            <LoadError
              message={
                mine.errorStatus === 404
                  ? 'Товар недоступен. Оставить отзыв сейчас нельзя.'
                  : mine.error
              }
              retry={mine.reload}
            />
          ) : mine.loading ? (
            <p>Проверяем возможность оставить отзыв…</p>
          ) : editing ? (
            <form onSubmit={submit} aria-labelledby={formHeadingId}>
              <h3 id={formHeadingId}>{own ? 'Изменить отзыв' : 'Ваш отзыв'}</h3>
              <ReviewRating rating={rating} onChange={setRating} />
              <Field label="Отзыв" hint="До 2000 символов">
                <textarea
                  name="text"
                  required
                  rows={5}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </Field>
              <div className="reviews__buttons">
                <Button type="submit" loading={busy}>
                  Сохранить
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setError('');
                  }}
                >
                  Отмена
                </Button>
              </div>
            </form>
          ) : own ? (
            <div className="reviews__buttons">
              <Button variant="outline" onClick={start} disabled={busy}>
                Изменить отзыв
              </Button>
              <Button variant="outline" onClick={() => void remove()} disabled={busy}>
                Удалить отзыв
              </Button>
            </div>
          ) : mine.data?.can_review ? (
            <Button onClick={start}>Написать отзыв</Button>
          ) : (
            <p>Оставить отзыв можно после подтверждённой покупки.</p>
          )
        ) : auth.status === 'anonymous' ? (
          <p>
            <Link to="/login" state={{ from: `/products/${productId}` }}>
              Войдите
            </Link>
            , чтобы оставить отзыв после покупки.
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function ReviewRating({
  rating,
  onChange,
}: {
  rating: number;
  onChange: (value: number) => void;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  return (
    <fieldset
      className="reviews__rating"
      onPointerLeave={() => setHovered(null)}
      onPointerCancel={() => setHovered(null)}
      onPointerDown={(event) => {
        if (event.pointerType !== 'mouse') setHovered(null);
      }}
    >
      <legend>Оценка</legend>
      {[1, 2, 3, 4, 5].map((n) => (
        <label
          key={n}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') setHovered(n);
          }}
        >
          <input
            type="radio"
            name="rating"
            value={n}
            required
            checked={rating === n}
            onChange={() => {
              setHovered(null);
              onChange(n);
            }}
          />
          <svg
            className={
              isRatingStarFilled(n, rating, hovered)
                ? 'reviews__star reviews__star--selected'
                : 'reviews__star'
            }
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M12 2.5 14.94 8.46 21.52 9.42 16.76 14.06 17.88 20.62 12 17.52 6.12 20.62 7.24 14.06 2.48 9.42 9.06 8.46 12 2.5Z" />
          </svg>
          <span className="sr-only">{n} из 5</span>
        </label>
      ))}
    </fieldset>
  );
}

export function isRatingStarFilled(star: number, rating: number, hovered: number | null) {
  return star <= (hovered ?? rating);
}
