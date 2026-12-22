import { useEffect, useId, useState } from 'react';
import { Field } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { read, query, type Option, type Page } from './api';
import { useStaff } from './Shared';

export function BrandFilter({
  value,
  onChange,
}: {
  value: string;
  onChange?: (value: string) => void;
}) {
  const { options, optionsFailed, permissions } = useStaff();
  const id = useId();
  const [chosen, setChosen] = useState(value);
  const current = onChange ? value : chosen;
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const canRead = permissions.includes('platform.brands.read');
  const results = useLoad(
    async (signal) =>
      term && canRead
        ? read<Page<Option>>('brand-options' + query({ q: term, limit: 20 }), signal)
        : null,
    [term, canRead],
  );
  const choices = (term ? results.data : options)?.items ?? [];
  const missing = current && !choices.some((b) => String(b.id) === current) ? current : '';
  const selected = useLoad(
    async (signal) =>
      missing && options && canRead
        ? read<Page<Option>>('brand-options' + query({ brand_id: missing, limit: 1 }), signal)
        : null,
    [missing, !!options, canRead],
  );
  if (!canRead || (optionsFailed && !onChange))
    return (
      <Field label="Бренд">
        <input
          name="brand_id"
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          defaultValue={value}
          placeholder="ID бренда"
        />
      </Field>
    );
  return (
    <>
      {options?.next_cursor && (
        <div className="field">
          <label htmlFor={id}>Название или ID бренда</label>
          <input
            id={id}
            type="search"
            maxLength={100}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Уточните список"
          />
          <small role="status">
            {results.error
              ? 'Не удалось загрузить список'
              : term && results.data && !choices.length
                ? 'Ничего не найдено'
                : (term ? results.data : options)?.next_cursor
                  ? 'Первые 20 совпадений'
                  : ''}
          </small>
        </div>
      )}
      <div className="field">
        <label htmlFor={id + '-brand'}>Бренд</label>
        <select
          id={id + '-brand'}
          name="brand_id"
          value={current}
          onChange={(e) => (onChange ? onChange(e.target.value) : setChosen(e.target.value))}
        >
          <option value="">Все бренды</option>
          {missing && (
            <option value={missing}>{selected.data?.items[0]?.name || 'Бренд № ' + missing}</option>
          )}
          {choices.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        {optionsFailed && <small role="alert">Список брендов недоступен</small>}
      </div>
    </>
  );
}
