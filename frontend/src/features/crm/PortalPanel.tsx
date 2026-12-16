import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui';
import { ApiError } from '../../lib/http';
import { crmAPI, type CRMConnection, type PortalOptions } from './api';

const reasons: Record<string, string> = {
  refund: 'Обнаружен возврат, проверьте оплату',
  connection_changed: 'Подключение изменилось, проверьте настройки и доступ',
  attempts_exhausted: 'Попытки исчерпаны, проверьте состояние сделки',
  credential_unavailable: 'Не удалось прочитать ключ подключения',
  request_rejected: 'Имитатор отклонил запрос, проверьте сделку',
  creating: 'Проверьте, создана ли сделка',
  writing: 'Проверьте, записаны ли товарные строки',
  moving: 'Проверьте рабочую стадию',
  search: 'Проверьте сделку по внешнему ключу',
  connection: 'Проверьте доступ к порталу',
  rows: 'Проверьте товарные строки',
  identity: 'Идентификатор сделки изменился',
  invalid_config: 'Проверьте настройки подключения',
  manual_rows: 'Проверьте товарные строки',
  amount: 'Проверьте итоговую сумму',
  ambiguous: 'Проверьте дубли ключа',
  existing: 'Найдена существующая сделка',
  changed: 'Поля сделки изменены',
  stage: 'Проверьте стадию',
  settings: 'Проверьте воронку и поле ключа',
  missing: 'Не удалось найти сделку',
  ineligible: 'Проверьте оплату и назначение',
  permission_denied: 'Проверьте права',
  invalid_credentials: 'Обновите ключ',
};
const messages: Record<string, string> = {
  invalid_config: 'Проверьте тестовый вебхук, воронку, стадию и поле заказа.',
  invalid_credentials: 'Вебхук отклонён. Проверьте тестовый ключ.',
  permission_denied: 'Недостаточно прав для чтения воронок или изменения полей.',
  provider_unavailable: 'Портал временно недоступен.',
  rate_limited: 'Повторите проверку через 20 секунд.',
  state_conflict: 'Подключение уже существует или изменилось. Обновите страницу.',
  account_mismatch: 'Вебхук относится к другому порталу.',
};
export function PortalPanel({
  brand,
  saved,
  done,
}: {
  brand: number;
  saved?: Extract<CRMConnection, { provider: 'bitrix24' }>;
  done: (id: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [options, setOptions] = useState<PortalOptions>();
  const [category, setCategory] = useState('');
  const [stage, setStage] = useState('');
  const [field, setField] = useState('');
  const [owner, setOwner] = useState('');
  const [confirm, setConfirm] = useState(false);
  const active = saved?.state === 'active';
  const settings = saved?.settings?.portal;
  const funnel = options?.funnels.find((f) => String(f.id) === category);
  async function run(task: () => Promise<CRMConnection | void>) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const c = await task();
      if (c) {
        setNotice(
          c.diagnostic === 'ok'
            ? 'Доступ проверен. Данные остаются в имитаторе.'
            : (messages[c.diagnostic] ?? 'Состояние подключения обновлено.'),
        );
        if (input.current) input.current.value = '';
        setOpen(false);
        setConfirm(false);
        done(c.id);
      }
    } catch (e) {
      setNotice(
        (e instanceof ApiError && e.code && messages[e.code]) ||
          'Не удалось выполнить операцию. Проверьте доступ и настройки.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel crm-panel">
      {saved?.simulations?.map((row) => (
        <p key={row.order}>
          Заказ №{row.order} · {row.deal ? 'Сделка №' + row.deal : 'Без ID сделки'} ·{' '}
          {row.state === 'done'
            ? 'Состав и сумма подтверждены'
            : row.state === 'review'
              ? 'Нужна ручная сверка'
              : row.state === 'retry'
                ? 'Проверяем результат. Следующая проверка ' + row.next + ' UTC'
                : 'В обработке'}
          {row.state === 'review' && ' · ' + (reasons[row.reason] ?? row.reason)}
        </p>
      ))}
      {saved && <Link to="?tab=integrations">К списку интеграций</Link>}
      <h3>Битрикс24 · имитатор REST 3.0</h3>
      <p>
        Реальные сделки не создаются. Для симуляции сделок используется воронка №7 с начальной
        стадией C7:NEW. Остальные настройки можно проверить без создания сделок.
      </p>
      {saved && (
        <p>
          {active ? 'Активно' : saved.state === 'disabled' ? 'Приостановлено' : 'Доступ отозван'}
        </p>
      )}
      {settings && (
        <p>
          Воронка №{settings.category_id} · {settings.stage_id} · {settings.key_field}
          {settings.responsible_id > 0 ? ' · Ответственный №' + settings.responsible_id : ''}
        </p>
      )}
      {saved?.capabilities?.check && (
        <div className="button-row">
          {active && (
            <>
              <Button disabled={busy} onClick={() => void run(() => crmAPI.check(brand, saved.id))}>
                Проверить доступ
              </Button>
              <Button
                disabled={busy}
                onClick={() => void run(() => crmAPI.disconnect(brand, saved.id, false))}
              >
                Приостановить
              </Button>
            </>
          )}
          {saved.state === 'disabled' && (
            <Button disabled={busy} onClick={() => void run(() => crmAPI.resume(brand, saved.id))}>
              Возобновить
            </Button>
          )}
        </div>
      )}
      {saved && saved.state !== 'revoked' && (
        <div className="button-row">
          <Button
            disabled={busy}
            variant="outline"
            onClick={() =>
              confirm ? void run(() => crmAPI.disconnect(brand, saved.id, true)) : setConfirm(true)
            }
          >
            {confirm ? 'Подтвердить удаление ключа' : 'Отозвать доступ'}
          </Button>
          {confirm && <Button onClick={() => setConfirm(false)}>Отмена</Button>}
        </div>
      )}
      {(!saved || (active && saved.capabilities?.check)) &&
        (!open ? (
          <Button disabled={busy} onClick={() => setOpen(true)}>
            {saved ? 'Заменить вебхук' : 'Подключить Битрикс24'}
          </Button>
        ) : (
          <form
            className="crm-fields"
            onSubmit={(e) => {
              e.preventDefault();
              const token = input.current?.value.trim() ?? '';
              void run(async () => {
                if (saved) return crmAPI.replace(brand, saved.id, token);
                if (!options) {
                  setOptions(await crmAPI.portalOptions(brand, token));
                  return;
                }
                return crmAPI.portalCreate(brand, token, {
                  category_id: Number(category),
                  stage_id: stage,
                  key_field: field,
                  responsible_id: Number(owner),
                });
              });
            }}
          >
            <p>Используйте только тестовый вебхук. Не вводите рабочий ключ.</p>
            <label>
              Входящий вебхук
              <input
                type="password"
                autoComplete="off"
                ref={input}
                required
                readOnly={busy || !!options}
              />
            </label>
            <Button
              type="button"
              disabled={busy || !!options}
              variant="outline"
              onClick={() => {
                if (input.current)
                  input.current.value =
                    'https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_' +
                    (saved ? '2' : '1') +
                    '/';
              }}
            >
              Подставить тестовый вебхук
            </Button>
            {options && (
              <>
                <label>
                  Воронка
                  <select
                    required
                    value={category}
                    onChange={(e) => {
                      setCategory(e.target.value);
                      setStage('');
                    }}
                  >
                    <option value="">Выберите воронку</option>
                    {options.funnels.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Начальная стадия
                  <select required value={stage} onChange={(e) => setStage(e.target.value)}>
                    <option value="">Выберите стадию</option>
                    {funnel?.stages.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Внешний ключ заказа
                  <select required value={field} onChange={(e) => setField(e.target.value)}>
                    <option value="">Выберите поле</option>
                    {options.fields.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </label>
                <label>
                  ID ответственного (необязательно)
                  <input
                    type="number"
                    min="1"
                    max="2147483647"
                    value={owner}
                    onChange={(e) => setOwner(e.target.value)}
                  />
                </label>
              </>
            )}
            <Button type="submit" disabled={busy}>
              {saved
                ? 'Проверить и заменить'
                : options
                  ? 'Сохранить подключение'
                  : 'Проверить вебхук'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setOptions(undefined);
                setNotice('');
              }}
            >
              Отменить
            </Button>
          </form>
        ))}
      <p role="status">{busy ? 'Проверяем…' : notice}</p>
    </section>
  );
}
