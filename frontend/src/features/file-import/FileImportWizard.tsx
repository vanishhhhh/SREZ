import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Icon, Notice, useAction } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { ProductImportPanel } from '../crm/ProductImportPanel';
import type { ImportClient, ImportSession } from '../crm/productImportTypes';
import {
  downloadImportFile,
  fileImportAPI,
  fileImportClient,
  type FileFormat,
  type FileMapping,
  type FilePreview,
  type FileSettings,
  type FileStructure,
  type ImportCell,
  type ImportLimits,
} from './api';

import '../crm/crm.css';
import './file-import.css';

const fileFields = {
  id: 'ID товара в источнике',
  name: 'Название товара',
  description: 'Описание',
  category: 'Категория',
  sku: 'SKU',
  color: 'Цвет',
  size: 'Размер',
  price: 'Цена',
  currency: 'Валюта',
};

export type ImportStart = { brand: number; format: FileFormat; limits: ImportLimits };

export function ProductAddition({
  brand,
  owner,
  onOpen,
}: {
  brand: number;
  owner: boolean;
  onOpen(importStart: ImportStart): void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const limits = useLoad(
    (signal) => (owner ? fileImportAPI.availability(brand, signal) : Promise.resolve(null)),
    [brand, owner],
  );
  const manual = `/studio/brands/${brand}/products/new`;
  if (!owner) {
    return (
      <Link className="button button--solid" to={manual}>
        <Icon name="plus" size={18} />
        Добавить товар
      </Link>
    );
  }
  return (
    <details className="product-addition" ref={menu}>
      <summary className="button button--solid">
        <Icon name="plus" size={18} />
        Добавить товар
      </summary>
      <div className="panel product-addition__options">
        <Link className="button button--outline" to={manual}>
          Создать вручную
        </Link>
        {limits.data &&
          (['xlsx', 'csv'] as const).map((format) => (
            <Button
              key={format}
              variant="outline"
              onClick={() => {
                if (!limits.data) return;
                if (menu.current) menu.current.open = false;
                onOpen({ brand, format, limits: limits.data });
              }}
            >
              Импортировать из {format === 'xlsx' ? 'Excel' : 'CSV'}
            </Button>
          ))}
        <Link className="button button--outline" to={`/studio/brands/${brand}?tab=integrations`}>
          Импортировать из CRM
        </Link>
      </div>
    </details>
  );
}

function cellText(cell?: ImportCell) {
  if (cell?.formula) return 'Формула';
  if (cell?.invalid) return 'Неподдерживаемая ячейка';
  return cell?.text ?? '';
}

function SheetSample({ structure }: { structure: FileStructure }) {
  const label = useId();
  if (!structure.rows.length) return null;
  const width = Math.max(...structure.rows.map((row) => row.cells.length));
  return (
    <div className="file-import__table" role="region" aria-labelledby={label} tabIndex={0}>
      <table>
        <caption id={label}>Первые строки таблицы</caption>
        <thead>
          <tr>
            <th scope="col">Строка</th>
            {Array.from({ length: width }, (_, index) => (
              <th scope="col" key={index}>
                {index + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {structure.rows.map((row) => (
            <tr key={row.number}>
              <th scope="row">{row.number}</th>
              {Array.from({ length: width }, (_, index) => (
                <td key={index}>
                  <span>{cellText(row.cells[index])}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type LoadedFile = { file: File; structure: FileStructure };
type Prepared = { preview: FilePreview; client: ImportClient; first: ImportSession };

export function FileImportWizard({
  brand,
  format,
  limits,
  onClose,
}: ImportStart & { onClose(): void }) {
  const label = useId();
  const fileID = useId();
  const action = useAction();
  const [loaded, setLoaded] = useState<LoadedFile>();
  const [mapped, setMapped] = useState<FileStructure>();
  const [settings, setSettings] = useState<FileSettings>({
    sheet: 0,
    header: 1,
    ...(format === 'csv' ? { encoding: 'auto', delimiter: 'auto' } : {}),
  });
  const [grouping, setGrouping] = useState('');
  const [mapping, setMapping] = useState<FileMapping>({});
  const [validationError, setValidationError] = useState('');
  const [prepared, setPrepared] = useState<Prepared>();
  const formatLabel = format === 'xlsx' ? 'Excel' : 'CSV';

  function load(file?: File) {
    if (!file || action.busy) return;
    action.clearError();
    setValidationError('');
    if (file.size > limits.max_bytes) {
      setValidationError('Выберите файл размером до 2 МБ.');
      return;
    }
    const defaults = { ...settings, sheet: 0 };
    setLoaded({ file, structure: { rows: [], suggestions: {} } });
    setSettings(defaults);
    void action.run(async () => {
      const structure = await fileImportAPI.structure(brand, format, file, {
        ...defaults,
        header: 0,
      });
      setLoaded({ file, structure });
      setSettings((value) => ({ ...value, header: structure.suggested_header ?? 1 }));
    });
  }

  function changeSettings(update: Partial<FileSettings>) {
    setSettings((value) => ({ ...value, ...update }));
    setMapped(undefined);
  }

  function mapColumns(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loaded) return;
    const file = loaded.file;
    void action.run(async () => {
      setValidationError('');
      const structure = await fileImportAPI.structure(brand, format, file, settings);
      setLoaded({ file, structure });
      if (!structure.headers?.length) {
        setValidationError('В выбранной строке заголовков нет данных.');
        return;
      }
      setMapped(structure);
      setMapping(structure.suggestions);
      setGrouping('');
    });
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loaded || !mapped) return;
    const file = loaded.file;
    const columns = Object.values(mapping);
    if (new Set(columns).size !== columns.length) {
      setValidationError('Один столбец можно сопоставить только одному полю.');
      return;
    }
    setValidationError('');
    void action.run(async () => {
      const preview = await fileImportAPI.preview(brand, format, file, settings, grouping, mapping);
      const client = fileImportClient(brand, preview.batches);
      const first = await client.preview('');
      setPrepared({ preview, client, first });
    });
  }

  return (
    <section className="panel crm-panel file-import" aria-labelledby={label}>
      <div className="panel-heading">
        <h2 id={label}>Импорт из {formatLabel}</h2>
        <Button variant="ghost" onClick={onClose}>
          Закрыть импорт
        </Button>
      </div>
      <Notice error>{action.error || validationError}</Notice>
      {!loaded && (
        <div
          className="file-import__drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            load(event.dataTransfer.files[0]);
          }}
        >
          <label htmlFor={fileID}>Перетащите файл сюда или выберите его</label>
          <input
            id={fileID}
            type="file"
            accept={format === 'xlsx' ? '.xlsx' : '.csv'}
            onChange={(event) => load(event.currentTarget.files?.[0])}
          />
        </div>
      )}
      {!prepared && (
        <>
          <div className="button-row">
            <Button
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  downloadImportFile(
                    await fileImportAPI.template(brand, format),
                    `srez-products.${format}`,
                  );
                })
              }
            >
              Скачать шаблон {formatLabel}
            </Button>
            {loaded && (
              <Button
                variant="ghost"
                disabled={action.busy}
                onClick={() => {
                  setLoaded(undefined);
                  setMapped(undefined);
                  setValidationError('');
                  action.clearError();
                }}
              >
                Выбрать другой файл
              </Button>
            )}
          </div>
          <details>
            <summary>Как заполнить таблицу</summary>
            <p>
              Укажите название товара, цену и валюту RUB. В Excel задайте для SKU текстовый формат,
              чтобы сохранить ведущие нули.
            </p>
            <p>
              Для нескольких вариантов укажите одинаковый ID товара в их строках. У каждого варианта
              укажите цвет, размер и SKU. В ячейки, которые хотите импортировать, вставляйте
              значения вместо формул.
            </p>
            <p className="muted">
              До {limits.max_bytes / 1048576} МБ, {limits.max_rows} строк, {limits.max_columns}{' '}
              столбцов и {limits.max_products} товаров. Excel может содержать до {limits.max_sheets}{' '}
              листов. За один пакет создаётся до 20 черновиков.
            </p>
          </details>
        </>
      )}
      {loaded && !prepared && (
        <>
          <form className="crm-panel" onSubmit={mapColumns} aria-label="Настройка таблицы">
            <fieldset className="crm-fields" disabled={action.busy}>
              <legend>Настройка таблицы</legend>
              <p className="muted file-import__filename">{loaded.file.name}</p>
              <div className="crm-filters">
                {format === 'xlsx' && (
                  <label>
                    Лист Excel
                    <select
                      value={settings.sheet}
                      onChange={(event) =>
                        changeSettings({
                          sheet: Number(event.target.value),
                          header: 1,
                        })
                      }
                    >
                      {(loaded.structure.sheets ?? ['Первый лист']).map((sheet, index) => (
                        <option key={index} value={index}>
                          {sheet}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {format === 'csv' && (
                  <>
                    <label>
                      Кодировка
                      <select
                        value={settings.encoding}
                        onChange={(event) => changeSettings({ encoding: event.target.value })}
                      >
                        <option value="auto">Авто {loaded.structure.encoding}</option>
                        <option value="utf-8">UTF-8</option>
                        <option value="windows-1251">Windows-1251</option>
                      </select>
                    </label>
                    <label>
                      Разделитель
                      <select
                        value={settings.delimiter}
                        onChange={(event) => changeSettings({ delimiter: event.target.value })}
                      >
                        <option value="auto">Авто {loaded.structure.delimiter}</option>
                        <option value=",">Запятая</option>
                        <option value=";">Точка с запятой</option>
                      </select>
                    </label>
                  </>
                )}
                <label>
                  Строка заголовков
                  <input
                    type="number"
                    min={1}
                    max={1048576}
                    required
                    value={settings.header || ''}
                    onChange={(event) => changeSettings({ header: Number(event.target.value) })}
                  />
                </label>
              </div>
            </fieldset>
            <div className="button-row">
              <Button type="submit" variant="outline" loading={action.busy}>
                Сопоставить столбцы
              </Button>
            </div>
          </form>
          <SheetSample structure={loaded.structure} />
        </>
      )}
      {mapped?.headers && !prepared && (
        <form className="crm-panel" onSubmit={prepare} aria-label="Сопоставление столбцов">
          <fieldset className="crm-fields" disabled={action.busy}>
            <legend>Сопоставление столбцов</legend>
            <p>Проверьте предложенные соответствия. Ненужные столбцы можно пропустить.</p>
            <label>
              Группировка вариантов
              <select
                value={grouping}
                required
                onChange={(event) => setGrouping(event.target.value)}
              >
                <option value="">Выберите способ</option>
                <option value="row">Каждая строка — отдельный товар</option>
                <option value="id">Объединять по ID товара</option>
              </select>
            </label>
            <div className="file-import__mapping">
              {Object.entries(fileFields).map(([field, title]) => {
                const required =
                  ['name', 'price', 'currency'].includes(field) ||
                  (field === 'id' && grouping === 'id');
                return (
                  <label key={field}>
                    {title}
                    {required ? ' (обязательное поле)' : ''}
                    <select
                      required={required}
                      value={mapping[field] ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setMapping((previous) => {
                          const next = { ...previous };
                          if (value === '') delete next[field];
                          else next[field] = Number(value);
                          return next;
                        });
                      }}
                    >
                      <option value="">{required ? 'Выберите столбец' : 'Пропустить'}</option>
                      {mapped.headers?.map((cell, index) => (
                        <option key={index} value={index}>
                          {index + 1}. {cellText(cell) || 'Без заголовка'}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="button-row">
            <Button type="submit" loading={action.busy}>
              Подтвердить сопоставление и проверить
            </Button>
          </div>
        </form>
      )}
      {prepared && (
        <>
          <div className="file-import__overview">
            <p>
              Товаров {prepared.preview.products} · вариантов {prepared.preview.variants}
            </p>
            <p>
              Готово {prepared.preview.ready} · с предупреждениями {prepared.preview.warnings} · с
              ошибками {prepared.preview.errors} · уже импортировано {prepared.preview.imported}
            </p>
          </div>
          <div className="button-row">
            <Button variant="ghost" onClick={() => setPrepared(undefined)}>
              Вернуться к сопоставлению
            </Button>
          </div>
          <ProductImportPanel
            brand={brand}
            client={prepared.client}
            worker
            initialSession={prepared.first}
            file={{
              batchCount: prepared.preview.batches.length,
              fields: fileFields,
              downloadReport: async () => {
                const report = await fileImportAPI.report(brand, prepared.preview.batches);
                downloadImportFile(report, 'srez-import-report.csv');
              },
            }}
          />
        </>
      )}
    </section>
  );
}
