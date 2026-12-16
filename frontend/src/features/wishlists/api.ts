import { session } from '../../lib/client';
import { ApiError } from '../../lib/http';
import { readProductCard } from '../../lib/public-data';
import type { ProductCard } from '../../lib/types';

export type WishlistSummary = {
  preview_urls?: string[];
  id: number;
  title: string;
  description: string;
  visibility: 'private' | 'public';
  item_count: number;
  created_at: string;
  updated_at: string;
};
export type WishlistVariant = { id: number; color: string; size: string; stock: number };
export type WishlistItem = {
  id: number;
  product_id: number;
  product_variant_id: number | null;
  position: number;
  product: ProductCard | null;
  variant: WishlistVariant | null;
};
export type Wishlist = WishlistSummary & { share_path: string | null; items: WishlistItem[] };
type Reservation = 'available' | 'reserved' | 'mine';
export type SharedWishlistItem = Omit<WishlistItem, 'product'> & {
  product: ProductCard;
  reservation?: Reservation;
};
export type SharedWishlist = {
  owner_name: string;
  is_owner: boolean;
  item_count: number;
  title: string;
  description: string;
  updated_at: string;
  items: SharedWishlistItem[];
};
export const wishlistLimits = { lists: 20, items: 200, title: 100, description: 2000 };
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const date = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
function ensure(value: unknown): asserts value {
  if (!value) throw new ApiError(502, 'invalid response');
}
export function readWishlistSummary(value: unknown): WishlistSummary {
  ensure(
    obj(value) &&
      int(value.id, 1) &&
      typeof value.title === 'string' &&
      typeof value.description === 'string' &&
      ['private', 'public'].includes(String(value.visibility)) &&
      int(value.item_count) &&
      value.item_count <= 200 &&
      (value.preview_urls === undefined ||
        (Array.isArray(value.preview_urls) &&
          value.preview_urls.length <= Math.min(value.item_count, 4) &&
          value.preview_urls.every(
            (url) => typeof url === 'string' && /^\/media\/assets\/[1-9]\d*\/content$/.test(url),
          ))) &&
      date(value.created_at) &&
      date(value.updated_at),
  );
  return value as unknown as WishlistSummary;
}
function items(value: unknown): WishlistItem[] {
  ensure(Array.isArray(value) && value.length <= 200);
  const ids = new Set<number>(),
    products = new Set<number>();
  return value.map((row, index) => {
    ensure(
      obj(row) &&
        int(row.id, 1) &&
        int(row.product_id, 1) &&
        row.position === index &&
        (row.product_variant_id === null || int(row.product_variant_id, 1)) &&
        !ids.has(row.id) &&
        !products.has(row.product_id),
    );
    ids.add(row.id);
    products.add(row.product_id);
    if (row.product !== null) ensure(readProductCard(row.product).id === row.product_id);
    if (row.variant !== null)
      ensure(
        obj(row.variant) &&
          row.product !== null &&
          row.variant.id === row.product_variant_id &&
          int(row.variant.id, 1) &&
          int(row.variant.stock) &&
          typeof row.variant.color === 'string' &&
          typeof row.variant.size === 'string',
      );
    return row as unknown as WishlistItem;
  });
}
export function readWishlist(value: unknown): Wishlist {
  const summary = readWishlistSummary(value);
  ensure(obj(value));
  const rows = items(value.items);
  ensure(
    rows.length === summary.item_count &&
      (summary.visibility === 'private'
        ? value.share_path === null
        : typeof value.share_path === 'string' &&
          /^\/w\/[A-Za-z0-9_-]{43}$/.test(value.share_path)),
  );
  return { ...summary, items: rows, share_path: value.share_path as string | null };
}
export function readSharedWishlist(value: unknown): SharedWishlist {
  ensure(
    obj(value) &&
      typeof value.title === 'string' &&
      typeof value.description === 'string' &&
      typeof value.owner_name === 'string' &&
      typeof value.is_owner === 'boolean' &&
      int(value.item_count) &&
      date(value.updated_at),
  );
  const rows = items(value.items);
  ensure(rows.length === value.item_count);
  const sharedItems = rows.map((row): SharedWishlistItem => {
    const { reservation } = row as WishlistItem & { reservation?: unknown };
    ensure(row.product !== null);
    ensure(
      value.is_owner
        ? reservation === undefined
        : reservation === 'available' || reservation === 'reserved' || reservation === 'mine',
    );
    const { id, product_id, product_variant_id, position, product, variant } = row;
    const item = { id, product_id, product_variant_id, position, product, variant };
    if (reservation === 'available' || reservation === 'reserved' || reservation === 'mine')
      return { ...item, reservation };
    return item;
  });
  return {
    owner_name: value.owner_name,
    is_owner: value.is_owner,
    item_count: value.item_count,
    title: value.title,
    description: value.description,
    updated_at: value.updated_at as string,
    items: sharedItems,
  };
}
const sharedPath = (token: string) => '/wishlists/shared/' + encodeURIComponent(token);
const root = (id: number | string) => '/wishlists/' + encodeURIComponent(id);
const write = (method: string, path: string, body?: unknown) =>
  session.request<unknown>(path, { method, auth: true, body });
export const wishlistAPI = {
  async list(signal?: AbortSignal) {
    const value = await session.request<unknown>('/wishlists', { auth: true, signal });
    ensure(Array.isArray(value) && value.length <= 20);
    return value.map(readWishlistSummary);
  },
  get: (id: string | number, signal?: AbortSignal) =>
    session.request<unknown>(root(id), { auth: true, signal }).then(readWishlist),
  shared: (token: string, auth: boolean, signal?: AbortSignal) =>
    session.request<unknown>(sharedPath(token), { auth, signal }).then(readSharedWishlist),
  setReservation: (token: string, item: SharedWishlistItem, reserve: boolean) =>
    write(
      reserve ? 'PUT' : 'DELETE',
      sharedPath(token) + '/items/' + item.id + '/reservation',
      reserve ? { product_variant_id: item.product_variant_id } : undefined,
    ),
  create: (title: string, description: string) =>
    write('POST', '/wishlists', { title: title.trim(), description: description.trim() }).then(
      readWishlist,
    ),
  update: (id: number, title: string, description: string) =>
    write('PATCH', root(id), { title: title.trim(), description: description.trim() }).then(
      readWishlist,
    ),
  remove: (id: number) => write('DELETE', root(id)),
  add: (id: number, product_id: number, product_variant_id: number | null) =>
    write('POST', root(id) + '/items', { product_id, product_variant_id }).then(readWishlist),
  variant: (id: number, item: number, product_variant_id: number | null) =>
    write('PATCH', root(id) + '/items/' + item, { product_variant_id }).then(readWishlist),
  removeItem: (id: number, item: number) =>
    write('DELETE', root(id) + '/items/' + item).then(readWishlist),
  reorder: (id: number, item_ids: number[]) =>
    write('POST', root(id) + '/items/reorder', { item_ids }).then(readWishlist),
  share: (id: number) => write('POST', root(id) + '/share', {}).then(readWishlist),
  unshare: (id: number) => write('DELETE', root(id) + '/share').then(readWishlist),
};
