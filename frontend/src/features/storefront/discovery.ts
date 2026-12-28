import { useEffect, useRef, useSyncExternalStore } from 'react';
import { session } from '../../lib/client';
import type { ProductPage } from '../../lib/types';

type Placement = {
  product_id: number;
  request_id: string;
  source: 'catalog' | 'search' | 'direct';
  sort: string;
  position: number;
};
type Kind = 'product_impression' | 'product_click' | 'product_view';
type Observation = Placement & {
  event_id: string;
  event_type: Kind;
  schema_version: 1;
  occurred_at_ms: number;
};

const queue: Observation[] = [];
let owner: string | undefined;
let scheduled: number | undefined;
let busy = false;
let lastClick: { placement: Placement; at: number; scope: string } | undefined;

function id() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function schedule() {
  if (busy || scheduled !== undefined || !queue.length) return;
  scheduled = window.setTimeout(() => void flush(), 300);
}

async function flush() {
  scheduled = undefined;
  busy = true;
  try {
    const batch = queue.splice(0, 20);
    const scope = owner;
    if (!scope || scope !== session.discoveryScope()) return;
    const controller = new AbortController();
    const unsubscribe = session.subscribe(() => {
      if (scope !== session.discoveryScope()) controller.abort();
    });
    try {
      await session.sendDiscovery(batch, controller.signal);
    } finally {
      unsubscribe();
    }
  } catch {
    // Best effort only. Never refresh a session or retry telemetry.
  } finally {
    busy = false;
    schedule();
  }
}

function record(event_type: Kind, placement: Placement) {
  try {
    const current = session.discoveryScope();
    if (!current) return;
    if (owner !== current) {
      queue.length = 0;
      owner = current;
    }
    if (queue.length >= 60) return;
    queue.push({
      ...placement,
      event_type,
      event_id: id(),
      schema_version: 1,
      occurred_at_ms: Date.now(),
    });
    schedule();
  } catch {
    // Browser privacy settings may disable telemetry APIs.
  }
}

export function observeCards(
  grid: HTMLElement,
  placements: Placement[],
  scope = session.discoveryScope(),
) {
  let disposed = false;
  const current = () => !disposed && !!scope && scope === session.discoveryScope();
  const cards = Array.from(grid.querySelectorAll<HTMLElement>('.product-tile'));
  const seen = new Set<Element>();
  const timers = new Map<Element, number>();
  const active = () => document.visibilityState === 'visible' && document.hasFocus();
  const cancel = (el: Element) => {
    window.clearTimeout(timers.get(el));
    timers.delete(el);
  };
  function entries(records: IntersectionObserverEntry[]) {
    if (!current()) return;
    for (const entry of records) {
      const el = entry.target;
      if (!active() || !entry.isIntersecting || entry.intersectionRatio < 0.5) {
        cancel(el);
        continue;
      }
      if (seen.has(el) || timers.has(el)) continue;
      const placement = placements[cards.indexOf(el as HTMLElement)];
      if (!placement) continue;
      const timer = window.setTimeout(() => {
        entries(observer.takeRecords());
        if (timers.get(el) !== timer) return;
        timers.delete(el);
        if (!current() || !active() || !el.isConnected) return;
        seen.add(el);
        observer.unobserve(el);
        record('product_impression', placement);
      }, 1000);
      timers.set(el, timer);
    }
  }
  const observer = new IntersectionObserver(entries, { threshold: [0.5] });
  function reset() {
    observer.disconnect();
    observer.takeRecords();
    timers.forEach((_, el) => cancel(el));
    if (current() && active()) for (const el of cards) if (!seen.has(el)) observer.observe(el);
  }
  function click(event: MouseEvent) {
    if (!scope || !current() || !(event.target instanceof Element)) return;
    const card = event.target.closest('.product-tile__link')?.closest<HTMLElement>('.product-tile');
    if (!card) return;
    const placement = placements[cards.indexOf(card)];
    if (!placement) return;
    record('product_click', placement);
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
      lastClick = { placement, at: Date.now(), scope };
  }
  grid.addEventListener('click', click, true);
  document.addEventListener('visibilitychange', reset);
  window.addEventListener('focus', reset);
  window.addEventListener('blur', reset);
  reset();
  return () => {
    disposed = true;
    observer.disconnect();
    timers.forEach((_, el) => cancel(el));
    grid.removeEventListener('click', click, true);
    document.removeEventListener('visibilitychange', reset);
    window.removeEventListener('focus', reset);
    window.removeEventListener('blur', reset);
  };
}

export function useCatalogTelemetry(page: ProductPage | null, sort?: string, search = false) {
  const scope = useSyncExternalStore(session.subscribe, session.discoveryScope);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scope || !grid.current || !page || !sort || typeof IntersectionObserver === 'undefined')
      return;
    try {
      const request_id = id();
      return observeCards(
        grid.current,
        page.items.map((p, i) => ({
          product_id: p.id,
          request_id,
          sort,
          source: search ? 'search' : 'catalog',
          position: (page.page - 1) * page.limit + i + 1,
        })),
        scope,
      );
    } catch {
      return;
    }
  }, [page, sort, search, scope]);
  return grid;
}

export function useProductView(product: number) {
  const scope = useSyncExternalStore(session.subscribe, session.discoveryScope);
  const sent = useRef<{ scope: string; product: number } | undefined>(undefined);
  useEffect(() => {
    const view = () => {
      if (
        !scope ||
        scope !== session.discoveryScope() ||
        (sent.current?.scope === scope && sent.current.product === product) ||
        document.visibilityState !== 'visible'
      )
        return;
      try {
        const click = lastClick;
        lastClick = undefined;
        const placement =
          click?.placement.product_id === product &&
          click.scope === session.discoveryScope() &&
          Date.now() - click.at < 30000
            ? click.placement
            : {
                product_id: product,
                request_id: id(),
                source: 'direct' as const,
                position: 0,
                sort: '',
              };
        record('product_view', placement);
        sent.current = { scope, product };
      } catch {
        return;
      }
    };
    view();
    document.addEventListener('visibilitychange', view);
    return () => document.removeEventListener('visibilitychange', view);
  }, [product, scope]);
}
