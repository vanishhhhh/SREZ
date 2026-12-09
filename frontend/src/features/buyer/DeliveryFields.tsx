import { Fragment, useEffect, useId, useState } from 'react';
import { Field } from '../../components/ui';
import { session } from '../../lib/client';

export type DeliveryInput = {
  region: string;
  city: string;
  street: string;
  no_street: boolean;
  house: string;
  building: string;
  structure: string;
  apartment: string;
  postal_code: string;
  recipient_name: string;
  phone: string;
  comment: string;
};

export function readDelivery(form: HTMLFormElement): DeliveryInput {
  const values = new FormData(form);
  const read = (key: string) => String(values.get(key) ?? '').trim();
  return {
    region: read('region'),
    city: read('city'),
    street: read('street'),
    no_street: values.has('no_street'),
    house: read('house'),
    building: read('building'),
    structure: read('structure'),
    apartment: read('apartment'),
    postal_code: read('postal_code'),
    recipient_name: read('recipient_name'),
    phone: read('phone'),
    comment: read('comment'),
  };
}

type Hint = { label: string; city?: string; region?: string; city_scope?: string; street?: string };
type SuggestState = { key: string; hints: Hint[]; unavailable: boolean };

function AddressInput({
  name,
  label,
  value,
  scope,
  change,
  select,
}: {
  name: 'city' | 'street';
  label: string;
  value: string;
  scope?: string;
  change: (value: string) => void;
  select: (hint: Hint) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState(false);
  const [result, setResult] = useState<SuggestState>();
  const query = value.trim();
  const enabled = search && query.length >= 2 && query.length <= 80 && (name === 'city' || !!scope);
  const key = JSON.stringify([name, query, scope]);
  const current = result?.key === key ? result : undefined;
  const visible = enabled ? current : undefined;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await session.request<{ suggestions: Hint[] }>(
          '/checkout/address-suggestions',
          {
            auth: true,
            method: 'POST',
            body: { kind: name, query, city_scope: scope },
            signal: controller.signal,
          },
        );
        if (!controller.signal.aborted)
          setResult({ key, hints: response.suggestions, unavailable: false });
      } catch {
        if (!controller.signal.aborted) setResult({ key, hints: [], unavailable: true });
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, key, name, query, scope]);
  return (
    <div
      className="checkout-address-input"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setSearch(false);
      }}
    >
      <Field label={label}>
        <input
          name={name}
          value={value}
          required
          maxLength={120}
          autoComplete="off"
          aria-controls={visible?.hints.length ? id : undefined}
          onFocus={() => setSearch(true)}
          onChange={(event) => {
            setResult(undefined);
            setSearch(true);
            change(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setSearch(false);
          }}
        />
      </Field>
      {current?.unavailable && (
        <p role="status" className="field__hint">
          Подсказки недоступны. Введите адрес вручную.
        </p>
      )}
      {!!visible?.hints.length && (
        <ul id={id} className="checkout-address-suggestions" aria-label={'Подсказки: ' + label}>
          {visible.hints.map((hint, index) => (
            <li key={hint.label + index}>
              <button
                type="button"
                className="text-button"
                // Safari can blur the field before the suggestion receives a
                // click. Keep the field focused until selection is committed.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setSearch(false);
                  setResult(undefined);
                  select(hint);
                }}
              >
                {hint.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DeliveryFields({ disabled }: { disabled: boolean }) {
  const [city, setCity] = useState('');
  const [street, setStreet] = useState('');
  const [region, setRegion] = useState('');
  const [scope, setScope] = useState<string>();
  const [noStreet, setNoStreet] = useState(false);
  const [premisesVersion, setPremisesVersion] = useState(0);

  function resetLocalityFields() {
    setStreet('');
    setNoStreet(false);
    setPremisesVersion((version) => version + 1);
  }
  return (
    <fieldset className="checkout-delivery" disabled={disabled}>
      <legend>Адрес доставки</legend>
      <p className="field__hint">Выберите подсказку или заполните адрес вручную.</p>
      <AddressInput
        name="city"
        label="Город или населённый пункт"
        value={city}
        change={(value) => {
          setCity(value);
          setRegion('');
          setScope(undefined);
          resetLocalityFields();
        }}
        select={(hint) => {
          setCity(hint.city || '');
          setRegion(hint.region || '');
          setScope(hint.city_scope);
          resetLocalityFields();
        }}
      />
      <Field label="Регион">
        <input
          name="region"
          maxLength={120}
          value={region}
          onChange={(event) => {
            setRegion(event.target.value);
            setScope(undefined);
            resetLocalityFields();
          }}
        />
      </Field>
      {!noStreet && (
        <AddressInput
          name="street"
          label="Улица"
          value={street}
          scope={scope}
          change={setStreet}
          select={(hint) => setStreet(hint.street || '')}
        />
      )}
      <label className="checkout-no-street">
        <input
          name="no_street"
          type="checkbox"
          checked={noStreet}
          onChange={(event) => {
            setNoStreet(event.target.checked);
            setStreet('');
          }}
        />{' '}
        В адресе нет улицы
      </label>
      <Fragment key={premisesVersion}>
        <div className="checkout-address-pair">
          <Field label="Дом">
            <input name="house" required maxLength={32} />
          </Field>
          <Field label="Индекс">
            <input
              name="postal_code"
              required
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
            />
          </Field>
          <Field label="Корпус">
            <input name="building" maxLength={32} />
          </Field>
          <Field label="Строение">
            <input name="structure" maxLength={32} />
          </Field>
        </div>
        <Field label="Квартира или офис">
          <input name="apartment" maxLength={32} />
        </Field>
      </Fragment>
      <Field label="Имя получателя">
        <input name="recipient_name" required minLength={2} maxLength={120} />
      </Field>
      <Field label="Телефон получателя">
        <input name="phone" type="tel" required maxLength={25} />
      </Field>
      <Field label="Комментарий к доставке">
        <textarea name="comment" maxLength={500} rows={2} />
      </Field>
    </fieldset>
  );
}
