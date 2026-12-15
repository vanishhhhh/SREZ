import { parseHTML } from 'linkedom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { ApiError } from '../../lib/http';
import { DropPage, DropsPage, serverNow } from './PublicDrops';
import { countdown } from '../drops/model';

const { request, auth } = vi.hoisted(() => ({
  request: vi.fn(),
  auth: { status: 'guest', user: { id: 3 } },
}));
vi.mock('../../lib/client', () => ({ session: { request } }));
vi.mock('../../auth/Auth', () => ({ useAuth: () => auth }));
vi.mock('../../components/ui', async (original) => ({
  ...(await original<typeof import('../../components/ui')>()),
  Media: () => null,
  Loading: () => null,
  ProductTile: ({ product }: { product: { id: number } }) => (
    <a href={'/products/' + product.id}>Купить</a>
  ),
}));
let root: Root, container: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  request.mockReset();
  auth.status = 'guest';
  container = document.createElement('div');
  root = (await import('react-dom/client')).createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const drop = {
  server_time: '2035-09-01T10:00:00Z',
  release_at: '2035-09-01T10:00:01Z',
  status: 'scheduled',
  brand_slug: 'a',
  teasers: [{ name: 'Пальто', position: 1 }],
  cards: [{ id: 7 }],
};
test('server clock includes elapsed time and days', () => {
  expect(countdown('2035-09-02T11:02:04Z', serverNow(drop.server_time, 1000))).toBe(
    '1 дн. 01:02:03',
  );
});
test('keeps teaser at zero through a transient failure until released', async () => {
  request
    .mockResolvedValueOnce(drop)
    .mockRejectedValueOnce(new ApiError(503, 'busy'))
    .mockResolvedValue({ ...drop, status: 'released' });
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/drops/a']}>
        <Routes>
          <Route path="/drops/:slug" element={<DropPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  expect(container.textContent).toContain('00:00:01');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(container.textContent).toContain('Ожидаем релиз');
  expect(container.textContent).toContain('Пальто');
  expect(container.textContent).not.toContain('Купить');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(container.textContent).toContain('Купить');
  expect(container.textContent).not.toContain('Пальто');
  expect(request).toHaveBeenCalledTimes(3);
});
test('public feed remains open and subscriptions require login', async () => {
  request.mockResolvedValue({ items: [] });
  const render = () =>
    root.render(
      <MemoryRouter>
        <DropsPage />
      </MemoryRouter>,
    );
  await act(async () => render());
  expect(request.mock.calls[0][0]).toMatch(/^\/drops\?/);
  await act(async () => {
    container.querySelectorAll('button')[2].click();
  });
  expect(container.textContent).toContain('Войти');
  expect(request).toHaveBeenCalledTimes(1);
  auth.status = 'authenticated';
  await act(async () => render());
  expect(request).toHaveBeenLastCalledWith(
    expect.stringMatching(/^\/me\/drops\?/),
    expect.objectContaining({ auth: true }),
  );
});
test('stops polling an overdue announcement and offers manual refresh', async () => {
  request.mockResolvedValue({ ...drop, server_time: drop.release_at });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DropPage />
      </MemoryRouter>,
    ),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120000);
  });
  expect(request).toHaveBeenCalledTimes(6);
  expect(container.textContent).toContain('Обновить');
  expect(container.textContent).not.toContain('Купить');
  request.mockResolvedValue({ ...drop, status: 'released' });
  await act(async () => {
    container.querySelector('button')!.click();
  });
  expect(request).toHaveBeenCalledTimes(7);
  expect(container.textContent).toContain('Купить');
});
const overdue = { ...drop, id: 1, slug: 'a', server_time: drop.release_at };
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
test('a later deadline gets its own polling budget without reviving the first', async () => {
  const later = { ...overdue, id: 2, slug: 'b', release_at: '2035-09-01T10:01:01Z' };
  request.mockImplementation(async () => ({
    items: [overdue, later].map((d) => ({
      ...d,
      server_time: new Date(Date.parse(overdue.server_time) + performance.now()).toISOString(),
    })),
  }));
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DropsPage />
      </MemoryRouter>,
    ),
  );
  await advance(4999);
  expect(request).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(45000);
  expect(request).toHaveBeenCalledTimes(6);
  request.mockResolvedValue({ items: [overdue] });
  await advance(10000);
  await advance(60000);
  expect(request).toHaveBeenCalledTimes(7);
});
test('returns from an empty next page after the feed shrinks', async () => {
  request
    .mockResolvedValueOnce({ items: Array.from({ length: 13 }, (_, id) => ({ ...drop, id })) })
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValue({ items: [{ ...drop, title: 'Новый состав' }] });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DropsPage />
      </MemoryRouter>,
    ),
  );
  await act(async () => {
    container.querySelectorAll<HTMLButtonElement>('nav button')[1].click();
  });
  expect(
    request.mock.calls.map(([url]) => new URLSearchParams(url.split('?')[1]).get('offset')),
  ).toEqual(['0', '12', '0']);
  expect(container.textContent).toContain('Новый состав');
});
test('slug change cancels pending polling and replaces the projection', async () => {
  request
    .mockResolvedValueOnce(overdue)
    .mockResolvedValueOnce(overdue)
    .mockResolvedValue({ ...drop, status: 'released', title: 'Другой' });
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/drops/a']}>
        <Link to="/drops/b">B</Link>
        <Routes>
          <Route path="/drops/:slug" element={<DropPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () => {
    const event = new window.Event('click', { bubbles: true, cancelable: true });
    Object.assign(event, { button: 0 });
    container.querySelector('a')!.dispatchEvent(event);
  });
  await advance(60000);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/drops/a', '/drops/a', '/drops/b']);
  expect(container.textContent).toContain('Другой');
  expect(container.textContent).not.toContain('Пальто');
});
test('removing one due drop keeps the shared backoff', async () => {
  request
    .mockResolvedValueOnce({ items: [overdue, { ...overdue, id: 2, slug: 'b' }] })
    .mockResolvedValue({ items: [overdue] });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DropsPage />
      </MemoryRouter>,
    ),
  );
  await advance(4999);
  expect(request).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(60000);
  expect(request).toHaveBeenCalledTimes(6);
});
test('simultaneous deadlines share the pending read without aborting it', async () => {
  const items = [overdue, ...[2, 3].map((id) => ({ ...drop, id, slug: 'drop-' + id }))];
  let finish!: () => void;
  request
    .mockResolvedValueOnce({ items })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ items: items.map((d) => ({ ...d, server_time: d.release_at })) });
        }),
    )
    .mockResolvedValue({ items: [] });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DropsPage />
      </MemoryRouter>,
    ),
  );
  const signal = request.mock.calls[1][1].signal;
  await advance(1000);
  expect(signal.aborted).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => finish());
  await advance(4999);
  expect(request).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(60000);
  expect(request).toHaveBeenCalledTimes(3);
});
