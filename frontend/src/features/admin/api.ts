import { session } from '../../lib/client';
import { rub } from '../../lib/pricing';

export type Identity = { user_id: number; role: string; permissions: string[] };
export type Page<T> = { items: T[]; next_cursor?: string };
type Sales = {
  test_turnover_kopecks: string;
  simulated_turnover_kopecks: string;
  confirmed_test_payments: number;
  simulated_payments: number;
};
export type Summary = Sales & {
  brands: number;
  orders: number;
  manual_review_orders: number;
  trend: (Sales & { date: string; orders: number })[];
};
export type Brand = Sales & {
  id: number;
  name: string;
  status: string;
  created_at: string;
  slug: string;
  products: number;
  orders: number;
};
export type Order = {
  id: number;
  created_at: string;
  total_kopecks: string;
  status: string;
  payment_state: string;
  payment_basis: string;
  capture_verified: boolean;
  verified_at?: string;
  brand_count: number;
  brand_name?: string;
  quantity: number;
  refunded_kopecks: string;
};
type Pricing = { subtotal_kopecks: string; discount_kopecks: string; total_kopecks: string };
export type Part = Pricing & {
  id: number;
  brand_id: number;
  brand_name: string;
  items: (Pricing & {
    id: number;
    product_name: string;
    color: string;
    size: string;
    image_url?: string;
    quantity: number;
    unit_price_kopecks: string;
  })[];
};
export type Detail = Order & {
  brand_orders: Part[];
  refunds: { status: string; amount_kopecks: string; confirmed: boolean; created_at: string }[];
  events: { at: string; kind: string; brand_order_id?: number }[];
};
export const payments: Record<string, string> = {
  unpaid: 'Не оплачен',
  pending: 'Ожидает подтверждения',
  paid: 'Оплачен',
  refund_pending: 'Возврат в обработке',
  partially_refunded: 'Частичный возврат',
  refunded: 'Полный возврат',
  manual_review: 'Нужна проверка',
};
export const states: Record<string, string> = {
  unpaid: 'Резерв открыт',
  paid: 'Оформлен',
  expired: 'Резерв истёк',
  cancelled: 'Отменён',
};
export const brandStatus: Record<string, string> = {
  active: 'Опубликован',
  draft: 'Черновик',
  suspended: 'Заблокирован',
};
export const sources: Record<string, string> = {
  simulation: 'Симуляция',
  test_capture: 'Тест ЮKassa',
};
export const date = (v: string, time = false) =>
  new Date(v).toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
export const average = (total: string, count: number) =>
  count ? rub(String((BigInt(total) + BigInt(Math.floor(count / 2))) / BigInt(count))) : '—';
export const sales = (s: Sales, sim: boolean) =>
  sim
    ? { total: s.simulated_turnover_kopecks, paid: s.simulated_payments }
    : { total: s.test_turnover_kopecks, paid: s.confirmed_test_payments };
export function query(q: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(q))
    if (value !== undefined && value !== '') params.set(key, String(value));
  return params.size ? '?' + params : '';
}
export function read<T>(path: string, signal: AbortSignal) {
  return session.request<T>('/admin/' + path, { auth: true, signal });
}
export function detailID(id?: string) {
  return id && /^[1-9]\d{0,18}$/.test(id) ? id : '0';
}

export type Option = Pick<Brand, 'id' | 'name'>;
export type AdminContext = Identity & { options: Page<Option> | null; optionsFailed: boolean };
