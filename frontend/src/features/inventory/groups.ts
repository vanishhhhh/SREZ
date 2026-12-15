export type Variant = {
  id: number;
  product_id: number;
  product_name: string;
  color: string;
  size: string;
  sku: string;
  available: number;
  on_hand: number | null;
  held: number | null;
  allocated: number | null;
  version: number | null;
  reconciliation: 'unreconciled' | 'active';
  low_stock: boolean;
};

export type StockGroup = {
  product_color_id: number;
  product_id: number;
  product_name: string;
  color: string;
  size_count: number;
  available: string;
  active_count: number;
  has_zero: boolean;
  low_stock: boolean;
  revision: string;
};
export type GroupPage = {
  items: StockGroup[];
  filtered: boolean;
  next_cursor: string;
  previous_cursor: string;
};
export type SizesPage = Omit<GroupPage, 'items'> & { items: (StockGroup & { sizes: Variant[] })[] };
export function status(group: StockGroup) {
  const available = BigInt(group.available);
  const active = group.active_count;
  const availability =
    available === 0n
      ? 'Нет в наличии'
      : group.has_zero
        ? 'Не все размеры в наличии'
        : group.low_stock
          ? 'Некоторые размеры заканчиваются'
          : 'В наличии';
  const accounting =
    active === 0
      ? 'Учёт не настроен'
      : active === group.size_count
        ? 'Учёт активен'
        : 'Учёт настроен частично';
  return { available, availability, accounting };
}
