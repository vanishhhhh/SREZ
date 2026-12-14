import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buyerAPI, readCart, readOrder, readFavorites } from './api';
import { BuyerStore } from './store';
import { ApiError } from '../../lib/http';
const cart = {
  items: [
    {
      id: 1,
      product_variant_id: 11,
      quantity: 2,
      product: {
        product_id: 1,
        brand_id: 1,
        name: 'Худи',
        preview_image_url: '',
        color: 'Чёрный',
        size: 'M',
        unit_price_kopecks: 100050,
      },
      availability: 'available' as const,
      subtotal_kopecks: 200100,
    },
  ],
  total_kopecks: 200100,
};
const order = {
  id: 4,
  status: 'unpaid' as const,
  created_at: '2026-11-17T10:00:00Z',
  cancel_before: '2026-11-17T10:15:00Z',
  cancelled_at: null,
  expired_at: null,
  total_kopecks: 200100,
  items: [
    {
      product_variant_id: 11,
      product_id: 1,
      brand_id: 1,
      product_name: 'Худи',
      color: 'Чёрный',
      size: 'M',
      quantity: 2,
      unit_price_kopecks: 100050,
      subtotal_kopecks: 200100,
    },
  ],
};
describe('buyer DTO boundaries', () => {
  it('accepts unavailable favorites and cart lines without exposing a hidden product', () => {
    expect(readFavorites([{ product_id: 4, product: null }])).toEqual([
      { product_id: 4, product: null },
    ]);
    expect(
      readCart({
        items: [
          {
            id: 1,
            product_variant_id: null,
            quantity: 2,
            product: null,
            availability: 'unavailable',
            subtotal_kopecks: 0,
          },
        ],
        total_kopecks: 0,
      }).items[0].product,
    ).toBeNull();
  });
  it('retains integer kopecks and authoritative cancellation deadlines', () => {
    expect(readCart(cart).total_kopecks).toBe(200100);
    expect(readOrder(order).cancel_before).toBe(order.cancel_before);
  });
  it.each([0, 101, 1.5, null])('rejects invalid quantity %s', (quantity) => {
    expect(() => readCart({ ...cart, items: [{ ...cart.items[0], quantity }] })).toThrow();
  });
  it('rejects unsafe money, inconsistent totals, unknown statuses and invalid deadlines', () => {
    expect(() => readCart({ ...cart, total_kopecks: 9007199254740992 })).toThrow();
    expect(() => readCart({ ...cart, total_kopecks: 1 })).toThrow();
    expect(readOrder({ ...order, status: 'paid' }).status).toBe('paid');
    expect(() => readOrder({ ...order, status: 'unknown' })).toThrow();
    expect(() => readOrder({ ...order, cancel_before: 'invalid' })).toThrow();
  });
});
describe('buyer shared state and write safety', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(buyerAPI, 'operation').mockImplementation(async (method) => ({
      key: method === 'POST' ? crypto.randomUUID() : '',
    }));
    vi.spyOn(buyerAPI, 'favorites').mockResolvedValue([]);
    vi.spyOn(buyerAPI, 'cart').mockResolvedValue(cart);
  });
  it("does not leak a previous user's delayed collection after identity changes", async () => {
    let release!: (value: []) => void;
    vi.mocked(buyerAPI.favorites).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const store = new BuyerStore();
    store.activate(1);
    store.activate(2);
    await store.refresh();
    release([]);
    await Promise.resolve();
    expect(store.snapshot().owner).toBe(2);
    expect(store.snapshot().favorites).toEqual([]);
  });
  it('updates the shared favorite collection after a successful write', async () => {
    let saved = false;
    vi.mocked(buyerAPI.favorites).mockImplementation(async () =>
      saved ? [{ product_id: 9, product: null }] : [],
    );
    vi.spyOn(buyerAPI, 'favorite').mockImplementation(async (_id, add) => {
      saved = add;
    });
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    await store.toggleFavorite(9);
    expect(store.snapshot().favorites?.[0].product_id).toBe(9);
    await store.removeFavorite(9);
    expect(store.snapshot().favorites).toEqual([]);
  });
  it('refreshes changed prices and requires a fresh confirmation before POST orders', async () => {
    const post = vi.spyOn(buyerAPI, 'checkout').mockResolvedValue(order);
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    const changed = {
      ...cart,
      items: [
        {
          ...cart.items[0],
          product: { ...cart.items[0].product, unit_price_kopecks: 200000 },
          subtotal_kopecks: 400000,
        },
      ],
      total_kopecks: 400000,
    };
    vi.mocked(buyerAPI.cart).mockResolvedValue(changed);
    await expect(store.checkout()).rejects.toThrow('цена изменилась');
    expect(post).not.toHaveBeenCalled();
    expect(store.snapshot().cart?.total_kopecks).toBe(400000);
  });
  it('blocks a second checkout while the first is in flight', async () => {
    let complete!: (value: typeof order) => void;
    const post = vi.spyOn(buyerAPI, 'checkout').mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    const first = store.checkout();
    await expect(store.checkout()).rejects.toThrow('Дождитесь');
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    complete(order);
    await first;
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('does not automatically retry an ambiguous checkout result', async () => {
    let key = '';
    vi.mocked(buyerAPI.operation).mockImplementation(async (method) => {
      if (method === 'POST') key = 'srez-op:pending';
      return { key };
    });
    const post = vi
      .spyOn(buyerAPI, 'checkout')
      .mockRejectedValue(new ApiError(0, 'network unavailable'));
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    await expect(store.checkout()).rejects.toBeInstanceOf(ApiError);
    expect(store.snapshot().checkoutUncertain).toBe(true);
    await expect(store.checkout()).rejects.toThrow('историю');
    expect(post).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, 456])(
    'does not close a newer operation when the displayed key is stale (result %s)',
    async (resultID) => {
      const operation = vi.mocked(buyerAPI.operation);
      operation.mockResolvedValue({ key: 'srez-op:new', result_id: resultID });
      const store = new BuyerStore();
      store.activate(1);
      await store.refresh();
      operation.mockClear();
      await expect(store.resolveCheckout('srez-op:old')).rejects.toThrow('Попытка изменилась');
      expect(operation.mock.calls.every(([method]) => method !== 'DELETE')).toBe(true);
      expect(store.snapshot().operation?.key).toBe('srez-op:new');
    },
  );
  it('keeps the committed order in history if the page reloads after acknowledgement', async () => {
    let acknowledged = false;
    vi.mocked(buyerAPI.operation).mockImplementation(async (method, key, resultID) => {
      if (method === 'DELETE') {
        expect(key).toBe('srez-op:committed');
        expect(resultID).toBe(order.id);
        acknowledged = true;
      }
      return acknowledged ? { key: '' } : { key: 'srez-op:committed', result_id: order.id };
    });
    vi.spyOn(buyerAPI, 'orders').mockResolvedValue([order]);
    const first = new BuyerStore();
    first.activate(1);
    await first.refresh();
    expect(await first.resolveCheckout('srez-op:committed')).toBe(order.id);
    const reloaded = new BuyerStore();
    reloaded.activate(1);
    await reloaded.refresh();
    expect(reloaded.snapshot().checkoutUncertain).toBe(false);
    expect((await buyerAPI.orders())[0].id).toBe(order.id);
  });
  it('clears private counts and uncertainty on logout', async () => {
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    store.activate(0);
    expect(store.snapshot()).toMatchObject({
      owner: 0,
      cart: null,
      favorites: null,
      checkoutUncertain: false,
    });
  });
});

import { readQuote } from './api';
import { rub } from '../../lib/pricing';
describe('V2 checkout', () => {
  const price = { gross_kopecks: '200100', discount_kopecks: '100', net_kopecks: '200000' };
  const quote = {
    ...price,
    currency: 'RUB',
    quote_token: 'confirmed',
    block: '',
    brands: { 1: price },
    promocodes: [{ ...price, id: 7, brand_id: 1, code: 'CITY', reason: '' }],
    items: [
      {
        ...cart.items[0],
        ...price,
        product: { ...cart.items[0].product, unit_price_kopecks: '100050' },
      },
    ],
  };
  it('rejects inconsistent brand sums and noncanonical money', () => {
    expect(() =>
      readQuote({ ...quote, brands: { 1: { ...price, net_kopecks: '999' } } }),
    ).toThrow();
    expect(() => readQuote({ ...quote, gross_kopecks: 200100 })).toThrow();
    expect(() => readQuote({ ...quote, net_kopecks: '0200000' })).toThrow();
    expect(rub('9223372036854775807').replace(/\s/g, '')).toBe('92233720368547758,07₽');
  });
  it('requires explicit reconfirmation after expiry and uses the new token and key', async () => {
    vi.restoreAllMocks();
    vi.spyOn(buyerAPI, 'operation').mockImplementation(async (method) => ({
      key: method === 'POST' ? crypto.randomUUID() : '',
    }));
    vi.spyOn(buyerAPI, 'favorites').mockResolvedValue([]);
    const get = vi.spyOn(buyerAPI, 'cart').mockResolvedValue(readQuote(quote));
    const next = { ...quote, quote_token: 'renewed' };
    const post = vi
      .spyOn(buyerAPI, 'checkout')
      .mockImplementationOnce(async () => {
        get.mockResolvedValue(readQuote(next));
        throw new ApiError(409, 'quote_changed', undefined, next);
      })
      .mockResolvedValue(order);
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    await expect(store.checkout()).rejects.toThrow('Расчёт обновлён');
    expect(post).toHaveBeenCalledTimes(1);
    await store.checkout();
    expect(post.mock.calls.map((c) => c[1].quote_token)).toEqual(['confirmed', 'renewed']);
    expect(post.mock.calls[0][0]).not.toBe(post.mock.calls[1][0]);
  });
  it('keeps inapplicable codes visible and blocks submission', async () => {
    vi.restoreAllMocks();
    vi.spyOn(buyerAPI, 'operation').mockImplementation(async (method) => ({
      key: method === 'POST' ? crypto.randomUUID() : '',
    }));
    vi.spyOn(buyerAPI, 'favorites').mockResolvedValue([]);
    const unavailable = readQuote({
      ...quote,
      block: 'promocode_unavailable',
      promocodes: [
        {
          ...quote.promocodes[0],
          reason: 'minimum_not_met',
          discount_kopecks: '0',
          net_kopecks: '200100',
        },
      ],
    });
    vi.spyOn(buyerAPI, 'cart').mockResolvedValue(unavailable);
    const post = vi.spyOn(buyerAPI, 'checkout');
    const store = new BuyerStore();
    store.activate(1);
    await store.refresh();
    await expect(store.checkout()).rejects.toThrow('условия');
    expect(store.snapshot().cart?.promocodes?.[0].reason).toBe('minimum_not_met');
    expect(post).not.toHaveBeenCalled();
  });
});
