import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Notice, useAction } from '../../components/ui';
import { categories, categoryName } from '../../lib/types';
import type {
  ImportChoice,
  ImportClient,
  ImportItem,
  ImportJob,
  ImportSession,
} from './productImportTypes';

const issues: Readonly<Record<string, string>> = {
  access_changed: 'Изменились права владельца или состояние бренда.',
  already_imported: 'Товар уже импортирован.',
  archived_product: 'Товар в архиве.',
  archived_variant: 'Архивные варианты пропущены.',
  characteristic_conflict: 'Характеристики варианта содержат разные значения цвета или размера.',
  deadline: 'Истекло время выполнения импорта.',
  duplicate_sku: 'У вариантов совпадают SKU.',
  duplicate_row: 'Эта строка повторяется в таблице.',
  duplicate_variant: 'Несколько вариантов имеют одинаковые цвет и размер.',
  invalid_category: 'Категория не поддерживается каталогом.',
  invalid_color: 'У варианта отсутствует цвет или указано недопустимое значение.',
  invalid_description: 'Описание не соответствует требованиям каталога.',
  invalid_identity: 'Внешний идентификатор отсутствует или повторяется.',
  invalid_item: 'Поля товара не прошли проверку.',
  invalid_name: 'Название должно содержать от 2 до 120 символов.',
  invalid_file_price: 'Укажите неотрицательную цену с точностью до копейки.',
  invalid_size: 'Размер варианта должен содержать от 1 до 20 символов.',
  invalid_sku: 'SKU содержит недопустимые символы или превышает ограничение длины.',
  mapped_variant: 'Один из вариантов уже связан с товаром SREZ.',
  missing_category: 'Можно выбрать категорию.',
  missing_description: 'В источнике нет описания.',
  missing_price: 'Укажите цену товара в рублях.',
  mixed_product_rows: 'Для товара с вариантами укажите цвет и размер в каждой строке.',
  no_variants: 'Черновик будет создан без вариантов.',
  price_conflict: 'Найдены разные цены. Укажите общую цену товара в рублях.',
  product_field_conflict: 'В строках с одним ID указаны разные данные товара.',
  product_sku: 'SKU можно сохранить при добавлении варианта в черновике.',
  selection_changed: 'Не удалось прочитать подтверждённый выбор.',
  snapshot_changed: 'Подключение или снимок изменились.',
  unsupported_currency: 'Каталог принимает цены в рублях.',
  unsupported_cell: 'Замените значение ячейки текстом или числом.',
  formula_cell: 'Замените формулу её значением и загрузите файл снова.',
  variant_limit: 'Товар содержит больше 32 вариантов.',
  write_failed: 'Не удалось сохранить черновик после повторных попыток.',
};
const validationStates = {
  ready: 'Готов к импорту',
  warning: 'Есть предупреждения',
  error: 'Ошибка',
  imported: 'Уже импортирован',
};
const jobStates = {
  queued: 'В очереди',
  running: 'Создаём черновики',
  completed: 'Импорт завершён',
  cancelled: 'Импорт остановлен',
};
const outcomeStates = {
  queued: 'Ожидает обработки',
  created: 'Создан черновик',
  imported: 'Уже импортирован',
  rejected: 'Отклонён',
  excluded: 'Исключён из импорта',
};

function amount(value: string) {
  const match = /^(\d{1,17})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return undefined;
  const kopecks = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  return kopecks <= 9223372036854775807n ? String(kopecks) : undefined;
}
function rubles(value: string) {
  const minor = BigInt(value);
  return `${(minor / 100n).toLocaleString('ru-RU')},${String(minor % 100n).padStart(2, '0')} ₽`;
}

function DraftLink({ brand, id }: { brand: number; id: number }) {
  return (
    <Link className="text-link" to={`/studio/brands/${brand}/products/${id}`}>
      Открыть товар
    </Link>
  );
}

function JobReport({ brand, job, file }: { brand: number; job: ImportJob; file: boolean }) {
  const count = (state: string) => job.results?.filter((item) => item.state === state).length ?? 0;
  return (
    <>
      <p role="status">
        {jobStates[job.state]} · обработано {job.done} из {job.total}
      </p>
      {file && (
        <p>
          Создано {count('created')} · уже импортировано {count('imported')} · исключено{' '}
          {count('excluded')} · отклонено {count('rejected')}
        </p>
      )}
      <ul className="crm-list">
        {job.results?.map((result) => (
          <li key={result.item}>
            <div>
              <strong>{result.name}</strong>
              {result.source_row && <p className="muted">Строка {result.source_row}</p>}
              <p>{outcomeStates[result.state]}</p>
              {result.code && result.state === 'rejected' && (
                <p className="muted">{issues[result.code] ?? 'Не удалось импортировать товар.'}</p>
              )}
            </div>
            {result.product_id && <DraftLink brand={brand} id={result.product_id} />}
          </li>
        ))}
      </ul>
    </>
  );
}

type Selection = { price: string; category: string };

function ImportRow({
  brand,
  item,
  value,
  fields,
  onChange,
}: {
  brand: number;
  item: ImportItem;
  value?: Selection;
  fields?: Readonly<Record<string, string>>;
  onChange(value?: Selection): void;
}) {
  const id = useId();
  const product = item.product;
  const selectable = item.state === 'ready' || item.state === 'warning';
  return (
    <li>
      <div className="crm-import-row">
        <div className="crm-checkbox">
          <input
            id={id}
            type="checkbox"
            checked={value !== undefined}
            disabled={!selectable}
            onChange={(event) =>
              onChange(event.target.checked ? { price: '', category: '' } : undefined)
            }
          />
          <label htmlFor={id}>{product.name || 'Товар без названия'}</label>
        </div>
        <p>
          {validationStates[item.state]}
          {product.source_row && ` · строка ${product.source_row}`}
          {item.price !== undefined && ` · ${rubles(item.price)}`}
        </p>
        {item.issues
          .filter(({ severity }) => selectable || severity === 'error')
          .map(({ code, row, field }) => (
            <p key={`${code}-${row ?? 0}-${field ?? ''}`} className="muted">
              {row && `Строка ${row} · `}
              {field && fields?.[field] && `${fields[field]} · `}
              {issues[code]}
            </p>
          ))}
        {product.existing_id && <DraftLink brand={brand} id={product.existing_id} />}
        {(product.description || product.variants.length > 0) && (
          <details>
            <summary>Данные товара</summary>
            {product.description && <p>{product.description}</p>}
            {product.variants.map((variant) => (
              <p key={variant.id} className="muted">
                {[
                  variant.color,
                  variant.size,
                  variant.sku,
                  variant.archived ? 'В архиве' : '',
                  variant.price.minor === undefined ? '' : rubles(variant.price.minor),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ))}
          </details>
        )}
        {value && (
          <div className="crm-filters">
            {!product.category && (
              <label>
                Категория
                <select
                  value={value.category}
                  onChange={(event) => onChange({ ...value, category: event.target.value })}
                >
                  <option value="">Без категории</option>
                  {categories.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {item.needs_price && (
              <label>
                Цена в рублях
                <input
                  inputMode="decimal"
                  maxLength={20}
                  required
                  value={value.price}
                  onChange={(event) => {
                    event.currentTarget.setCustomValidity('');
                    onChange({ ...value, price: event.target.value });
                  }}
                  onBlur={(event) => {
                    if (value.price && amount(value.price) === undefined)
                      event.currentTarget.setCustomValidity(
                        'Введите цену в рублях с точностью до двух знаков.',
                      );
                  }}
                />
              </label>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function ProductImportPanel({
  brand,
  client,
  worker,
  initialSession,
  file,
  onPreviewStart,
}: {
  brand: number;
  client: ImportClient;
  worker: boolean;
  initialSession?: ImportSession;
  onPreviewStart?: () => void;
  file?: {
    batchCount: number;
    fields: Readonly<Record<string, string>>;
    downloadReport(id: number): Promise<void>;
  };
}) {
  const heading = useId();
  const action = useAction();
  const [session, setSession] = useState(initialSession);
  const [selected, setSelected] = useState<Record<number, Selection>>({});
  const [review, setReview] = useState(false);
  const [page, setPage] = useState(['']);
  const [pollError, setPollError] = useState(false);
  const [pollAttempt, retryPoll] = useState(0);
  const [validationError, setValidationError] = useState('');
  const active = session?.job?.state === 'queued' || session?.job?.state === 'running';
  const activeID = active ? session.id : undefined;
  const items = session?.preview?.items ?? [];
  const next = file
    ? page.length < file.batchCount
      ? String(page.length)
      : undefined
    : session?.preview?.next;

  useEffect(() => {
    if (!activeID) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (activeID === undefined) return;
      try {
        const updated = await client.session(activeID, controller.signal);
        if (controller.signal.aborted) return;
        setSession(updated);
        if (updated.job?.state === 'queued' || updated.job?.state === 'running')
          timer = setTimeout(() => void poll(), 1000);
      } catch {
        if (!controller.signal.aborted) setPollError(true);
      }
    }
    timer = setTimeout(() => void poll(), 500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [activeID, client, pollAttempt]);

  function open(cursors: string[]) {
    void action.run(async () => {
      onPreviewStart?.();
      const loaded = await client.preview(cursors.at(-1) ?? '');
      setSession(loaded);
      setPage(cursors);
      setReview(false);
      setSelected({});
      setValidationError('');
      setPollError(false);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    setValidationError('');
    const choices: ImportChoice[] = [];
    for (const [index, selection] of Object.entries(selected)) {
      const item = Number(index);
      const price = items[item]?.needs_price ? amount(selection.price) : undefined;
      if (items[item]?.needs_price && price === undefined) {
        setValidationError(
          'Проверьте цену каждого выбранного товара. Допустимо до двух знаков после запятой.',
        );
        return;
      }
      choices.push({ item, price, category: selection.category || undefined });
    }
    void action.run(async () => {
      setSession(await client.select(session.id, session.revision, choices));
      setReview(true);
    });
  }

  function confirm() {
    if (!session) return;
    void action.run(async () => {
      setSession(await client.confirm(session.id, session.revision));
      setReview(false);
    });
  }

  return (
    <section className="panel crm-panel" aria-labelledby={heading}>
      <h3 id={heading}>Импорт товаров</h3>
      {file && (
        <p className="muted">
          Пакет {page.length} из {file.batchCount}
        </p>
      )}
      <Notice error>{action.error || validationError}</Notice>
      {!worker && <p className="muted">Фоновый импорт отключён.</p>}
      {!session && (
        <div className="button-row">
          <Button variant="outline" loading={action.busy} onClick={() => open([''])}>
            Подготовить импорт
          </Button>
        </div>
      )}
      {session?.preview && !review && (
        <form className="crm-panel" aria-labelledby={heading} onSubmit={submit}>
          {items.length > 0 ? (
            <ul className="crm-list">
              {items.map((item, index) => (
                <ImportRow
                  key={item.product.id}
                  brand={brand}
                  item={item}
                  fields={file?.fields}
                  value={selected[index]}
                  onChange={(value) => {
                    setValidationError('');
                    setSelected((previous) => {
                      const next = { ...previous };
                      if (value) next[index] = value;
                      else delete next[index];
                      return next;
                    });
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="muted">В снимке нет товаров для просмотра.</p>
          )}
          <div className="button-row">
            {file &&
              items.some(
                (item) => (item.state === 'ready' || item.state === 'warning') && !item.needs_price,
              ) && (
                <Button
                  variant="outline"
                  disabled={action.busy}
                  onClick={() => {
                    setSelected((previous) => {
                      const next = { ...previous };
                      items.forEach((item, index) => {
                        if (
                          (item.state === 'ready' || item.state === 'warning') &&
                          !item.needs_price
                        ) {
                          next[index] ??= { price: '', category: '' };
                        }
                      });
                      return next;
                    });
                  }}
                >
                  Выбрать позиции без конфликтов цены
                </Button>
              )}
            <Button
              type="submit"
              loading={action.busy}
              disabled={!worker || Object.keys(selected).length === 0}
            >
              Импортировать
            </Button>
            {page.length > 1 && (
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() => open(page.slice(0, -1))}
              >
                Предыдущая страница
              </Button>
            )}
            {next && (
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() => open([...page, next])}
              >
                Следующая страница
              </Button>
            )}
            {file && (
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() => void action.run(() => file.downloadReport(session.id))}
              >
                Скачать отчёт CSV
              </Button>
            )}
          </div>
        </form>
      )}
      {session?.selection && review && (
        <>
          <p role="status">Товаров выбрано · {session.selection.length}</p>
          <ul className="crm-list">
            {session.selection.map((choice) => {
              const item = items[choice.item];
              const price = choice.price ?? item.price;
              return (
                <li key={choice.item}>
                  <strong>{item.product.name}</strong>
                  <span>
                    {categoryName(choice.category ?? item.product.category)}
                    {price !== undefined && ` · ${rubles(price)}`}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="button-row">
            <Button loading={action.busy} disabled={!worker} onClick={confirm}>
              Подтвердить создание черновиков
            </Button>
            <Button
              variant="outline"
              disabled={action.busy}
              onClick={() => {
                action.clearError();
                setReview(false);
              }}
            >
              Изменить выбор
            </Button>
          </div>
        </>
      )}
      {session?.job && (
        <>
          <JobReport brand={brand} job={session.job} file={!!file} />
          {pollError && (
            <div className="button-row">
              <Notice error>Не удалось обновить статус импорта.</Notice>
              <Button
                variant="outline"
                onClick={() => {
                  setPollError(false);
                  retryPoll((attempt) => attempt + 1);
                }}
              >
                Обновить статус
              </Button>
            </div>
          )}
          {!active && (
            <div className="button-row">
              {file ? (
                <>
                  <Button
                    variant="outline"
                    loading={action.busy}
                    onClick={() => void action.run(() => file.downloadReport(session.id))}
                  >
                    Скачать отчёт CSV
                  </Button>
                  {page.length > 1 && (
                    <Button
                      variant="outline"
                      disabled={action.busy}
                      onClick={() => open(page.slice(0, -1))}
                    >
                      Предыдущая страница
                    </Button>
                  )}
                  {next && (
                    <Button
                      variant="outline"
                      disabled={action.busy}
                      onClick={() => open([...page, next])}
                    >
                      Следующий пакет
                    </Button>
                  )}
                </>
              ) : (
                <Button variant="outline" loading={action.busy} onClick={() => open(page)}>
                  Вернуться к предпросмотру
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
