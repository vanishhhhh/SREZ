import type { ImportClient, ImportSession } from '../crm/productImportTypes';
import { session } from '../../lib/client';
import { ApiError, type RequestOptions } from '../../lib/http';

export type FileFormat = 'csv' | 'xlsx';
export type ImportLimits = {
  max_bytes: number;
  max_rows: number;
  max_columns: number;
  max_products: number;
  max_sheets: number;
};
export type FileSettings = {
  sheet: number;
  header: number;
  encoding?: string;
  delimiter?: string;
};
export type FileMapping = Record<string, number>;
export type ImportCell = { text: string; formula?: boolean; invalid?: boolean };
export type FileStructure = {
  sheets?: string[];
  encoding?: string;
  delimiter?: string;
  rows: { number: number; cells: ImportCell[] }[];
  headers?: ImportCell[];
  suggestions: FileMapping;
  suggested_header?: number;
};
export type FilePreview = {
  batches: number[];
  products: number;
  variants: number;
  ready: number;
  warnings: number;
  errors: number;
  imported: number;
};

const messages: Record<string, string> = {
  file_import_format:
    'Файл не читается. Проверьте формат и кодировку. XLSX с макросами или внешними ссылками не поддерживается.',
  file_import_limit: 'Таблица превышает один из лимитов. Проверьте ограничения и разделите файл.',
  file_import_options: 'Проверьте лист, строку заголовков, обязательные столбцы и группировку.',
  file_import_timeout:
    'Чтение заняло слишком много времени. Разделите таблицу и повторите загрузку.',
  operation_forbidden: 'Импорт доступен владельцу бренда.',
  rate_limited: 'Достигнут лимит загрузок или открытых предпросмотров. Повторите позже.',
  state_conflict:
    'Операция недоступна. Дождитесь окончания другого импорта или обновите предпросмотр.',
};

function request<T>(brand: number, path: string, options: RequestOptions = {}) {
  return session
    .request<T>(`/workspace/brands/${brand}/file-imports${path}`, { ...options, auth: true })
    .catch((error: unknown) => {
      if (error instanceof ApiError && Object.hasOwn(messages, error.code)) {
        error.message = messages[error.code];
      }
      throw error;
    });
}

function upload<T>(
  brand: number,
  route: 'structure' | 'previews',
  format: FileFormat,
  file: File,
  settings: FileSettings & { grouping?: string; mapping?: FileMapping },
) {
  return request<T>(brand, `/${route}/${format}`, {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Import-Options': JSON.stringify(settings),
    },
  });
}

export const fileImportAPI = {
  availability: async (brand: number, signal: AbortSignal) => {
    try {
      return await request<ImportLimits>(brand, '', { signal });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
  template: (brand: number, format: FileFormat) =>
    request<Blob>(brand, `/templates/${format}`, { responseType: 'blob' }),
  structure: (brand: number, format: FileFormat, file: File, settings: FileSettings) =>
    upload<FileStructure>(brand, 'structure', format, file, settings),
  preview: (
    brand: number,
    format: FileFormat,
    file: File,
    settings: FileSettings,
    grouping: string,
    mapping: FileMapping,
  ) => upload<FilePreview>(brand, 'previews', format, file, { ...settings, grouping, mapping }),
  report: (brand: number, batches: number[]) =>
    request<Blob>(brand, `/report?batches=${batches.join(',')}`, { responseType: 'blob' }),
};

export function fileImportClient(brand: number, batches: number[]): ImportClient {
  return {
    preview(after) {
      const id = batches[Number(after || '0')];
      return request<ImportSession>(brand, `/sessions/${id}`);
    },
    session(id, signal) {
      return request<ImportSession>(brand, `/sessions/${id}`, { signal });
    },
    select(id, revision, items) {
      return request<ImportSession>(brand, `/sessions/${id}/selection`, {
        method: 'PUT',
        body: { revision, items },
      });
    },
    confirm(id, revision) {
      return request<ImportSession>(brand, `/sessions/${id}/confirm`, {
        method: 'POST',
        body: { revision },
      });
    },
  };
}

export function downloadImportFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
