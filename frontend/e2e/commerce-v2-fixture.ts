import type { Cart, Order } from '../src/features/buyer/types';

const price = (amount: number | string | bigint) => ({
  gross_kopecks: String(amount),
  discount_kopecks: '0',
  net_kopecks: String(amount),
});

export function quoteFixture(cart: Cart) {
  const brands: Record<string, ReturnType<typeof price>> = {};
  const items = cart.items.map(({ subtotal_kopecks, product, ...line }) => {
    if (product) {
      const previous = brands[product.brand_id];
      brands[product.brand_id] = price(
        BigInt(previous?.gross_kopecks ?? '0') + BigInt(subtotal_kopecks),
      );
    }
    return {
      ...line,
      ...price(subtotal_kopecks),
      product: product && { ...product, unit_price_kopecks: String(product.unit_price_kopecks) },
    };
  });
  return {
    ...price(cart.total_kopecks),
    items,
    brands,
    promocodes: [],
    quote_token: 'fixture-quote',
    block: '',
    currency: 'RUB',
  };
}

export function orderFixture({ total_kopecks, items: lines, ...order }: Order) {
  const brands: Record<string, ReturnType<typeof price>> = {};
  const items = lines.map(({ subtotal_kopecks, ...line }) => {
    const previous = brands[line.brand_id];
    brands[line.brand_id] = price(
      BigInt(previous?.gross_kopecks ?? '0') + BigInt(subtotal_kopecks),
    );
    return {
      ...line,
      ...price(subtotal_kopecks),
      unit_price_kopecks: String(line.unit_price_kopecks),
    };
  });
  return { ...order, ...price(total_kopecks), brands, items, currency: 'RUB' };
}
