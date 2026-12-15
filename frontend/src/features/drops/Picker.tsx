import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Loading, LoadError } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { label, type Candidate, type Member } from './model';

export function Pages({
  offset,
  more,
  set,
}: {
  offset: number;
  more: boolean;
  set: (n: number) => void;
}) {
  return (
    <div className="drop-line">
      <Button variant="ghost" disabled={!offset} onClick={() => set(offset - 10)}>
        Назад
      </Button>
      {offset / 10 + 1}
      <Button variant="ghost" disabled={!more || offset >= 100000} onClick={() => set(offset + 10)}>
        Далее
      </Button>
    </div>
  );
}
const reasons = {
  published: 'Уже опубликован',
  hidden: 'Скрыт',
  reserved: 'В другом дропе',
  publication_history_unverified: 'Был опубликован или история неизвестна',
};
function product(p: Member, brand: number) {
  return (
    <Link className="text-link" to={'/studio/brands/' + brand + '/products/' + p.id}>
      {p.name || 'Товар №' + p.id} ·{' '}
      {label(
        { draft: 'Черновик', published: 'Опубликован', hidden: 'Скрыт' },
        p.status,
        'Карточка',
      )}
    </Link>
  );
}
export function Members({
  items,
  brand,
  change,
  check,
}: {
  items: Member[];
  brand: number;
  change?: (items: Member[]) => void;
  check: boolean;
}) {
  function move(i: number, to: number) {
    const next = items.slice();
    next.splice(to, 0, ...next.splice(i, 1));
    change?.(next);
  }
  return (
    <>
      <h3>Состав · {items.length} / 50</h3>
      {items.map((p, i) => (
        <div className="drop-line" key={p.id}>
          <div>
            {i + 1}. {product(p, brand)}
            {check && (
              <p>
                {p.publication_ready === undefined
                  ? 'Проверим после сохранения'
                  : p.publication_ready
                    ? 'Готов к публикации'
                    : 'Не готов · проверьте карточку'}
              </p>
            )}
          </div>
          {change && (
            <div>
              <Button
                variant="ghost"
                aria-label={'Выше ' + p.name}
                disabled={!i}
                onClick={() => move(i, i - 1)}
              >
                ↑
              </Button>
              <Button
                variant="ghost"
                aria-label={'Ниже ' + p.name}
                disabled={i === items.length - 1}
                onClick={() => move(i, i + 1)}
              >
                ↓
              </Button>
              <Button variant="ghost" onClick={() => change(items.filter((x) => x.id !== p.id))}>
                Убрать
              </Button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}
export function Picker({
  path,
  items,
  brand,
  change,
}: {
  path: string;
  items: Member[];
  brand: number;
  change: (items: Member[]) => void;
}) {
  const [q, search] = useState(''),
    [offset, set] = useState(0);
  const list = useLoad(
    (signal) =>
      session.request<{ items: Candidate[]; has_more: boolean }>(
        path + '/products?' + new URLSearchParams({ q, limit: '10', offset: String(offset) }),
        { signal, auth: true },
      ),
    [path, q, offset],
  );
  return (
    <>
      <label>
        Поиск товаров
        <input
          type="search"
          maxLength={100}
          value={q}
          onChange={(e) => {
            search(e.target.value);
            set(0);
          }}
        />
      </label>
      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <LoadError message="Не удалось загрузить товары" retry={list.reload} />
      ) : list.data?.items?.length ? (
        list.data.items.map((p) => {
          const selected = items.some((x) => x.id === p.id);
          return (
            <div key={p.id} className="drop-line">
              {product(p, brand)}
              {selected ? (
                'В составе'
              ) : p.eligible ? (
                <Button
                  variant="outline"
                  disabled={items.length >= 50}
                  onClick={() => change([...items, p])}
                >
                  Добавить
                </Button>
              ) : (
                label(reasons, p.unavailable_reason ?? '', 'Недоступен')
              )}
            </div>
          );
        })
      ) : (
        'Товаров не найдено'
      )}
      <Pages offset={offset} set={set} more={!!list.data?.has_more} />
    </>
  );
}
