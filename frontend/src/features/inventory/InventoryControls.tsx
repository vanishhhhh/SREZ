import { useState, useSyncExternalStore } from 'react';
import { Modal } from '../../components/Modal';
import { Button, Field, Loading, LoadError, Notice, useAction } from '../../components/ui';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { ApiError } from '../../lib/http';

type Review = {
  legacy_available: number;
  legacy_held: number;
  legacy_committed: number;
  opening_delta: number | null;
  staged: boolean;
  active: boolean;
  snapshot: string;
  can_approve: boolean;
  can_adjust: boolean;
};
type Operation = 'approve' | 'replenishment' | 'correction';
const labels = {
  approve: 'Подтвердить сверку',
  replenishment: 'Пополнить остаток',
  correction: 'Скорректировать остаток',
};

type Pending = { key: string; operation: Operation; body: Record<string, unknown> };

function readPending(key: string): Pending | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const pending = JSON.parse(raw) as Pending;
  if (
    !Object.hasOwn(labels, pending.operation) ||
    typeof pending.key !== 'string' ||
    !pending.body ||
    typeof pending.body !== 'object'
  ) {
    throw new Error('Проверьте журнал складских движений перед повтором.');
  }
  return pending;
}

async function submitInventory(path: string, storageKey: string, intended?: Pending) {
  const send = async () => {
    const saved = readPending(storageKey);
    if (saved && intended) throw new Error('Сначала проверьте результат предыдущей операции.');
    const pending = saved ?? intended;
    if (!pending) return;
    if (!saved) localStorage.setItem(storageKey, JSON.stringify(pending));
    try {
      await session.request(
        path + (pending.operation === 'approve' ? '/reconciliation' : '/adjustments'),
        {
          auth: true,
          method: 'POST',
          headers: { 'Idempotency-Key': pending.key },
          body: pending.body,
        },
      );
    } catch (error) {
      // A retry can fail after rights have changed, even if the original write committed.
      if (
        !saved &&
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 429].includes(error.status)
      ) {
        localStorage.removeItem(storageKey);
      }
      throw error;
    }
    localStorage.removeItem(storageKey);
  };
  if (navigator.locks) await navigator.locks.request(storageKey, send);
  else await send();
}

export function InventoryControls({
  path,
  version,
  refresh,
}: {
  path: string;
  version: number | null;
  refresh: () => void;
}) {
  const review = useLoad(
    (signal) => session.request<Review>(path + '/reconciliation', { auth: true, signal }),
    [path, version],
  );
  const account = useSyncExternalStore(session.subscribe, session.snapshot).user?.id;
  const storageKey = 'srez-stock-pending:' + account + ':' + path;
  const recovery = useAction();
  const [, updatePending] = useState(0);
  let pending: Pending | null = null;
  let storageUnavailable = false;
  try {
    pending = readPending(storageKey);
  } catch {
    storageUnavailable = true;
  }
  const [operation, setOperation] = useState<Operation>();
  const refreshAll = () => {
    setOperation(undefined);
    refresh();
    void review.reload();
  };

  if (review.loading) return <Loading />;
  if (review.error || !review.data) {
    return <LoadError message={review.error || 'Сверка недоступна.'} retry={review.reload} />;
  }
  const value = review.data;
  return (
    <>
      {storageUnavailable && (
        <Notice error>
          Запись складских операций недоступна: браузер не может проверить незавершённый запрос.
        </Notice>
      )}
      {pending && !operation && (
        <div className="panel inventory-detail">
          <Notice>
            Результат операции «{labels[pending.operation]}» неизвестен. Повторная проверка отправит
            те же данные и ключ.
          </Notice>
          {recovery.error && <Notice error>{recovery.error}</Notice>}
          <div className="button-row">
            <Button
              disabled={recovery.busy}
              onClick={() =>
                void recovery.run(async () => {
                  await submitInventory(path, storageKey);
                  refreshAll();
                })
              }
            >
              Повторить предыдущую операцию
            </Button>
          </div>
        </div>
      )}
      {!value.active && (
        <div className="panel inventory-detail">
          <h3>Начальная сверка</h3>
          <p>Доступно по каталогу: {value.legacy_available}</p>
          <p>
            В старых резервах: {value.legacy_held}. Под незакрытые заказы: {value.legacy_committed}.
          </p>
          {value.legacy_held > 0 && (
            <Notice>
              Дождитесь истечения резервов или отмените неоплаченные заказы, затем обновите сверку.
            </Notice>
          )}
          {value.legacy_committed > 0 && (
            <Notice>
              Подтверждённые обязательства требуют отдельной сверки. Оставьте вариант в текущем
              учёте до их урегулирования.
            </Notice>
          )}
          {value.staged && (
            <Notice>Подготовленный баланс требует отдельной проверки перед активацией.</Notice>
          )}
          <div className="button-row">
            {value.can_approve && !pending && !storageUnavailable && (
              <Button onClick={() => setOperation('approve')}>Начать сверку</Button>
            )}
            <Button variant="outline" onClick={refreshAll}>
              Обновить сверку
            </Button>
          </div>
        </div>
      )}
      {value.active && value.opening_delta !== null && (
        <p>
          Расхождение при начальной сверке: {value.opening_delta > 0 ? '+' : ''}
          {value.opening_delta}
        </p>
      )}
      {value.can_adjust && version !== null && !pending && !storageUnavailable && (
        <div className="button-row">
          <Button onClick={() => setOperation('replenishment')}>{labels.replenishment}</Button>
          <Button variant="outline" onClick={() => setOperation('correction')}>
            {labels.correction}
          </Button>
        </div>
      )}
      {operation && (
        <InventoryOperation
          path={path}
          storageKey={storageKey}
          pendingChanged={() => updatePending((value) => value + 1)}
          uncertain={!!pending}
          operation={operation}
          review={value}
          version={version}
          close={() => setOperation(undefined)}
          refresh={refreshAll}
        />
      )}
    </>
  );
}

function InventoryOperation({
  path,
  storageKey,
  pendingChanged,
  uncertain,
  operation,
  review,
  version,
  close,
  refresh,
}: {
  path: string;
  storageKey: string;
  pendingChanged: () => void;
  uncertain: boolean;
  operation: Operation;
  review: Review;
  version: number | null;
  close: () => void;
  refresh: () => void;
}) {
  const action = useAction();
  const [quantity, setQuantity] = useState('');
  const [conflict, setConflict] = useState(false);
  const approval = operation === 'approve';
  const adding = operation === 'replenishment';
  const discrepancy = quantity === '' ? undefined : Number(quantity) - review.legacy_available;
  return (
    <Modal title={labels[operation]} onClose={close} busy={action.busy}>
      <form
        className="inventory-operation"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const amount = Number(quantity);
          if (!Number.isSafeInteger(amount) || quantity === '') return;
          const body = approval
            ? {
                on_hand: amount,
                snapshot: review.snapshot,
                reason_code: fields.get('reason'),
                confirm_held: fields.has('held'),
                confirm_orders: fields.has('orders'),
                confirm_delta: fields.has('delta'),
              }
            : {
                action: operation,
                quantity: amount,
                expected_version: version,
                reason_code: fields.get('reason'),
              };
          void action.run(async () => {
            try {
              await submitInventory(path, storageKey, {
                operation,
                body,
                key: crypto.randomUUID(),
              });
            } catch (error) {
              if (error instanceof ApiError && error.status === 409) setConflict(true);
              pendingChanged();
              throw error;
            }
            refresh();
          }, 'Остатки обновлены');
        }}
      >
        <fieldset disabled={action.busy || conflict || uncertain}>
          <Field label={adding ? 'Количество для пополнения' : 'Физический остаток'}>
            <input
              type="number"
              min={adding ? 1 : 0}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              required
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </Field>
          <Field label="Причина">
            <select name="reason" required defaultValue="">
              <option value="" disabled>
                Выберите причину
              </option>
              {adding ? (
                <option value="supplier_receipt">Поставка</option>
              ) : (
                <>
                  <option value="physical_count">Физический пересчёт</option>
                  {approval ? (
                    <option value="opening_adjustment">Корректировка при начальной сверке</option>
                  ) : (
                    <option value="stock_damage">Порча товара</option>
                  )}
                </>
              )}
            </select>
          </Field>
          {approval && (
            <>
              <p>
                Доступно по каталогу: {review.legacy_available}. Расхождение:{' '}
                {discrepancy ?? 'Укажите остаток'}.
              </p>
              <label className="inventory-operation__check">
                <input type="checkbox" name="held" required />
                <span>Нет действующих старых резервов</span>
              </label>
              <label className="inventory-operation__check">
                <input type="checkbox" name="orders" required />
                <span>Нет незакрытых обязательств по заказам</span>
              </label>
              <label className="inventory-operation__check">
                <input type="checkbox" name="delta" required />
                <span>Подтверждаю физический остаток и расхождение</span>
              </label>
            </>
          )}
        </fieldset>
        {conflict ? (
          <Notice error>
            Состояние остатков изменилось или операция конфликтует с предыдущей. Обновите данные и
            проверьте значения.
          </Notice>
        ) : action.error ? (
          <Notice error>{action.error}</Notice>
        ) : null}
        <div className="button-row">
          {uncertain ? (
            <Button type="button" onClick={close}>
              Закрыть и проверить операцию
            </Button>
          ) : conflict ? (
            <Button type="button" onClick={refresh}>
              Обновить данные
            </Button>
          ) : (
            <Button type="submit" disabled={action.busy}>
              {approval ? 'Подтвердить и активировать' : 'Сохранить'}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
