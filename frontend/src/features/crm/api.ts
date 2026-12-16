import { session } from '../../lib/client';
import { ApiError, type RequestOptions } from '../../lib/http';

import type { ImportClient, ImportSession } from './productImportTypes';

export type CRMSettings = {
  store_ids: string[];
  price_type_id: string;
  currency_id: string;
  currency: 'RUB';
};
type CRMCapabilities = {
  check: boolean;
  discovery: boolean;
  catalog: boolean;
  import: boolean;
  deals: boolean;
};

export type CRMConnection = {
  simulations?: { order: number; deal: number; state: string; reason: string; next: string }[];
  capabilities?: CRMCapabilities;
  id: number;
  state: 'active' | 'disabled' | 'revoked';
  last_checked_at: string;
  last_synced_at: string | null;
  last_product_count: number | null;
  diagnostic: string;
} & (
  | { provider: 'moysklad'; settings: CRMSettings }
  | { provider: 'bitrix24'; settings?: { portal?: PortalSettings } }
);

export function hasCatalog(
  connection: CRMConnection,
): connection is CRMConnection & { provider: 'moysklad' } {
  // Before CRM-06 the server only returned MoySklad and omitted capabilities.
  return connection.provider === 'moysklad' && (connection.capabilities?.catalog ?? true);
}

export function providerName(provider: CRMConnection['provider']) {
  if (provider === 'moysklad') return 'МойСклад';
  if (provider === 'bitrix24') return 'Битрикс24';
  return 'CRM';
}

export type CRMJob = {
  id: number;
  state: 'pending' | 'running' | 'retrying' | 'succeeded' | 'failed' | 'cancelled';
  attempts: number;
  max_attempts: number;
  created_at: string;
  available_at: string;
  finished_at: string | null;
  diagnostic?: string;
};
export type CRMSnapshot = {
  id: number;
  job_id: number;
  started_at: string;
  finished_at: string;
  product_count: number;
  offer_count: number;
};
type Option = { id: string; name: string };
export type CRMOptions = { stores: Option[]; price_types: Option[]; rub_currency_ids: string[] };
export type CRMItem = {
  id: string;
  product_id: string;
  kind: 'variant' | 'standalone';
  product_name: string;
  name: string;
  sku: string;
  size: string;
  color: string;
  archived: boolean;
  price_minor: string | null;
  price_state: string;
  observed_at: string;
};
export type CRMStock = {
  offer_id: string;
  store_id: string;
  store_name?: string;
  quantity_kind: 'free_stock';
  quantity: string | null;
  state: string;
};
export type CRMPage = { items: CRMItem[]; stock: CRMStock[]; currency: 'RUB'; next_page: boolean };

const diagnostics: Readonly<Record<string, string>> = {
  account_mismatch: 'Токен относится к другому аккаунту МойСклад.',
  cancelled: 'Синхронизация отменена.',
  credential_unavailable: 'Токен недоступен. Проверьте подключение.',
  invalid_config: 'Проверьте выбранные склады, тип цены и валюту.',
  invalid_credentials: 'МойСклад отклонил токен. Проверьте его или создайте новый.',
  invalid_crm_request: 'Проверьте введённые данные.',
  invalid_response: 'МойСклад вернул неполные или неожиданные данные.',
  lease_expired: 'Обработка прервалась. Проверьте состояние задания.',
  operation_forbidden: 'Эта операция доступна владельцу бренда.',
  pagination_inconsistency:
    'Данные МойСклад изменились во время чтения. Запустите синхронизацию ещё раз.',
  permission_denied: 'У токена недостаточно прав для чтения данных.',
  provider_unavailable: 'МойСклад временно недоступен.',
  rate_limited: 'Достигнут лимит запросов. Подождите и повторите.',
  request_rejected: 'МойСклад отклонил запрос. Проверьте настройки подключения.',
  request_timeout: 'МойСклад не ответил вовремя.',
  resource_limit_exceeded: 'Объём данных превысил лимит синхронизации.',
  resource_not_found: 'Запись недоступна. Обновите список.',
  state_conflict: 'Операция недоступна в текущем состоянии. Обновите данные.',
  storage_unavailable: 'Не удалось сохранить результат синхронизации.',
  unsupported_currency: 'Для предпросмотра нужна цена в рублях.',
  worker_disabled: 'Синхронизация отключена для этого окружения.',
};

export function crmDiagnostic(code?: string, provider: CRMConnection['provider'] = 'moysklad') {
  if (provider !== 'moysklad') {
    if (!code || ['ok', 'disabled', 'revoked'].includes(code)) return;
    if (code === 'account_mismatch')
      return 'Проверьте, что доступ относится к сохранённому порталу.';
    if (code === 'permission_denied') return 'Недостаточно прав на портале.';
    return 'Проверьте подключение к ' + providerName(provider) + '.';
  }
  return code && Object.hasOwn(diagnostics, code) ? diagnostics[code] : undefined;
}

function request<T>(brand: number, path: string, options: RequestOptions = {}) {
  return session
    .request<T>(`/workspace/brands/${brand}/crm${path}`, { ...options, auth: true })
    .catch((error: unknown) => {
      if (error instanceof ApiError) {
        const message = crmDiagnostic(error.code);
        if (message) error.message = message;
      }
      throw error;
    });
}

const connections = '/connections';
const path = (id: number) => `${connections}/${id}`;
const beforeQuery = (before: number) => (before > 0 ? `?before=${before}` : '');

function checkedOptions(options: CRMOptions) {
  if (!options?.stores?.length || !options.price_types?.length || !options.rub_currency_ids?.length)
    throw new Error('МойСклад вернул неполные настройки. Повторите проверку.');
  return options;
}

export type PortalSettings = {
  category_id: number;
  stage_id: string;
  key_field: string;
  responsible_id: number;
};
export type PortalOptions = {
  funnels: { id: number; name: string; stages: { id: string; name: string }[] }[];
  fields: string[];
};
export const crmAPI = {
  portalOptions: (brand: number, token: string) =>
    request<PortalOptions>(brand, '/discovery', {
      method: 'POST',
      body: { provider: 'bitrix24', token },
    }),
  portalCreate: (brand: number, token: string, portal: PortalSettings) =>
    request<CRMConnection>(brand, connections, {
      method: 'POST',
      body: { provider: 'bitrix24', token, settings: { portal } },
    }),
  resume: (brand: number, id: number) =>
    request<CRMConnection>(brand, path(id) + '/resume', { method: 'POST' }),
  connections: (brand: number, signal: AbortSignal, after = 0) =>
    request<{
      connections: CRMConnection[];
      worker_enabled: boolean;
      bitrix24_simulator?: boolean;
    }>(brand, connections + (after ? '?after=' + after : ''), {
      signal,
    }),
  connection: (brand: number, id: number, signal: AbortSignal) =>
    request<CRMConnection>(brand, path(id), { signal }),
  discover: (brand: number, token: string) =>
    request<CRMOptions>(brand, '/discovery', {
      method: 'POST',
      body: { provider: 'moysklad', token },
    }).then(checkedOptions),
  options: (brand: number, id: number) =>
    request<CRMOptions>(brand, `${path(id)}/options`).then(checkedOptions),
  create: (brand: number, token: string, settings: CRMSettings) =>
    request<CRMConnection>(brand, connections, {
      method: 'POST',
      body: { provider: 'moysklad', token, settings },
    }),
  settings: (brand: number, id: number, settings: CRMSettings) =>
    request<CRMConnection>(brand, `${path(id)}/settings`, { method: 'PUT', body: settings }),
  check: (brand: number, id: number) =>
    request<CRMConnection>(brand, `${path(id)}/check`, { method: 'POST' }),
  replace: (brand: number, id: number, token: string) =>
    request<CRMConnection>(brand, `${path(id)}/credentials`, { method: 'PUT', body: { token } }),
  disconnect: (brand: number, id: number, revoke: boolean) =>
    request<CRMConnection>(brand, `${path(id)}/${revoke ? 'credentials' : 'disable'}`, {
      method: revoke ? 'DELETE' : 'POST',
    }),
  start: (brand: number, id: number, key: string) =>
    request<CRMJob>(brand, `${path(id)}/jobs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    }),
  jobs: (brand: number, id: number, before: number, signal: AbortSignal) =>
    request<{ jobs: CRMJob[] }>(brand, `${path(id)}/jobs${beforeQuery(before)}`, { signal }),
  cancel: (brand: number, id: number, job: number) =>
    request<CRMJob>(brand, `${path(id)}/jobs/${job}/cancel`, { method: 'POST' }),
  snapshots: (brand: number, id: number, before: number, signal: AbortSignal) =>
    request<{ snapshots: CRMSnapshot[] }>(brand, `${path(id)}/snapshots${beforeQuery(before)}`, {
      signal,
    }),
  assortment: (
    brand: number,
    id: number,
    snapshot: number,
    params: URLSearchParams,
    signal: AbortSignal,
  ) =>
    request<CRMPage>(brand, `${path(id)}/snapshots/${snapshot}/assortment?${params}`, { signal }),
};

export function createCRMImportClient(brand: number, id: number, snapshot: number): ImportClient {
  const imports = `${path(id)}/snapshots/${snapshot}/imports`;
  return {
    preview: (after) => request<ImportSession>(brand, imports, { method: 'POST', body: { after } }),
    session: (session, signal) =>
      request<ImportSession>(brand, `${imports}/${session}`, { signal }),
    select: (session, revision, items) =>
      request<ImportSession>(brand, `${imports}/${session}/selection`, {
        method: 'PUT',
        body: { revision, items },
      }),
    confirm: (session, revision) =>
      request<ImportSession>(brand, `${imports}/${session}/confirm`, {
        method: 'POST',
        body: { revision },
      }),
  };
}
