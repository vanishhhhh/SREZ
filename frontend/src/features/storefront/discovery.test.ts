import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { observeCards } from './discovery';

const { send, state } = vi.hoisted(() => ({
  send: vi.fn(),
  state: { scope: 'guest' as string | undefined, listeners: new Set<() => void>() },
}));
vi.mock('../../lib/client', () => ({
  session: {
    subscribe: (fn: () => void) => {
      state.listeners.add(fn);
      return () => state.listeners.delete(fn);
    },
    discoveryScope: () => state.scope,
    sendDiscovery: send,
  },
}));
let deliver: (ratio: number) => void;
let stop: () => void;
let focus = true;
beforeEach(() => {
  vi.useFakeTimers();
  const { window } = parseHTML(
    '<html><body><main><article class="product-tile"><a class="product-tile__link"></a></article></main></body></html>',
  );
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('Element', window.Element);
  state.scope = 'guest';
  send.mockReset();
  focus = true;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.hasFocus = () => focus;
  const grid = document.querySelector('main')!;
  const target = grid.querySelector('article')!;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: IntersectionObserverCallback) {
        deliver = (ratio) =>
          cb(
            [
              {
                target,
                time: performance.now(),
                rootBounds: null,
                intersectionRect: target.getBoundingClientRect(),
                boundingClientRect: target.getBoundingClientRect(),
                intersectionRatio: ratio,
                isIntersecting: true,
              },
            ],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
  stop = observeCards(grid, [
    {
      product_id: 8,
      position: 13,
      request_id: 'a'.repeat(32),
      source: 'catalog',
      sort: 'recommended',
    },
  ]);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
test('only uninterrupted focused exposure counts, once', async () => {
  deliver(0.49);
  await vi.advanceTimersByTimeAsync(1500);
  deliver(0.5);
  await vi.advanceTimersByTimeAsync(999);
  deliver(0);
  await vi.advanceTimersByTimeAsync(500);
  deliver(0.8);
  await vi.advanceTimersByTimeAsync(900);
  focus = false;
  window.dispatchEvent(new window.Event('blur'));
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).not.toHaveBeenCalled();
  focus = true;
  deliver(0.5);
  await vi.advanceTimersByTimeAsync(1301);
  deliver(0.8);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject([{ event_type: 'product_impression', position: 13 }]);
});
test('cleanup cancels timers', async () => {
  deliver(1);
  stop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).not.toHaveBeenCalled();
});
test('bounded batches without retries on failure', async () => {
  send.mockRejectedValue(new Error('unavailable'));
  for (let i = 0; i < 100; i++) document.querySelector('a')!.click();
  await vi.advanceTimersByTimeAsync(60000);
  expect(send.mock.calls.map(([batch]) => batch.length)).toEqual([20, 20, 20]);
});

test('session change discards pending observations', async () => {
  deliver(1);
  await vi.advanceTimersByTimeAsync(1001);
  state.scope = 'next';
  await vi.advanceTimersByTimeAsync(500);
  expect(send).not.toHaveBeenCalled();
});

test('a session change invalidates a running exposure and stale callbacks', async () => {
  deliver(1);
  await vi.advanceTimersByTimeAsync(900);
  state.scope = 'next';
  await vi.advanceTimersByTimeAsync(500);
  stop();
  deliver(1);
  await vi.advanceTimersByTimeAsync(1500);
  expect(send).not.toHaveBeenCalled();
});

test('scope change aborts an in-flight batch without replay', async () => {
  send.mockImplementationOnce(
    (_batch, signal: AbortSignal) =>
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
  );
  document.querySelector('a')!.click();
  await vi.advanceTimersByTimeAsync(301);
  const signal = send.mock.calls[0][1] as AbortSignal;
  expect(signal.aborted).toBe(false);
  state.scope = 'other';
  state.listeners.forEach((fn) => fn());
  await vi.advanceTimersByTimeAsync(1000);
  expect(signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
});

test('StrictMode waits for restore and isolates views across accounts', async () => {
  const { createElement, StrictMode, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { useProductView } = await import('./discovery');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function Product() {
    useProductView(8);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  state.scope = undefined;
  await act(async () => root.render(createElement(StrictMode, null, createElement(Product))));
  await vi.advanceTimersByTimeAsync(500);
  expect(send).not.toHaveBeenCalled();
  for (const scope of ['guest', 'first', 'second', 'guest2']) {
    await act(async () => {
      state.scope = scope;
      state.listeners.forEach((fn) => fn());
    });
    await vi.advanceTimersByTimeAsync(500);
  }
  await act(async () => root.unmount());
  expect(send).toHaveBeenCalledTimes(4);
  expect(new Set(send.mock.calls.map(([batch]) => batch[0].request_id)).size).toBe(4);
  expect(state.listeners.size).toBe(0);
});
