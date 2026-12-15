import { useCallback, useEffect, useRef } from 'react';
import { ApiError } from '../../lib/http';
import { useLoad } from '../../lib/hooks';

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

// Retry only background reads, while useLoad still owns the previous snapshot.
export function useDropLoad<T>(read: (signal: AbortSignal) => Promise<T>, deps: unknown[]) {
  const polling = useRef(false);
  const load = useLoad(async (signal) => {
    const retries = polling.current ? [2000, 5000, 10000] : [];
    polling.current = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await read(signal);
      } catch (error) {
        if (
          signal.aborted ||
          attempt >= retries.length ||
          !(error instanceof ApiError) ||
          !(
            error.status === 0 ||
            error.status >= 500 ||
            error.status === 408 ||
            error.status === 429
          )
        )
          throw error;
        await delay(Math.max(retries[attempt], error.retryAfterMs ?? 0), signal);
      }
    }
  }, deps);
  const { reload } = load;
  const poll = useCallback(() => {
    polling.current = true;
    return reload();
  }, [reload]);
  return { ...load, poll };
}

export function useReleaseRefresh(due: boolean, poll: () => Promise<void>) {
  useEffect(() => {
    if (!due) return;
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    async function tick() {
      await poll();
      if (!stopped) timer = setTimeout(tick, 10000);
    }
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [due, poll]);
}
