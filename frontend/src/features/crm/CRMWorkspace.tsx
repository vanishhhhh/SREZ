import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Confirm, Empty, LoadError, Loading, Notice, useAction } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import {
  crmAPI,
  crmDiagnostic,
  createCRMImportClient,
  type CRMConnection,
  type CRMJob,
  type CRMOptions,
  type CRMSettings,
} from './api';
import { crmDate, CRMPreview } from './CRMPreview';
import { ProductImportPanel } from './ProductImportPanel';
import './crm.css';

const connectionStates = { active: 'Активно', disabled: 'Отключено', revoked: 'Токен отозван' };
const jobStates = {
  pending: 'В очереди',
  running: 'Получаем данные',
  retrying: 'Ожидает повтора',
  succeeded: 'Завершено',
  failed: 'Ошибка',
  cancelled: 'Отменено',
};
const activeJob = (job: CRMJob) => ['pending', 'running', 'retrying'].includes(job.state);

function SettingsFields({
  value,
  options,
  onChange,
  disabled,
}: {
  value: CRMSettings;
  options: CRMOptions;
  onChange: (value: CRMSettings) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="crm-fields" disabled={disabled}>
      <legend>Данные для синхронизации</legend>
      <fieldset className="crm-store-options">
        <legend>Склады · до 20</legend>
        {options.stores.map((store, index) => {
          const checked = value.store_ids.includes(store.id);
          const inputID = id + '-warehouse-' + index;
          return (
            <div className="crm-checkbox" key={store.id}>
              <input
                id={inputID}
                type="checkbox"
                checked={checked}
                disabled={!checked && value.store_ids.length >= 20}
                onChange={() =>
                  onChange({
                    ...value,
                    store_ids: checked
                      ? value.store_ids.filter((current) => current !== store.id)
                      : [...value.store_ids, store.id],
                  })
                }
              />
              <label htmlFor={inputID}>{store.name}</label>
            </div>
          );
        })}
      </fieldset>
      <label htmlFor={id + '-price'}>
        Тип цены
        <select
          id={id + '-price'}
          required
          value={value.price_type_id}
          onChange={(event) => onChange({ ...value, price_type_id: event.target.value })}
        >
          <option value="">Выберите тип цены</option>
          {options.price_types.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      {options.rub_currency_ids.length > 1 && (
        <label htmlFor={id + '-currency'}>
          Валюта цены
          <select
            id={id + '-currency'}
            required
            value={value.currency_id}
            onChange={(event) => onChange({ ...value, currency_id: event.target.value })}
          >
            <option value="">Выберите запись RUB</option>
            {options.rub_currency_ids.map((currency) => (
              <option key={currency} value={currency}>
                RUB · {currency}
              </option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  );
}

function validSettings(value: CRMSettings, options: CRMOptions) {
  return (
    value.store_ids.length > 0 &&
    value.store_ids.every((id) => options.stores.some((store) => store.id === id)) &&
    options.price_types.some((price) => price.id === value.price_type_id) &&
    options.rub_currency_ids.includes(value.currency_id)
  );
}

function TokenField({ id, label }: { id: string; label: string }) {
  return (
    <label htmlFor={id}>
      {label}
      <input
        id={id}
        name="token"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        required
        minLength={16}
        maxLength={2048}
      />
    </label>
  );
}

function submittedToken(form: HTMLFormElement) {
  const value = new FormData(form).get('token');
  form.reset();
  return typeof value === 'string' ? value.trim() : '';
}

function ConnectWizard({
  brand,
  onCancel,
  onSave,
}: {
  brand: number;
  onCancel: () => void;
  onSave: (id: number) => void;
}) {
  const id = useId();
  const action = useAction();
  const secret = useRef('');
  const [discovery, setDiscovery] = useState<{ options: CRMOptions; settings: CRMSettings } | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  useEffect(
    () => () => {
      secret.current = '';
    },
    [],
  );

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = submittedToken(event.currentTarget);
    void action.run(async () => {
      secret.current = token;
      try {
        const options = await crmAPI.discover(brand, token);
        setDiscovery({
          options,
          settings: {
            store_ids: [],
            price_type_id: '',
            currency_id: options.rub_currency_ids.length === 1 ? options.rub_currency_ids[0] : '',
            currency: 'RUB',
          },
        });
      } catch (error) {
        secret.current = '';
        throw error;
      }
    });
  }

  return (
    <section className="panel crm-panel" aria-labelledby={id}>
      <h3 id={id}>Подключение МойСклад</h3>
      {!discovery ? (
        <form className="form-stack" onSubmit={verify}>
          <p>
            Откройте настройки МойСклад, перейдите в раздел «Токены» и создайте API-токен с правами
            чтения товаров, складов, остатков и справочников цен.
          </p>
          <a
            className="text-link"
            href="https://dev.moysklad.ru/doc/api/remap/1.2/#obschie-swedeniq-autentifikaciq"
            target="_blank"
            rel="noreferrer"
          >
            Инструкция МойСклад
          </a>
          <TokenField id={id + '-token'} label="API-токен" />
          <div className="button-row">
            <Button type="submit" loading={action.busy}>
              Проверить подключение
            </Button>
            <Button variant="outline" disabled={action.busy} onClick={onCancel}>
              Отмена
            </Button>
          </div>
        </form>
      ) : confirming ? (
        <div className="form-stack">
          <p>МойСклад ответил на проверку. Подтвердите выбранные настройки.</p>
          <dl className="crm-facts">
            <div>
              <dt>Склады</dt>
              <dd>
                {discovery.options.stores
                  .filter((store) => discovery.settings.store_ids.includes(store.id))
                  .map((store) => store.name)
                  .join(', ')}
              </dd>
            </div>
            <div>
              <dt>Тип цены</dt>
              <dd>
                {
                  discovery.options.price_types.find(
                    (price) => price.id === discovery.settings.price_type_id,
                  )?.name
                }
              </dd>
            </div>
            <div>
              <dt>Валюта</dt>
              <dd>RUB</dd>
            </div>
          </dl>
          <div className="button-row">
            <Button
              loading={action.busy}
              onClick={() =>
                void action.run(async () => {
                  const connection = await crmAPI.create(brand, secret.current, discovery.settings);
                  secret.current = '';
                  onSave(connection.id);
                }, 'МойСклад подключён')
              }
            >
              Сохранить подключение
            </Button>
            <Button variant="outline" disabled={action.busy} onClick={() => setConfirming(false)}>
              Назад
            </Button>
            <Button variant="outline" disabled={action.busy} onClick={onCancel}>
              Отмена
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            setConfirming(true);
          }}
        >
          <p role="status">Токен проверен. Выберите склады и тип цены.</p>
          <SettingsFields
            value={discovery.settings}
            options={discovery.options}
            disabled={false}
            onChange={(settings) => setDiscovery({ ...discovery, settings })}
          />
          <div className="button-row">
            <Button type="submit" disabled={!validSettings(discovery.settings, discovery.options)}>
              Проверить настройки
            </Button>
            <Button variant="outline" onClick={onCancel}>
              Отмена
            </Button>
          </div>
        </form>
      )}
      <Notice error>{action.error}</Notice>
    </section>
  );
}

function Connections({ connections }: { connections: CRMConnection[] }) {
  return (
    <section aria-label="Подключения CRM" className="crm-connections">
      {!connections.length && (
        <Empty title="CRM пока не подключена">
          Подключите МойСклад, чтобы посмотреть ассортимент в студии.
        </Empty>
      )}
      {connections.map((connection) => (
        <section className="panel crm-panel" key={connection.id}>
          <div className="panel-heading">
            <h3>МойСклад</h3>
            <span>{connectionStates[connection.state]}</span>
          </div>
          <dl className="crm-facts">
            <div>
              <dt>Последняя синхронизация</dt>
              <dd>{connection.last_synced_at ? crmDate(connection.last_synced_at) : '—'}</dd>
            </div>
            <div>
              <dt>Товаров получено</dt>
              <dd>{connection.last_product_count ?? '—'}</dd>
            </div>
          </dl>
          <Notice error>{crmDiagnostic(connection.diagnostic)}</Notice>
          <Link className="text-link" to={`?tab=integrations&connection=${connection.id}`}>
            Управлять подключением
          </Link>
        </section>
      ))}
    </section>
  );
}

function JobsSection({
  jobs,
  busy,
  onCancel,
  onOlder,
  onLatest,
  older,
}: {
  jobs: CRMJob[];
  busy: boolean;
  onCancel: (job: number) => void;
  onOlder: () => void;
  onLatest: () => void;
  older: boolean;
}) {
  return (
    <section className="panel crm-panel">
      <h3>История заданий</h3>
      {jobs.length === 0 && <p className="muted">Заданий пока нет.</p>}
      <ol className="crm-list">
        {jobs.map((job) => (
          <li key={job.id}>
            <div>
              <strong>{jobStates[job.state]}</strong>
              <p className="muted">
                Задание №{job.id} · <time dateTime={job.created_at}>{crmDate(job.created_at)}</time>
                {job.attempts > 0 && ` · Попытка ${job.attempts} из ${job.max_attempts}`}
              </p>
              {job.state === 'retrying' && <p>Следующая попытка {crmDate(job.available_at)}</p>}
              {crmDiagnostic(job.diagnostic) && <p>{crmDiagnostic(job.diagnostic)}</p>}
            </div>
            {activeJob(job) && (
              <Button variant="outline" disabled={busy} onClick={() => onCancel(job.id)}>
                Отменить задание
              </Button>
            )}
          </li>
        ))}
      </ol>
      <div className="button-row">
        {older && (
          <Button variant="outline" onClick={onLatest}>
            К последним заданиям
          </Button>
        )}
        {jobs.length === 30 && (
          <Button variant="outline" onClick={onOlder}>
            Более ранние
          </Button>
        )}
      </div>
    </section>
  );
}

function CRMProductImport({
  brand,
  connection,
  snapshot,
  worker,
}: {
  brand: number;
  connection: number;
  snapshot: number;
  worker: boolean;
}) {
  const client = useMemo(
    () => createCRMImportClient(brand, connection, snapshot),
    [brand, connection, snapshot],
  );
  return <ProductImportPanel brand={brand} client={client} worker={worker} />;
}

function ManageConnection({ brand, id, worker }: { brand: number; id: number; worker: boolean }) {
  const action = useAction();
  const fieldID = useId();
  const startKey = useRef('');
  const [replace, setReplace] = useState(false);
  const [pending, setPending] = useState<'disable' | 'revoke' | null>(null);
  const [edit, setEdit] = useState<{ options: CRMOptions; settings: CRMSettings } | null>(null);
  const [snapshotID, setSnapshotID] = useState<number | null>(null);
  const [jobsBefore, setJobsBefore] = useState(0);
  const [snapshotsBefore, setSnapshotsBefore] = useState(0);
  const detail = useLoad((signal) => crmAPI.connection(brand, id, signal), [brand, id]);
  const jobs = useLoad(
    (signal) => crmAPI.jobs(brand, id, jobsBefore, signal),
    [brand, id, jobsBefore],
  );
  const snapshots = useLoad(
    (signal) => crmAPI.snapshots(brand, id, snapshotsBefore, signal),
    [brand, id, snapshotsBefore],
  );
  const reloadJobs = jobs.reload;
  const reloadSnapshots = snapshots.reload;
  const running = Boolean(jobs.data?.jobs.some(activeJob));
  const recentStatus = jobs.data?.jobs[0]?.state;
  useEffect(() => {
    if (!running || action.busy) return;
    const timer = window.setTimeout(() => void reloadJobs(), 2000);
    return () => window.clearTimeout(timer);
  }, [running, jobs.data, reloadJobs, action.busy]);
  useEffect(() => {
    if (recentStatus === 'succeeded') void reloadSnapshots();
  }, [recentStatus, reloadSnapshots]);

  if (detail.loading && !detail.data) return <Loading />;
  if (detail.error || !detail.data)
    return <LoadError message={detail.error || 'Подключение недоступно.'} retry={detail.reload} />;
  const connection = detail.data;
  const enabled = connection.state === 'active';
  const recent = snapshots.data?.snapshots[0];
  const selected = snapshots.data?.snapshots.find(({ id }) => id === snapshotID) ?? recent;
  async function refresh() {
    await Promise.all([detail.reload(), jobs.reload(), snapshots.reload()]);
  }

  return (
    <div className="crm-stack">
      <Link to="?tab=integrations" className="text-link">
        К списку интеграций
      </Link>
      <section className="panel crm-panel">
        <div className="panel-heading">
          <h3>Управление МойСклад</h3>
          <span role="status">{connectionStates[connection.state]}</span>
        </div>
        <dl className="crm-facts">
          <div>
            <dt>Проверено</dt>
            <dd>{crmDate(connection.last_checked_at)}</dd>
          </div>
          <div>
            <dt>Складов выбрано</dt>
            <dd>{connection.settings.store_ids.length}</dd>
          </div>
          <div>
            <dt>Валюта</dt>
            <dd>{connection.settings.currency}</dd>
          </div>
        </dl>
        <Notice error>{crmDiagnostic(connection.diagnostic)}</Notice>
        <Notice error>{action.error}</Notice>
        <div className="button-row">
          {enabled && (
            <>
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const checked = await crmAPI.check(brand, id);
                    detail.setData(checked);
                  })
                }
              >
                Проверить доступность
              </Button>
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const options = await crmAPI.options(brand, id);
                    setEdit({
                      options,
                      settings: {
                        ...connection.settings,
                        store_ids: connection.settings.store_ids.filter((storeID) =>
                          options.stores.some((store) => store.id === storeID),
                        ),
                      },
                    });
                    setReplace(false);
                  })
                }
              >
                Изменить настройки
              </Button>
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() => {
                  setReplace(!replace);
                  setEdit(null);
                }}
              >
                Заменить токен
              </Button>
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() => setPending('disable')}
              >
                Отключить CRM
              </Button>
            </>
          )}
          {connection.state !== 'revoked' && (
            <Button variant="outline" disabled={action.busy} onClick={() => setPending('revoke')}>
              Отозвать токен
            </Button>
          )}
        </div>
        {enabled && edit && (
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void action.run(async () => {
                await crmAPI.settings(brand, id, edit.settings);
                setEdit(null);
                setSnapshotID(null);
                await refresh();
              }, 'Настройки сохранены');
            }}
          >
            <SettingsFields
              options={edit.options}
              value={edit.settings}
              disabled={action.busy}
              onChange={(settings) => setEdit({ ...edit, settings })}
            />
            <div className="button-row">
              <Button
                type="submit"
                loading={action.busy}
                disabled={!validSettings(edit.settings, edit.options)}
              >
                Сохранить настройки
              </Button>
              <Button variant="outline" disabled={action.busy} onClick={() => setEdit(null)}>
                Отмена
              </Button>
            </div>
          </form>
        )}
        {enabled && replace && (
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              const token = submittedToken(event.currentTarget);
              void action.run(async () => {
                await crmAPI.replace(brand, id, token);
                setReplace(false);
                setSnapshotID(null);
                await refresh();
              }, 'Токен заменён');
            }}
          >
            <TokenField id={fieldID} label="Новый API-токен" />
            <Button type="submit" loading={action.busy}>
              Сохранить токен
            </Button>
          </form>
        )}
      </section>
      <Confirm
        open={pending !== null}
        title={pending === 'revoke' ? 'Отозвать токен?' : 'Отключить CRM?'}
        confirmLabel={pending === 'revoke' ? 'Отозвать токен' : 'Отключить CRM'}
        busy={action.busy}
        onCancel={() => setPending(null)}
        onConfirm={() =>
          void action.run(async () => {
            await crmAPI.disconnect(brand, id, pending === 'revoke');
            setPending(null);
            setReplace(false);
            setEdit(null);
            setSnapshotID(null);
            await refresh();
          })
        }
      >
        {pending === 'revoke'
          ? 'SREZ удалит сохранённый токен. Для прекращения действия токена отзовите его и в МойСклад.'
          : 'SREZ остановит задания и закроет доступ к сохранённым снимкам.'}
      </Confirm>
      <section className="panel crm-panel">
        <div className="panel-heading">
          <h3>Синхронизация</h3>
          {enabled && (
            <Button
              loading={action.busy}
              disabled={!worker || running}
              onClick={() =>
                void action.run(async () => {
                  if (!startKey.current) startKey.current = crypto.randomUUID();
                  await crmAPI.start(brand, id, startKey.current);
                  startKey.current = '';
                  setJobsBefore(0);
                  await reloadJobs();
                }, 'Задание добавлено в очередь')
              }
            >
              Запустить синхронизацию
            </Button>
          )}
        </div>
        {enabled && !worker && <Notice>Синхронизация отключена для этого окружения.</Notice>}
        {jobsBefore === 0 && recentStatus && (
          <p role="status">Последнее задание · {jobStates[recentStatus]}</p>
        )}
      </section>
      {jobs.error ? (
        <LoadError message={jobs.error} retry={reloadJobs} />
      ) : jobs.data ? (
        <JobsSection
          jobs={jobs.data.jobs}
          busy={action.busy}
          older={jobsBefore !== 0}
          onLatest={() => setJobsBefore(0)}
          onOlder={() => setJobsBefore(jobs.data?.jobs.at(-1)?.id ?? 0)}
          onCancel={(job) =>
            void action.run(async () => {
              await crmAPI.cancel(brand, id, job);
              await reloadJobs();
            }, 'Задание отменено')
          }
        />
      ) : (
        <Loading />
      )}
      {enabled && !action.busy && (
        <>
          <section className="panel crm-panel">
            <h3>Снимки ассортимента</h3>
            {snapshots.error ? (
              <LoadError message={snapshots.error} retry={reloadSnapshots} />
            ) : snapshots.loading && !snapshots.data ? (
              <Loading />
            ) : !recent ? (
              <p className="muted">Снимков пока нет. Они появятся после успешной синхронизации.</p>
            ) : (
              <label htmlFor={fieldID + '-snapshot'}>
                Снимок для просмотра
                <select
                  id={fieldID + '-snapshot'}
                  value={selected?.id ?? recent.id}
                  onChange={(event) => setSnapshotID(Number(event.target.value))}
                >
                  {snapshots.data?.snapshots.map((snapshot) => (
                    <option key={snapshot.id} value={snapshot.id}>
                      {crmDate(snapshot.finished_at)} · товаров: {snapshot.product_count}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="button-row">
              {snapshotsBefore !== 0 && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSnapshotsBefore(0);
                    setSnapshotID(null);
                  }}
                >
                  К последним снимкам
                </Button>
              )}
              {snapshots.data?.snapshots.length === 30 && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSnapshotsBefore(snapshots.data?.snapshots.at(-1)?.id ?? 0);
                    setSnapshotID(null);
                  }}
                >
                  Более ранние
                </Button>
              )}
            </div>
          </section>
          {selected && (
            <CRMPreview
              key={selected.id}
              brand={brand}
              connection={id}
              snapshot={selected}
              storeIDs={connection.settings.store_ids}
            />
          )}
          {selected && (
            <CRMProductImport
              key={`product-import-${selected.id}`}
              brand={brand}
              connection={id}
              snapshot={selected.id}
              worker={worker}
            />
          )}
        </>
      )}
    </div>
  );
}

export function CRMWorkspace({ brand }: { brand: number }) {
  const [params, setParams] = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const id = Number(params.get('connection'));
  const feed = useLoad((signal) => crmAPI.connections(brand, signal), [brand, id]);
  function open(id: number) {
    setConnecting(false);
    setParams({ tab: 'integrations', connection: String(id) });
  }
  if (feed.errorStatus === 404)
    return <Empty title="Интеграции недоступны">CRM пока не включена для этого бренда.</Empty>;
  if (feed.error) return <LoadError message={feed.error} retry={feed.reload} />;
  if (!feed.data) return <Loading />;
  return (
    <section className="crm-stack" aria-labelledby="crm-workspace-title">
      <div className="panel-heading">
        <h2 id="crm-workspace-title">Интеграции</h2>
      </div>
      {Number.isSafeInteger(id) && id > 0 ? (
        <ManageConnection key={id} brand={brand} id={id} worker={feed.data.worker_enabled} />
      ) : connecting ? (
        <ConnectWizard brand={brand} onCancel={() => setConnecting(false)} onSave={open} />
      ) : (
        <>
          <section className="panel crm-panel">
            <div className="panel-heading">
              <h3>Доступные CRM</h3>
            </div>
            <p>МойСклад</p>
            <Button onClick={() => setConnecting(true)}>Подключить МойСклад</Button>
          </section>
          <Connections connections={feed.data.connections} />
        </>
      )}
    </section>
  );
}
