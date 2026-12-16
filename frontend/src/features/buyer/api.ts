import { promoOperation } from '../../lib/promo-operation';
import type { DeliveryInput } from './DeliveryFields';
import { session } from '../../lib/client';
import { ApiError } from '../../lib/http';
import { readProductCard } from '../../lib/public-data';
import type { Cart, Favorite, Order, OrderPayment } from './types';
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const quantity = (v: unknown) => num(v, 1) && v <= 100;
const text = (v: unknown) => typeof v === 'string';
const date = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
function ensure(v: unknown): asserts v {
  if (!v) throw new ApiError(502, 'invalid response');
}
export function readFavorites(v: unknown): Favorite[] {
  ensure(Array.isArray(v));
  return v.map((f) => {
    ensure(obj(f) && num(f.product_id, 1));
    if (f.product !== null) {
      const card = readProductCard(f.product);
      ensure(card.id === f.product_id);
    }
    return f as unknown as Favorite;
  });
}
export function readCart(v: unknown): Cart {
  ensure(obj(v) && Array.isArray(v.items) && num(v.total_kopecks));
  let total = 0;
  for (const line of v.items) {
    ensure(
      obj(line) &&
        num(line.id, 1) &&
        quantity(line.quantity) &&
        num(line.subtotal_kopecks) &&
        ['available', 'insufficient_stock', 'unavailable'].includes(String(line.availability)) &&
        (line.product_variant_id === null || num(line.product_variant_id, 1)),
    );
    if (line.availability === 'unavailable') {
      ensure(line.product === null && line.subtotal_kopecks === 0);
    } else {
      const p = line.product;
      ensure(
        obj(p) &&
          num(p.product_id, 1) &&
          num(p.brand_id, 1) &&
          num(p.unit_price_kopecks) &&
          ['name', 'preview_image_url', 'color', 'size'].every((k) => text(p[k])) &&
          num(line.product_variant_id, 1),
      );
      ensure(
        line.subtotal_kopecks ===
          (line.availability === 'available'
            ? p.unit_price_kopecks * (line.quantity as number)
            : 0),
      );
    }
    total += line.subtotal_kopecks as number;
    ensure(num(total));
  }
  ensure(total === v.total_kopecks);
  return v as unknown as Cart;
}
export function readOrder(v: unknown): Order {
  ensure(
    obj(v) &&
      num(v.id, 1) &&
      ['unpaid', 'cancelled', 'expired', 'paid'].includes(String(v.status)) &&
      num(v.total_kopecks) &&
      date(v.created_at) &&
      date(v.cancel_before) &&
      Date.parse(v.cancel_before as string) > Date.parse(v.created_at as string) &&
      Array.isArray(v.items) &&
      v.items.length > 0,
  );
  ensure(
    (v.cancelled_at === null || date(v.cancelled_at)) &&
      (v.expired_at === null || date(v.expired_at)),
  );
  let total = 0;
  for (const line of v.items) {
    ensure(
      obj(line) &&
        ['product_variant_id', 'product_id', 'brand_id'].every((k) => num(line[k], 1)) &&
        ['product_name', 'color', 'size'].every((k) => text(line[k])) &&
        quantity(line.quantity) &&
        num(line.unit_price_kopecks) &&
        num(line.subtotal_kopecks) &&
        line.subtotal_kopecks === line.unit_price_kopecks * (line.quantity as number),
    );
    total += line.subtotal_kopecks as number;
    ensure(num(total));
  }
  ensure(total === v.total_kopecks);
  return v as unknown as Order;
}
export function readPayment(v: unknown): OrderPayment {
  ensure(
    obj(v) &&
      typeof v.enabled === 'boolean' &&
      typeof v.test === 'boolean' &&
      typeof v.can_pay === 'boolean' &&
      typeof v.status === 'string' &&
      typeof v.refund_pending === 'boolean' &&
      typeof v.refund_failed === 'boolean' &&
      num(v.refunded_kopecks),
  );
  ensure(!v.enabled || v.test);
  if (v.confirmation_url !== undefined) {
    ensure(typeof v.confirmation_url === 'string');
    let url: URL;
    try {
      url = new URL(v.confirmation_url);
    } catch {
      throw new ApiError(502, 'invalid response');
    }
    ensure(
      url.protocol === 'https:' &&
        !url.port &&
        !url.username &&
        !url.password &&
        ['yoomoney.ru', 'yookassa.ru', 'checkout.yookassa.ru'].includes(url.hostname),
    );
  }
  return v as unknown as OrderPayment;
}
const get = <T>(path: string, read: (v: unknown) => T, signal?: AbortSignal) =>
  session.request<unknown>(path, { auth: true, signal }).then(read);
const write = <T>(path: string, method: string, body: unknown, read: (v: unknown) => T) =>
  session.request<unknown>(path, { auth: true, method, body }).then(read);
export const buyerAPI = {
  operation: (method?: 'GET' | 'POST' | 'DELETE', key?: string, resultID?: number) =>
    promoOperation('/v2/checkout-operation', method, key, resultID),
  payment: (id: number, signal?: AbortSignal) =>
    get('/orders/' + id + '/payment', readPayment, signal),
  pay: (id: number) => write('/orders/' + id + '/payment', 'POST', {}, readPayment),
  favorites: (signal?: AbortSignal) => get('/favorites', readFavorites, signal),
  favorite: (id: number, add: boolean) =>
    session.request<void>(`/favorites/${id}`, { method: add ? 'POST' : 'DELETE', auth: true }),
  cart: (signal?: AbortSignal) => get('/v2/cart', readQuote, signal),
  apply: (code: string, replace_promocode_id?: number) =>
    write('/v2/cart/promocodes', 'PUT', { code, replace_promocode_id }, readQuote),
  removeCode: (brand: number) =>
    write('/v2/cart/promocodes/' + brand, 'DELETE', undefined, readQuote),
  addCart: (product_variant_id: number, quantity: number) =>
    write('/v2/cart/items', 'POST', { product_variant_id, quantity }, readQuote),
  setQuantity: (id: number, quantity: number) =>
    write('/v2/cart/items/' + id, 'PATCH', { quantity }, readQuote),
  removeCart: (id: number) => write('/v2/cart/items/' + id, 'DELETE', undefined, readQuote),
  checkout: (key: string, body: { delivery?: DeliveryInput; quote_token: string }) =>
    session
      .request('/v2/orders', {
        auth: true,
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body,
      })
      .then(snapshot),
  orders: (signal?: AbortSignal) =>
    get(
      '/v2/orders',
      (v) => {
        ensure(Array.isArray(v));
        return v.map(snapshot);
      },
      signal,
    ),
  order: (id: string, signal?: AbortSignal) =>
    get('/v2/orders/' + encodeURIComponent(id), snapshot, signal),
  cancel: (id: number) => write(`/v2/orders/${id}/cancel`, 'POST', {}, snapshot),
};
export const cartFingerprint = (cart: Cart) => JSON.stringify({ ...cart, quote_token: undefined });
import { validPrice, decimal } from '../../lib/pricing';
function readV2(v: unknown, cart: boolean) {
  ensure(
    obj(v) && validPrice(v) && v.currency === 'RUB' && Array.isArray(v.items) && obj(v.brands),
  );
  const sums = new Map<number, bigint[]>();
  let gross = 0n,
    discount = 0n;
  for (const l of v.items) {
    ensure(obj(l) && validPrice(l) && quantity(l.quantity));
    const p = cart ? l.product : l;
    if (cart) {
      ensure(
        num(l.id, 1) &&
          ['available', 'insufficient_stock', 'unavailable'].includes(String(l.availability)) &&
          (l.product_variant_id === null || num(l.product_variant_id, 1)),
      );
      if (l.availability === 'unavailable') {
        ensure(p === null && l.gross_kopecks === '0');
        continue;
      }
    }
    ensure(
      obj(p) &&
        num(l.product_variant_id, 1) &&
        num(p.product_id, 1) &&
        num(p.brand_id, 1) &&
        decimal(p.unit_price_kopecks) &&
        text(p.color) &&
        text(p.size) &&
        (cart
          ? text(p.name) && text(p.preview_image_url)
          : text(p.product_name) &&
            (p.image_url === undefined ||
              (text(p.image_url) && /^\/media\/assets\/[1-9]\d*\/content$/.test(p.image_url)))),
    );
    const g = BigInt(l.gross_kopecks),
      d = BigInt(l.discount_kopecks);
    ensure(
      g ===
        (cart && l.availability !== 'available'
          ? 0n
          : BigInt(p.unit_price_kopecks) * BigInt(l.quantity as number)),
    );
    gross += g;
    discount += d;
    const sum = sums.get(p.brand_id) || [0n, 0n];
    sums.set(p.brand_id, [sum[0] + g, sum[1] + d]);
  }
  ensure(
    gross === BigInt(v.gross_kopecks) &&
      discount === BigInt(v.discount_kopecks) &&
      Object.keys(v.brands).length === sums.size,
  );
  for (const [id, [g, d]] of sums) {
    const b = v.brands[id];
    ensure(
      validPrice(b) &&
        BigInt(b.gross_kopecks) === g &&
        BigInt(b.discount_kopecks) === d &&
        (b.code === undefined || text(b.code)) &&
        (b.name === undefined || text(b.name)),
    );
  }
  if (cart) {
    ensure(
      text(v.quote_token) &&
        text(v.block) &&
        Array.isArray(v.promocodes) &&
        v.promocodes.every(
          (p) =>
            validPrice(p) &&
            obj(p) &&
            num(p.id, 1) &&
            num(p.brand_id, 1) &&
            text(p.code) &&
            text(p.reason) &&
            (p.brand_name === undefined || text(p.brand_name)),
        ),
    );
  } else {
    ensure(
      num(v.id, 1) &&
        ['unpaid', 'cancelled', 'expired', 'paid'].includes(String(v.status)) &&
        v.items.length &&
        date(v.created_at) &&
        date(v.cancel_before) &&
        Date.parse(String(v.cancel_before)) > Date.parse(String(v.created_at)) &&
        (v.cancelled_at === null || date(v.cancelled_at)) &&
        (v.expired_at === null || date(v.expired_at)),
    );
  }
  return {
    ...v,
    total_kopecks: v.net_kopecks,
    items: v.items.map((l) => ({ ...l, subtotal_kopecks: l.net_kopecks })),
  };
}
export const readQuote = (v: unknown) => readV2(v, true) as unknown as Cart;
const snapshot = (v: unknown) => readV2(v, false) as unknown as Order;
