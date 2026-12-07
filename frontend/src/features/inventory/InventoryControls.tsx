import { useRef, useState } from 'react';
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
            {value.can_approve && (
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
      {value.can_adjust && version !== null && (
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
  operation,
  review,
  version,
  close,
  refresh,
}: {
  path: string;
  operation: Operation;
  review: Review;
  version: number | null;
  close: () => void;
  refresh: () => void;
}) {
  const action = useAction();
  const [quantity, setQuantity] = useState('');
  const [conflict, setConflict] = useState(false);
  const retry = useRef<{ payload: string; key: string } | undefined>(undefined);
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
          const payload = JSON.stringify(body);
          if (retry.current?.payload !== payload) {
            retry.current = { payload, key: crypto.randomUUID() };
          }
          const key = retry.current.key;
          void action.run(async () => {
            try {
              await session.request(path + (approval ? '/reconciliation' : '/adjustments'), {
                auth: true,
                method: 'POST',
                headers: { 'Idempotency-Key': key },
                body,
              });
            } catch (error) {
              if (error instanceof ApiError && error.status === 409) setConflict(true);
              throw error;
            }
            refresh();
          }, 'Остатки обновлены');
        }}
      >
        <fieldset disabled={action.busy || conflict}>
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
              <label>
                <input type="checkbox" name="held" required /> Нет действующих старых резервов
              </label>
              <label>
                <input type="checkbox" name="orders" required /> Нет незакрытых обязательств по
                заказам
              </label>
              <label>
                <input type="checkbox" name="delta" required /> Подтверждаю физический остаток и
                расхождение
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
          {conflict ? (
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
