import { apiPeriod, inclusiveEnd } from '../dashboard/dates';
import { promoOperation } from '../../lib/promo-operation';
import { useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Empty, Loading, LoadError, Notice } from '../../components/ui';
import { session } from '../../lib/client';
import { ApiError } from '../../lib/http';
import { useLoad } from '../../lib/hooks';
import { rub } from '../../lib/pricing';
import './promocodes.css';

type Terms = {
  kind: string;
  basis_points?: number;
  fixed_kopecks?: string;
  scope: string;
  product_ids: number[];
  starts_at: string;
  ends_at: string;
  total_limit: number | null;
  buyer_limit: number | null;
  min_eligible_kopecks: string;
  first_purchase_only: boolean;
};
type Campaign = {
  id: number;
  name: string;
  code: string;
  terms: Terms;
  enabled: boolean;
  status: string;
  terms_locked_at: string | null;
  brand_status: string;
};
type Props = {
  brand: number;
  status: string;
  products: { id: number; name: string }[];
  catalogError?: string | null;
  stats: boolean;
};
const states: Record<string, string> = {
  active: 'Действует',
  disabled: 'Выключен',
  expired: 'Завершён',
  scheduled: 'Запланирован',
};
const units = (value: string | number = '0') =>
  String(value).padStart(3, '0').replace(/(..)$/, '.$1').replace(/\.00$/, '');
const rate = (t: Terms) =>
  t.kind === 'fixed' ? rub(t.fixed_kopecks!) : units(t.basis_points) + ' %';
const date = (v: string) => new Date(v).toLocaleDateString('ru-RU');
function message(e: unknown) {
  if (e instanceof ApiError) {
    if (e.status === 412) return 'Кампания изменилась. Откройте её заново перед сохранением.';
    if (e.status === 429) return 'Слишком много запросов. Повторите позже.';
    if (e.status === 409)
      return e.code === 'code unavailable'
        ? 'Код недоступен. Выберите другой.'
        : 'Конфликт условий или лимита кампаний. Обновите список.';
    if (e.status === 403 || e.status === 404) return 'Доступ изменился. Обновите кабинет.';
    if (!e.status || e.status >= 500)
      return 'Ответ не получен. Повторите запрос без изменения полей.';
  }
  return 'Проверьте код, сумму, даты и ограничения кампании.';
}
export function Promocodes(props: Props) {
  const account = useSyncExternalStore(session.subscribe, session.snapshot).user?.id;
  return account ? <CampaignWorkspace key={account + ':' + props.brand} {...props} /> : null;
}

function CampaignWorkspace(props: Props) {
  const path = '/workspace/brands/' + props.brand + '/promocodes';
  const [id, open] = useState<number | null>(null),
    [filter, setFilter] = useState(''),
    [pages, setPages] = useState(['']),
    [note, notify] = useState('');
  const cursor = pages[pages.length - 1];
  const list = useLoad(
    (signal) =>
      session.request<{ items: Campaign[]; next_cursor: string }>(
        path + '?limit=20&' + filter + (cursor ? '&cursor=' + cursor : ''),
        { auth: true, signal },
      ),
    [path, filter, cursor],
  );
  const operationPath = path + '/creation-operation';
  const operation = useLoad(() => promoOperation(operationPath), [operationPath, id]);
  const [params, setParams] = useSearchParams();
  const canCreate = id === null && !operation.data?.key && props.status !== 'suspended';
  useEffect(() => {
    if (params.get('create') !== '1' || operation.loading || !operation.data) return;
    const next = new URLSearchParams(params);
    next.delete('create');
    setParams(next, { replace: true });
    if (canCreate) open(0);
  }, [params, setParams, operation.loading, operation.data, canCreate]);
  const [recovering, setRecovering] = useState(false);
  async function resolveCreation(key: string) {
    setRecovering(true);
    try {
      const knownID = operation.data?.result_id;
      if (knownID) open(knownID);
      const result = await promoOperation(operationPath, 'DELETE', key, knownID);
      open(result.result_id ?? null);
      await operation.reload();
      await list.reload();
    } catch (e) {
      notify(message(e));
      await operation.reload();
    } finally {
      setRecovering(false);
    }
  }
  return (
    <section className="promos">
      <header>
        <h2>Промокоды</h2>
        {canCreate && <Button onClick={() => open(0)}>Создать промокод</Button>}
      </header>
      {id === null && operation.error && (
        <LoadError message={operation.error} retry={operation.reload} />
      )}
      {id === null && operation.data?.key && (
        <Notice>
          {operation.data.result_id ? 'Кампания создана.' : 'Есть незавершённая попытка создания.'}
          <Button
            loading={recovering}
            onClick={() => {
              if (
                operation.data?.result_id ||
                window.confirm(
                  'Проверить и закрыть попытку создания? Если кампания уже создана, она откроется.',
                )
              ) {
                void resolveCreation(operation.data!.key);
              }
            }}
          >
            {operation.data.result_id ? 'Открыть кампанию' : 'Проверить и закрыть попытку'}
          </Button>
        </Notice>
      )}
      {id !== null ? (
        <Editor
          {...props}
          key={id}
          path={path}
          id={id}
          close={() => {
            open(null);
            void list.reload();
          }}
        />
      ) : (
        <>
          <form
            className="promo-tools"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const params = new URLSearchParams();
              data.forEach((v, k) => {
                if (v) params.set(k, String(v));
              });
              setFilter(params.toString());
              setPages(['']);
            }}
          >
            <input
              defaultValue={new URLSearchParams(filter).get('q') ?? ''}
              name="q"
              aria-label="Поиск промокодов"
              placeholder="Название или код"
            />
            <select
              defaultValue={new URLSearchParams(filter).get('status') ?? ''}
              name="status"
              aria-label="Статус"
            >
              <option value="">Все статусы</option>
              {Object.entries(states).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
            <select
              defaultValue={new URLSearchParams(filter).get('scope') ?? ''}
              name="scope"
              aria-label="Область действия"
            >
              <option value="">Любые товары</option>
              <option value="all_products">Весь каталог</option>
              <option value="selected_products">Выбранные товары</option>
            </select>
            <Button variant="outline" type="submit">
              Найти
            </Button>
          </form>
          <span role="status">{note}</span>
          {list.error ? (
            <LoadError message={list.error} retry={list.reload} />
          ) : list.loading || !list.data ? (
            <Loading />
          ) : !list.data.items.length ? (
            <Empty title={filter || cursor ? 'Промокоды не найдены' : 'Промокодов пока нет'}>
              {filter || cursor
                ? 'Измените запрос или фильтры либо вернитесь к началу списка.'
                : 'Новые промокоды этого бренда появятся здесь.'}
            </Empty>
          ) : (
            list.data.items.map((c) => (
              <article key={c.id}>
                <div>
                  <button className="text-link" onClick={() => open(c.id)}>
                    {c.name}
                  </button>
                  <br />
                  <button
                    onClick={() =>
                      void navigator.clipboard.writeText(c.code).then(
                        () => notify('Код скопирован'),
                        () => notify('Скопируйте код вручную'),
                      )
                    }
                    aria-label={'Скопировать ' + c.code}
                  >
                    {c.code} ⧉
                  </button>
                </div>
                <strong>{rate(c.terms)}</strong>
                <span data-state={c.status}>{states[c.status]}</span>
                <span>
                  {date(c.terms.starts_at)} — {date(c.terms.ends_at)}
                </span>
                <span>
                  Лимит {c.terms.total_limit ?? '∞'} · на человека {c.terms.buyer_limit ?? '∞'}
                </span>
              </article>
            ))
          )}
          <footer>
            {pages.length > 1 && (
              <Button variant="outline" onClick={() => setPages(pages.slice(0, -1))}>
                Назад
              </Button>
            )}
            {list.data?.next_cursor && (
              <Button
                disabled={list.loading}
                onClick={() => setPages([...pages, list.data!.next_cursor])}
              >
                Далее
              </Button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}

type EditorProps = Props & { path: string; id: number; close: () => void };
function Editor(props: EditorProps) {
  const { path, id } = props;
  const item = useLoad(
    (signal) =>
      id
        ? session.requestWithHeaders<Campaign>(path + '/' + id, { auth: true, signal })
        : Promise.resolve(null),
    [path, id],
  );
  return (
    <>
      <button className="text-link" onClick={props.close}>
        ← Все кампании
      </button>
      {item.error ? (
        <LoadError message={item.error} retry={item.reload} />
      ) : id && !item.data ? (
        <Loading />
      ) : (
        <CampaignForm {...props} campaign={item.data?.data} tag={item.data?.headers.get('ETag')} />
      )}
      {id > 0 && item.data && props.stats && <Stats path={path + '/' + id + '/stats'} />}
    </>
  );
}
function CampaignForm({
  campaign: c,
  tag,
  path,
  close,
  products,
  status,
  catalogError,
}: EditorProps & { campaign?: Campaign; tag?: string | null }) {
  const t = c?.terms;
  const [kind, choose] = useState(t?.kind ?? 'percent'),
    [scope, select] = useState(t?.scope ?? 'all_products');
  const [error, show] = useState(''),
    [busy, wait] = useState(false);
  const attempt = useRef<{ key: string; fingerprint: string } | null>(null);
  const suspended = (c?.brand_status ?? status) === 'suspended';
  const locked = suspended || !!c?.terms_locked_at;
  async function save(form: HTMLFormElement, activate = false) {
    if (busy) return;
    wait(true);
    show('');
    try {
      const data = new FormData(form);
      const field = (k: string) => String(data.get(k) ?? '').trim();
      const amount = (k: string) => {
        const a = field(k).replace(',', '.').split('.');
        return BigInt(a[0] + (a[1] ?? '').padEnd(2, '0')).toString();
      };
      const limit = (k: string) => {
        if (!field(k)) return null;
        const n = Number(field(k));
        if (!Number.isSafeInteger(n)) throw Error();
        return n;
      };
      if (!locked && !activate && kind === 'percent' && BigInt(amount('amount')) > 10000n) {
        show('Скидка не может превышать 100 %');
        return;
      }
      if (
        !locked &&
        !activate &&
        scope === 'selected_products' &&
        t?.product_ids?.some((id) => !products.some((p) => p.id === id))
      ) {
        show('Обновите каталог перед изменением товаров.');
        return;
      }
      const terms =
        locked || activate
          ? undefined
          : {
              kind,
              scope,
              product_ids: scope === 'all_products' ? [] : data.getAll('products').map(Number),
              starts_at: new Date(field('starts') + 'Z').toISOString(),
              ends_at: new Date(field('ends') + 'Z').toISOString(),
              total_limit: limit('total'),
              buyer_limit: limit('buyer'),
              min_eligible_kopecks: amount('minimum'),
              first_purchase_only: data.has('first'),
              ...(kind === 'fixed'
                ? { fixed_kopecks: amount('amount') }
                : { basis_points: Number(amount('amount')) }),
            };
      if (terms?.scope === 'selected_products' && !terms.product_ids.length) {
        show('Выберите товары');
        return;
      }
      const body = activate
        ? { enabled: !c?.enabled }
        : { name: field('name'), code: c ? undefined : field('code'), terms };
      const fingerprint = JSON.stringify(body);
      if (!c) {
        if (attempt.current && attempt.current.fingerprint !== fingerprint) {
          show('Вернитесь к списку и закройте предыдущую попытку перед изменением данных.');
          return;
        }
        if (!attempt.current) {
          const owner = session.snapshot().user?.id;
          const operation = await promoOperation(path + '/creation-operation', 'POST');
          if (owner !== session.snapshot().user?.id) return;
          attempt.current = { key: operation.key, fingerprint };
        }
      }
      if (c && !tag) throw Error();
      const saved = await session.request<Campaign>(
        path + (c ? '/' + c.id : '') + (activate ? '/activation' : ''),
        {
          auth: true,
          method: activate ? 'PUT' : c ? 'PATCH' : 'POST',
          headers: c ? { 'If-Match': tag! } : { 'Idempotency-Key': attempt.current!.key },
          body,
        },
      );
      if (!c && attempt.current) {
        try {
          await promoOperation(
            path + '/creation-operation',
            'DELETE',
            attempt.current.key,
            saved.id,
          );
        } catch {
          // The list can recover the committed campaign if acknowledgement failed.
        }
      }
      close();
    } catch (e) {
      show(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <form
      className="promo-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <p>{c ? states[c.status] : 'Новый промокод будет выключен. Включите его после проверки.'}</p>
      <fieldset disabled={busy || suspended}>
        <label>
          Название
          <input name="name" required defaultValue={c?.name} />
        </label>
        <label>
          Код
          <input
            name="code"
            required
            readOnly={!!c}
            defaultValue={c?.code}
            pattern="[a-zA-Z0-9](?:[a-zA-Z0-9]|-){3,31}"
          />
        </label>
      </fieldset>
      {c?.terms_locked_at && (
        <Notice>
          После первого резерва условия зафиксированы. Можно изменить название или выключить
          кампанию.
        </Notice>
      )}
      <fieldset disabled={locked || busy}>
        <label>
          Тип скидки
          <select value={kind} onChange={(e) => choose(e.target.value)}>
            <option value="percent">Процент</option>
            <option value="fixed">Фиксированная</option>
          </select>
        </label>
        <label>
          Скидка {kind === 'percent' ? '%' : '₽'}
          <input
            key={kind}
            name="amount"
            required
            inputMode="decimal"
            pattern="[0-9]+([.,][0-9]{1,2})?"
            defaultValue={t && kind === t.kind ? units(t.basis_points ?? t.fixed_kopecks) : ''}
          />
        </label>
        <label>
          Начало (UTC)
          <input
            name="starts"
            type="datetime-local"
            step="any"
            required
            defaultValue={t?.starts_at.slice(0, 19)}
          />
        </label>
        <label>
          Окончание (UTC)
          <input
            name="ends"
            type="datetime-local"
            step="any"
            required
            defaultValue={t?.ends_at.slice(0, 19)}
          />
        </label>
        <label>
          Общий лимит
          <input
            type="number"
            min="1"
            name="total"
            placeholder="Без ограничений"
            defaultValue={t?.total_limit ?? ''}
          />
        </label>
        <label>
          На покупателя
          <input
            type="number"
            min="1"
            name="buyer"
            placeholder="Без ограничений"
            defaultValue={t?.buyer_limit ?? ''}
          />
        </label>
        <label>
          Минимум по подходящим товарам, ₽
          <input
            name="minimum"
            required
            inputMode="decimal"
            pattern="[0-9]+([.,][0-9]{1,2})?"
            defaultValue={units(t?.min_eligible_kopecks)}
          />
        </label>
        <label>
          Товары
          <select value={scope} onChange={(e) => select(e.target.value)}>
            <option value="all_products">Весь каталог</option>
            <option value="selected_products">Выбранные товары</option>
          </select>
        </label>
        <label>
          <input type="checkbox" name="first" defaultChecked={t?.first_purchase_only} /> Только
          первая покупка
        </label>
        {scope === 'selected_products' && (
          <div className="promo-products">
            {catalogError || (!products.length && 'Нет доступных товаров')}
            {products.map((p) => (
              <label key={p.id}>
                <input
                  type="checkbox"
                  name="products"
                  value={p.id}
                  defaultChecked={t?.product_ids?.includes(p.id)}
                />{' '}
                {p.name}
              </label>
            ))}
            {t?.product_ids
              ?.filter((id) => !products.some((p) => p.id === id))
              .map((id) => (
                <span key={id}>Товар №{id}</span>
              ))}
          </div>
        )}
      </fieldset>
      <div role="alert">{error}</div>
      <footer>
        {!suspended && (
          <Button loading={busy} type="submit">
            {c ? 'Сохранить' : 'Создать'}
          </Button>
        )}
        {c && (c.enabled || c.brand_status === 'active') && (
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={(e) => void save(e.currentTarget.form!, true)}
          >
            {c.enabled ? 'Выключить' : 'Включить'}
          </Button>
        )}
      </footer>
    </form>
  );
}

function Stats({ path }: { path: string }) {
  const [range, filter] = useState('');
  const result = useLoad(
    (signal) =>
      session.request<{
        demo: {
          confirmed: number;
          buyers: number;
          discount_kopecks: string;
          held: number;
          remaining: number | null;
        };
        from: string;
        until: string;
      }>(path + '?' + range, { signal, auth: true }),
    [path, range],
  );
  const v = result.data?.demo;
  return (
    <section>
      <h3>Использование · тестовые данные</h3>
      <p>Коммерческие данные недоступны. Период до 90 дней.</p>
      <form
        className="promo-tools"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          filter(
            new URLSearchParams(apiPeriod(String(f.get('from')), String(f.get('end')))).toString(),
          );
        }}
      >
        <label>
          Начало периода
          <input
            type="date"
            name="from"
            required
            defaultValue={result.data?.from.slice(0, 10)}
            key={result.data?.from}
          />
        </label>
        <label>
          Конец периода
          <input
            type="date"
            name="end"
            required
            defaultValue={inclusiveEnd(result.data?.until.slice(0, 10) ?? '')}
            key={'end' + result.data?.until}
          />
        </label>
        <Button type="submit" variant="outline">
          Применить
        </Button>
      </form>
      {result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : result.loading || !v ? (
        <Loading />
      ) : (
        <dl>
          {[
            ['Подтверждено', v.confirmed],
            ['Покупатели', v.buyers],
            ['Выдано скидок', rub(v.discount_kopecks)],
            ['В резерве сейчас', v.held],
            ['Осталось сейчас', v.remaining ?? 'Без лимита'],
          ].map(([label, n]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{n}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
