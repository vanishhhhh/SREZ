import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Field, Loading, LoadError, Notice } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { ApiError } from '../../lib/http';

const actions: Record<string, string> = {
  approve: 'Подтвердить готовность к сборке',
  pick: 'Начать сборку',
  pack: 'Подтвердить упаковку',
  handover: 'Подтвердить передачу перевозчику',
  deliver: 'Подтвердить доставку',
  report_exception: 'Зафиксировать проблему доставки',
  receive_return: 'Подтвердить получение полного возврата',
  cancel: 'Подтвердить отмену исполнения',
  shipment_metadata: 'Данные отгрузки обновлены',
  verified_handover: 'Подтверждена историческая передача',
  verified_other_resolution: 'Историческое обязательство разрешено',
};
const states: Record<string, string> = {
  awaiting: 'Ожидает готовности к сборке',
  ready: 'Готов к сборке',
  picking: 'На сборке',
  ready_for_shipment: 'Упакован',
  handed_over: 'Передан перевозчику',
  delivered: 'Доставлен',
  exception: 'Проблема доставки',
  cancelled: 'Исполнение отменено',
};
const carriers: Record<string, string> = {
  postal: 'Почта',
  courier: 'Курьерская служба',
  pickup: 'Самовывоз',
  other: 'Другой перевозчик',
};
type View = {
  state: string;
  version: number;
  returned: boolean;
  can_set_shipment: boolean;
  can_access_recipient: boolean;
  can_resolve_legacy: boolean;
  shipment: { carrier: string; tracking: string; version: number } | null;
  actions: string[];
  events: { action: string; state: string; provenance: string; created_at: string }[];
};
type Recipient = {
  name: string;
  phone: string;
  postal_code: string;
  region: string;
  city: string;
  street: string;
  house: string;
  building: string;
  structure: string;
  apartment: string;
};
type Command = {
  started: number;
  key: string;
  route: string;
  method: 'PUT' | 'POST';
  body: Record<string, unknown>;
};

export function OrderFulfillment({ brand, order }: { brand: number; order: string }) {
  const account = useSyncExternalStore(session.subscribe, session.snapshot).user?.id;
  return account ? (
    <Fulfillment
      account={account}
      key={account + ':' + brand + ':' + order}
      path={`/workspace/brands/${brand}/orders/${encodeURIComponent(order)}`}
    />
  ) : null;
}

function readPending(key: string): Command | null {
  try {
    const raw = sessionStorage.getItem(key);
    const command: Command | null = raw ? JSON.parse(raw) : null;
    if (!command || !/^[-0-9a-f]{36}$/.test(command.key) || !command.body) return null;
    if (command.route === '/shipment' && command.method === 'PUT') return command;
    if (
      command.method === 'POST' &&
      ['/fulfillment/transitions', '/fulfillment/legacy-resolution'].includes(command.route)
    )
      return command;
    return null;
  } catch {
    return null;
  }
}

function Fulfillment({ path, account }: { path: string; account: number }) {
  const storageKey = 'srez-fulfillment-pending:' + account + ':' + path;
  const feed = useLoad(
    (signal) => session.request<View>(path + '/fulfillment', { auth: true, signal }),
    [path],
  );
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Command | null>(() => readPending(storageKey));
  const [grant, setGrant] = useState<{ version: number; until: number } | null>(null);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const active = useRef<AbortController | null>(null);
  const visibilityGeneration = useRef(0);
  const view = feed.loading || feed.error ? null : feed.data;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const changed = () => {
      if (document.hidden) {
        visibilityGeneration.current++;
        setGrant(null);
        setRecipient(null);
      }
    };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  useEffect(() => {
    if (!grant) return;
    if (!view?.can_access_recipient || grant.version !== view.version) {
      setGrant(null);
      setRecipient(null);
      return;
    }
    const controller = new AbortController();
    const clear = () => {
      controller.abort();
      setGrant(null);
      setRecipient(null);
    };
    let checking = false;
    const requestVisibility = visibilityGeneration.current;
    const recheck = async () => {
      if (Date.now() >= grant.until || document.hidden) {
        clear();
        return;
      }
      if (checking) return;
      checking = true;
      try {
        const data = await session.request<Recipient>(path + '/recipient', {
          auth: true,
          signal: controller.signal,
        });
        if (!controller.signal.aborted && requestVisibility === visibilityGeneration.current) {
          setRecipient(data);
        }
      } catch {
        if (!controller.signal.aborted) {
          clear();
          setMessage('Доступ к получателю истёк или больше недоступен. Проверьте заказ.');
        }
      } finally {
        checking = false;
      }
    };
    const timer = window.setTimeout(clear, Math.max(0, grant.until - Date.now()));
    const interval = window.setInterval(() => void recheck(), 10_000);
    void recheck();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [grant, path, view?.can_access_recipient, view?.version]);

  async function send(command: Command) {
    if (active.current) return;
    const persisted = command.route !== '/recipient-access';
    if (persisted) {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(command));
      } catch {
        setMessage('Хранилище восстановления недоступно. Команда не отправлена.');
        return;
      }
    }
    const controller = new AbortController();
    active.current = controller;
    const requestVisibility = visibilityGeneration.current;
    setBusy(true);
    setGrant(null);
    setRecipient(null);
    setMessage('');
    try {
      await session.request(path + command.route, {
        auth: true,
        method: command.method,
        body: command.body,
        signal: controller.signal,
        headers: { 'Idempotency-Key': command.key },
      });
      if (controller.signal.aborted) return;
      if (persisted) sessionStorage.removeItem(storageKey);
      setPending(null);
      if (command.route === '/recipient-access') {
        if (document.hidden || requestVisibility !== visibilityGeneration.current) return;
        setGrant({
          version: Number(command.body.expected_version),
          until: command.started + 9 * 60_000,
        });
      } else {
        await feed.reload();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 429].includes(error.status)
      ) {
        if (persisted) sessionStorage.removeItem(storageKey);
        setPending(null);
        setMessage(
          error.status === 409
            ? 'Состояние заказа изменилось или операция недоступна. Проверьте обновлённый заказ и историю.'
            : 'Операция отклонена. Проверьте введённые данные и права доступа.',
        );
        await feed.reload();
      } else {
        if (persisted) setPending(command);
        setMessage('Ответ не получен. Повторите ту же команду, чтобы проверить результат.');
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function run(
    route: string,
    method: Command['method'],
    body: Command['body'],
    confirmation?: string,
  ) {
    if (pending || active.current || (confirmation && !window.confirm(confirmation))) return;
    void send({ route, method, body, key: crypto.randomUUID(), started: Date.now() });
  }

  return (
    <section className="panel brand-fulfillment" aria-labelledby="fulfillment-heading">
      <h3 id="fulfillment-heading">Сборка и доставка</h3>
      {feed.loading && <Loading />}
      {feed.error && <LoadError message={feed.error} retry={feed.reload} />}
      {message && <Notice error>{message}</Notice>}
      {pending && view && (
        <Button disabled={busy} onClick={() => void send(pending)}>
          Повторить ту же команду
        </Button>
      )}
      {view && (
        <>
          <p>
            {view.returned
              ? 'Полный физический возврат получен'
              : (states[view.state] ?? 'Статус недоступен')}
          </p>
          {view.shipment && (
            <p>
              {carriers[view.shipment.carrier]} · {view.shipment.tracking} (внесено вручную)
            </p>
          )}
          <fieldset disabled={busy || !!pending}>
            {view.can_set_shipment && (
              <form
                key={view.shipment?.version ?? 0}
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  run('/shipment', 'PUT', {
                    carrier: data.get('carrier'),
                    tracking: data.get('tracking'),
                    expected_version: view.shipment?.version ?? 0,
                  });
                }}
              >
                <Field label="Перевозчик">
                  <select name="carrier" defaultValue={view.shipment?.carrier ?? 'postal'}>
                    {Object.entries(carriers).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Трек-номер (ввод вручную)">
                  <input
                    name="tracking"
                    defaultValue={view.shipment?.tracking}
                    required
                    maxLength={64}
                    pattern="[A-Za-z0-9][A-Za-z0-9\x2D]{0,63}"
                  />
                </Field>
                <Button type="submit">Сохранить отгрузку</Button>
              </form>
            )}
            <div className="button-row">
              {view.actions
                .filter((action) => Object.hasOwn(actions, action))
                .map((action) => (
                  <Button
                    key={action}
                    variant="outline"
                    onClick={() =>
                      run(
                        '/fulfillment/transitions',
                        'POST',
                        {
                          action,
                          expected_version: view.version,
                          attested: true,
                        },
                        `${actions[action]}?`,
                      )
                    }
                  >
                    {actions[action]}
                  </Button>
                ))}
              {view.can_access_recipient && !grant && (
                <Button
                  variant="outline"
                  onClick={() =>
                    run(
                      '/recipient-access',
                      'POST',
                      {
                        expected_version: view.version,
                        confirmed: true,
                      },
                      'Открыть данные получателя для подготовки заказа? Доступ будет записан в журнал.',
                    )
                  }
                >
                  Открыть данные получателя
                </Button>
              )}
              {grant && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setGrant(null);
                    setRecipient(null);
                  }}
                >
                  Скрыть данные получателя
                </Button>
              )}
            </div>
            {view.can_resolve_legacy && (
              <details>
                <summary>Разрешить историческое обязательство</summary>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    run(
                      '/fulfillment/legacy-resolution',
                      'POST',
                      {
                        expected_version: 0,
                        confirmed: true,
                        variant_id: Number(data.get('variant')),
                        reason: data.get('reason'),
                        evidence_id: data.get('evidence'),
                      },
                      'Подтвердить разрешение исторического обязательства по проверенному доказательству?',
                    );
                  }}
                >
                  <Field label="ID варианта">
                    <input
                      name="variant"
                      type="number"
                      min={1}
                      max={Number.MAX_SAFE_INTEGER}
                      required
                    />
                  </Field>
                  <Field label="ID проверенного доказательства">
                    <input name="evidence" required maxLength={36} />
                  </Field>
                  <Field label="Основание">
                    <select name="reason">
                      <option value="verified_handover">Передача подтверждена</option>
                      <option value="verified_other_resolution">
                        Иное подтверждённое разрешение
                      </option>
                    </select>
                  </Field>
                  <Button type="submit">Подтвердить разрешение</Button>
                </form>
              </details>
            )}
          </fieldset>
          {grant && recipient && view.can_access_recipient && grant.version === view.version && (
            <address>
              {recipient.name} · {recipient.phone}
              <br />
              {[
                recipient.postal_code,
                recipient.region,
                recipient.city,
                recipient.street,
                recipient.house,
                recipient.building,
                recipient.structure,
                recipient.apartment,
              ]
                .filter(Boolean)
                .join(', ')}
            </address>
          )}
          <h4>История исполнения</h4>
          {view.events.length ? (
            <ul>
              {view.events.map((event, index) => (
                <li key={index}>
                  <time dateTime={event.created_at}>
                    {new Date(event.created_at).toLocaleString('ru-RU')}
                  </time>
                  {' · '}
                  {actions[event.action] ?? 'Событие исполнения'}
                  {event.provenance === 'operator_attestation' && ' · подтверждение оператора'}
                  {event.provenance === 'verified_disposition' && ' · проверенное доказательство'}
                </li>
              ))}
            </ul>
          ) : (
            <p>Событий пока нет.</p>
          )}
        </>
      )}
    </section>
  );
}
