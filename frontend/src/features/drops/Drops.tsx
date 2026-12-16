import { useEffect, useRef, useState } from 'react';
import { Button, Confirm, Empty, Loading, LoadError, Notice } from '../../components/ui';
import { useConfirmDiscard, useUnsavedChanges } from '../../components/UnsavedChanges';
import { session } from '../../lib/client';
import { ApiError } from '../../lib/http';
import { useDropLoad, useReleaseRefresh } from './refresh';
import type { Brand } from '../../lib/types';
import { beginUpload, putUpload, validateFile } from '../media/api';
import { useImage } from '../media/useImage';
import { Members, Pages, Picker } from './Picker';
import {
  actions,
  countdown,
  form,
  instant,
  moments,
  utcOffset,
  reconcile,
  label,
  statuses,
  type Detail,
  type Drop,
} from './model';
import './drops.css';

function Cover({ id, banner, small = false }: { id?: number; banner?: string; small?: boolean }) {
  const width = small ? 480 : window.innerWidth > 960 ? 1440 : 960;
  const image = useImage(id ? '/media/assets/' + id + '/content?width=' + width : banner, true);
  return image.src ? (
    <img alt="" src={image.src} />
  ) : (
    <span className="drop-placeholder">
      {image.failed ? 'Недоступно' : image.loading ? '…' : 'SREZ'}
    </span>
  );
}
const date = (v: string) => new Date(v).toLocaleString('ru-RU') + ' ' + utcOffset(new Date(v));
function overdue(d: Drop, now: number) {
  return d.status === 'scheduled' && Date.parse(d.release_at) <= now;
}
function State({ d, now }: { d: Drop; now: number }) {
  return (
    <div aria-live="off">
      <strong>{statuses[d.status]}</strong> · {date(d.released_at || d.release_at)}
      {d.status === 'scheduled' && (
        <p>
          {overdue(d, now)
            ? d.attempt_count
              ? 'Ожидает повторной попытки'
              : 'Ожидает подтверждения выпуска'
            : 'Прогноз · ' + countdown(d.release_at, now)}
        </p>
      )}
      {d.status === 'scheduled' && !!d.attempt_count && (
        <p>
          {label(
            {
              inactive_brand: 'Бренд неактивен',
              invalid_product: 'Проверьте карточки товаров',
              timeout: 'Истекло время операции',
              storage: 'Сервис временно недоступен',
            },
            d.last_error ?? '',
            'Сбой выпуска',
          )}{' '}
          · Попыток {d.attempt_count}
          {d.next_attempt_at && ' · Следующая попытка ' + date(d.next_attempt_at)}
        </p>
      )}
    </div>
  );
}
function useClock() {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
export function Drops({ brand }: { brand: Brand }) {
  const [id, open] = useState<number | null>(null);
  const [filter, setFilter] = useState(''),
    [offset, set] = useState(0);
  const base = '/workspace/brands/' + brand.id + '/drops';
  return (
    <section className="drops">
      {id === null ? (
        <List {...{ base, brand, filter, offset, set, open, setFilter }} />
      ) : (
        <EditorHost key={id} {...{ id, brand, base, open }} />
      )}
    </section>
  );
}
function List({
  base,
  brand,
  filter,
  offset,
  set,
  open,
  setFilter,
}: {
  base: string;
  brand: Brand;
  filter: string;
  offset: number;
  set: (n: number) => void;
  open: (n: number) => void;
  setFilter: (s: string) => void;
}) {
  const now = useClock();
  const list = useDropLoad(
    (signal) =>
      session.request<{ items: Drop[] }>(
        base + '?limit=11&offset=' + offset + (filter ? '&status=' + filter : ''),
        { auth: true, signal },
      ),
    [base, filter, offset],
  );
  const rows = list.data?.items?.slice(0, 10) ?? [];
  useReleaseRefresh(
    rows.some((d) => overdue(d, now)),
    list.poll,
  );
  return (
    <>
      <div className="drop-tools">
        <h2>Дропы</h2>
        <select
          aria-label="Статус"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            set(0);
          }}
        >
          <option value="">Все статусы</option>
          {Object.entries(statuses).map(([v, s]) => (
            <option key={v} value={v}>
              {s}
            </option>
          ))}
        </select>
        <Button onClick={() => open(0)}>Создать дроп</Button>
      </div>
      {list.loading && !rows.length ? (
        <Loading />
      ) : list.error ? (
        <LoadError message="Не удалось загрузить дропы" retry={list.reload} />
      ) : rows.length ? (
        rows.map((d) => (
          <article key={d.id} className="drop-line panel">
            <Cover
              small
              id={d.cover_media_id}
              banner={d.use_banner ? brand.banner_url : undefined}
            />
            <div className="drop-info">
              <h3>{d.title}</h3>Товаров · {d.product_ids?.length ?? 0}
              <State d={d} now={now} />
            </div>
            <Button variant="outline" onClick={() => open(d.id)}>
              {d.status === 'draft' ? 'Редактировать' : 'Открыть'}
            </Button>
          </article>
        ))
      ) : (
        <Empty title={filter || offset ? 'Дропы не найдены' : 'Дропов пока нет'}>
          {filter || offset
            ? 'Измените статус или вернитесь к началу списка.'
            : 'Новые дропы этого бренда появятся здесь.'}
        </Empty>
      )}
      <Pages offset={offset} set={set} more={(list.data?.items?.length ?? 0) > 10} />
    </>
  );
}
type Host = { id: number; base: string; brand: Brand; open: (id: number | null) => void };
function EditorHost(props: Host) {
  const { id, base } = props;
  const path = base + (id ? '/' + id : '');
  const detail = useDropLoad(
    (signal) =>
      id ? session.request<Detail>(path, { auth: true, signal }) : Promise.resolve(null),
    [path],
  );
  const discard = useConfirmDiscard();
  return (
    <>
      <Button variant="ghost" onClick={() => discard(() => props.open(null))}>
        ← Все дропы
      </Button>
      {detail.error ? (
        <LoadError message="Не удалось прочитать дроп" retry={detail.reload} />
      ) : id && !detail.data ? (
        <Loading />
      ) : (
        <Editor
          key={JSON.stringify([detail.data?.version, detail.data?.products])}
          {...props}
          path={path}
          d={detail.data ?? undefined}
          reload={detail.reload}
          poll={detail.poll}
          refreshing={detail.loading}
        />
      )}
    </>
  );
}
function Editor({
  brand,
  d: snapshot,
  poll,
  path,
  reload,
  open,
  refreshing,
}: Host & {
  poll: () => Promise<void>;
  d?: Detail;
  path: string;
  reload: () => Promise<void>;
  refreshing: boolean;
}) {
  const [adopted, adopt] = useState<Detail>();
  const d = adopted ?? snapshot;
  const [conflict, compare] = useState<Detail | null>();
  const [f, set] = useState(() => form(d));
  const [error, fail] = useState(''),
    [busy, lock] = useState(false);
  const pending = useRef(false);
  const [action, ask] = useState<keyof typeof actions>();
  const now = useClock();
  const initial = form(d);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const clear = useUnsavedChanges(dirty || busy, 'Дроп', JSON.stringify(f));
  const draft = !d || d.status === 'draft',
    scheduled = d?.status === 'scheduled';
  const options = moments(f.time);
  const release =
    f.time === initial.time && f.choice === initial.choice && d
      ? d.release_at
      : instant(f.time, f.choice);
  const future = !!release && Date.parse(release) > now;
  const valid = !!f.title.trim() && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug);
  const checks: [string, boolean][] = [
    ['Основное', valid],
    ['Состав', !!f.products.length],
    ['Товары готовы', !!d?.publication_ready && !dirty],
    ['Будущая дата', future],
    ['Бренд активен', d?.brand_active ?? brand.status === 'active'],
  ];
  useReleaseRefresh(
    !!d && overdue(d, now) && !dirty && !busy && !action && conflict === undefined && !error,
    poll,
  );
  async function readConflict() {
    try {
      const latest = await session.request<Detail>(path, { auth: true });
      if (latest.version === d?.version) {
        compare(undefined);
        fail('Конфликт. Проверьте уникальность slug, дату, готовность и резерв товаров.');
      } else {
        compare(latest);
        fail('');
      }
    } catch {
      compare(null);
      fail('Конфликт. Не удалось прочитать новую версию. Ввод сохранён.');
    }
  }

  async function run(op: keyof typeof actions | 'save' | 'upload', file?: File) {
    if (pending.current || refreshing || (conflict !== undefined && op !== 'reload')) return;
    pending.current = true;
    lock(true);
    fail('');
    try {
      if (op === 'reload') {
        clear();
        set(initial);
        compare(undefined);
        adopt(undefined);
        await reload();
        return;
      }
      let next = d?.id;
      if (op === 'upload' && file && d) {
        try {
          validateFile(file);
        } catch {
          fail('Выберите JPEG, PNG или WebP до 5 МБ.');
          return;
        }
        const url = await beginUpload(file, {
          purpose: 'drop_cover',
          brand_id: brand.id,
          drop_id: d.id,
          version: d.version,
        });
        await putUpload(url, file);
      } else {
        const version = d?.version;
        const body =
          op === 'save'
            ? {
                title: f.title.trim(),
                slug: f.slug,
                description: f.description,
                use_banner: f.use_banner,
                product_ids: f.products.map((p) => p.id),
                release_at: release,
                version,
              }
            : op === 'reschedule'
              ? { version, release_at: release }
              : { version };
        const saved = await session.request<Drop>(path + (op === 'save' ? '' : '/' + op), {
          auth: true,
          method: op === 'cover' ? 'DELETE' : op === 'save' && d ? 'PUT' : 'POST',
          body,
        });
        next = saved.id;
      }
      clear();
      if (!d && next) open(next);
      else await reload();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 409 && d) {
        await readConflict();
        return;
      }
      fail(
        status === 409
          ? 'Конфликт. Проверьте slug и резерв товаров.'
          : status === 403 || status === 404
            ? 'Дроп недоступен. Проверьте права.'
            : status === 400
              ? 'Проверьте поля и формат данных.'
              : 'Операция не подтверждена. Проверьте состояние дропа перед повтором.',
      );
    } finally {
      pending.current = false;
      lock(false);
      ask(undefined);
    }
  }
  const change = (products: typeof f.products) => set({ ...f, products });
  const disabled = busy || refreshing;
  return (
    <>
      <h2>{d ? d.title : 'Новый дроп'}</h2>
      {d && <State d={d} now={now} />}
      {conflict !== undefined && d && (
        <section className="panel" role="alert">
          {conflict ? (
            <>
              <h3>
                Конфликт версий · {d.version} → {conflict.version}
              </h3>
              <p>
                На сервере · {statuses[conflict.status]} · {conflict.title} · {conflict.slug} ·{' '}
                {date(conflict.release_at)}
              </p>
              <p>{conflict.description}</p>
              <p>
                Баннер · {conflict.use_banner ? 'да' : 'нет'} · Состав ·{' '}
                {conflict.products.map((p) => p.name).join(' → ') || 'пусто'}
              </p>
              {dirty && conflict.status === d.status ? (
                <>
                  <p>
                    Ваши правки заменят соответствующие поля новой версии, включая состав, если он
                    изменён вами. Проверьте результат перед сохранением.
                  </p>
                  <Button
                    disabled={disabled}
                    onClick={() => {
                      set(reconcile(d, f, conflict));
                      adopt(conflict);
                      compare(undefined);
                      fail('');
                    }}
                  >
                    Перенести мои правки
                  </Button>
                </>
              ) : (
                dirty && (
                  <p>
                    Статус изменился. Перенос правок недоступен. Скопируйте нужные данные до
                    обновления.
                  </p>
                )
              )}
            </>
          ) : (
            <Button
              disabled={disabled}
              onClick={async () => {
                lock(true);
                try {
                  await readConflict();
                } finally {
                  lock(false);
                }
              }}
            >
              Повторить чтение
            </Button>
          )}
          <Button
            disabled={disabled}
            variant="outline"
            onClick={() => (dirty ? ask('reload') : run('reload'))}
          >
            Загрузить серверную версию
          </Button>
        </section>
      )}
      <fieldset disabled={disabled || conflict !== undefined} className="drop-grid">
        <div>
          {draft && (
            <section className="panel">
              <h3>Основное</h3>
              <label>
                Название
                <input
                  maxLength={120}
                  value={f.title}
                  onChange={(e) => set({ ...f, title: e.target.value })}
                />
              </label>
              <label>
                Описание
                <textarea
                  maxLength={4000}
                  value={f.description}
                  onChange={(e) => set({ ...f, description: e.target.value })}
                />
              </label>
              <label>
                Slug · латиница a–z, цифры и одиночные дефисы
                <input
                  maxLength={80}
                  value={f.slug}
                  onChange={(e) => set({ ...f, slug: e.target.value })}
                />
              </label>
              {(brand.banner_url || f.use_banner) && (
                <label>
                  <input
                    type="checkbox"
                    checked={f.use_banner}
                    onChange={(e) => set({ ...f, use_banner: e.target.checked })}
                  />{' '}
                  Использовать баннер при отсутствии обложки
                </label>
              )}
            </section>
          )}
          {(draft || scheduled) && (
            <section className="panel">
              <h3>Релиз</h3>
              <label>
                Дата и время · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <input
                  type="datetime-local"
                  value={f.time}
                  onChange={(e) =>
                    set({
                      ...f,
                      time: e.target.value,
                      choice: e.target.value === initial.time ? initial.choice : '',
                    })
                  }
                />
              </label>
              {options.length > 1 && (
                <label>
                  Смещение UTC
                  <select value={f.choice} onChange={(e) => set({ ...f, choice: e.target.value })}>
                    <option value="">Выберите смещение</option>
                    {options.map((iso) => (
                      <option key={iso} value={iso}>
                        {utcOffset(new Date(iso))}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!release
                ? options.length > 1
                  ? 'Это время встречается дважды. Укажите смещение.'
                  : 'Укажите корректную дату и время'
                : !future
                  ? 'Для запуска нужна будущая дата'
                  : date(release) + ' · Прогноз · ' + countdown(release, now)}
              {scheduled && (
                <Button
                  disabled={!future || !dirty || !d.brand_active}
                  onClick={() => ask('reschedule')}
                >
                  Перенести релиз
                </Button>
              )}
            </section>
          )}
          <section className="panel">
            <Members
              items={f.products}
              brand={brand.id}
              check={draft || scheduled}
              change={draft ? change : undefined}
            />
            {draft && <Picker path={path} brand={brand.id} items={f.products} change={change} />}
          </section>
        </div>
        <div>
          <section className="panel drop-preview">
            <h3>{draft ? 'Предпросмотр анонса' : 'Данные дропа'}</h3>
            <Cover id={d?.cover_media_id} banner={f.use_banner ? brand.banner_url : undefined} />
            <p>{brand.name}</p>
            <h2>{f.title || 'Без названия'}</h2>
            <p>{f.description}</p>
            {(scheduled || draft) && release && (
              <strong>{'Прогноз · ' + countdown(release, now)}</strong>
            )}
            <p>{f.products.map((p) => p.name).join(' · ')}</p>
            {scheduled && (
              <p>Показаны текущие карточки. В анонсе сохранён снимок на дату публикации.</p>
            )}
            {(draft || scheduled) &&
              (d ? (
                <>
                  <label>
                    {d.cover_media_id ? 'Заменить' : 'Загрузить'} обложку
                    <input
                      disabled={dirty}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void run('upload', file);
                      }}
                    />
                  </label>
                  {d.cover_media_id && (
                    <Button variant="ghost" disabled={dirty} onClick={() => ask('cover')}>
                      Удалить обложку
                    </Button>
                  )}
                </>
              ) : (
                <p>Обложку можно добавить после сохранения.</p>
              ))}
          </section>
          <section className="panel drop-actions">
            {draft && (
              <>
                <h3>Готовность к запуску</h3>
                {checks.map(([name, ok]) => (
                  <div key={name}>
                    {ok ? '✓' : '○'} {name}
                  </div>
                ))}
                {dirty && <p>Сохраните изменения для проверки товаров и загрузки обложки.</p>}
                <Button disabled={!dirty || !valid || !release} onClick={() => run('save')}>
                  Сохранить черновик
                </Button>
                {d && (
                  <Button
                    variant="outline"
                    disabled={!checks.every(([, ok]) => ok)}
                    onClick={() => ask('schedule')}
                  >
                    Опубликовать анонс
                  </Button>
                )}
              </>
            )}
            {d && (draft || scheduled) && (
              <Button variant="ghost" disabled={dirty} onClick={() => ask('cancel')}>
                Отменить дроп
              </Button>
            )}
            {d?.status === 'released' && (
              <Button onClick={() => ask('archive')}>Архивировать</Button>
            )}
            {d && (
              <Button variant="ghost" onClick={() => (dirty ? ask('reload') : reload())}>
                Обновить данные
              </Button>
            )}
            {error && <Notice error>{error}</Notice>}
            {busy && <Loading />}
          </section>
        </div>
      </fieldset>
      {action && (
        <Confirm
          open
          title={actions[action][0] + '?'}
          confirmLabel={actions[action][0]}
          busy={busy}
          onCancel={() => ask(undefined)}
          onConfirm={() => run(action)}
        >
          {actions[action][1]}
          {(action === 'schedule' || action === 'reschedule') && release && ' ' + date(release)}
        </Confirm>
      )}
    </>
  );
}
