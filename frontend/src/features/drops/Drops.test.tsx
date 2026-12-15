import { parseHTML } from 'linkedom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Brand } from '../../lib/types';
import { ApiError } from '../../lib/http';
import { Drops } from './Drops';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../lib/client', () => ({ session: { request } }));
vi.mock('../media/useImage', () => ({ useImage: () => ({}) }));
vi.mock('../../components/UnsavedChanges', () => ({
  useUnsavedChanges: () => () => {},
  useConfirmDiscard: () => (fn: () => void) => fn(),
}));
vi.mock('../../components/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/ui')>()),
  Confirm: ({ onConfirm }: { onConfirm: () => void }) => (
    <button onClick={onConfirm}>Подтвердить</button>
  ),
}));
let root: Root, container: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  Object.defineProperty(document, 'oninput', { value: null });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  request.mockReset();
  container = document.createElement('div');
  root = (await import('react-dom/client')).createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const drop = {
  id: 5,
  version: 1,
  title: 'Осень',
  slug: 'fall',
  description: '',
  products: [],
  status: 'draft',
  release_at: '2035-09-01T10:00:00Z',
  cover_media_id: 42,
  use_banner: false,
};
const mount = () =>
  act(async () =>
    root.render(<Drops brand={{ id: 1, name: 'Brand', status: 'active' } as Brand} />),
  );
function button(name: string) {
  const found = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === name,
  );
  if (!found) throw Error('Missing button ' + name + ' ' + container.textContent);
  return found;
}
const click = (name: string) => act(async () => button(name).click());
test('explicit conflict recovery preserves local input, remote edits and cover version', async () => {
  let server = { ...drop };
  const writes: { version: number; title?: string; description?: string }[] = [];
  request.mockImplementation(async (path: string, options) => {
    if (path.includes('/products')) return { items: [] };
    if (path.includes('?')) return { items: [server] };
    if (options.method) {
      writes.push(options.body);
      if (writes.length === 1) {
        server = { ...server, version: 2, title: 'Весна', description: 'Правка коллеги' };
        throw new ApiError(409, 'conflict');
      }
      server = { ...server, ...options.body, version: server.version + 1 };
    }
    return server;
  });
  await mount();
  await click('Редактировать');
  const input = container.querySelector('input')!;
  // Linkedom does not supply the default HTML text input type.
  input.type = 'text';
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'Зима',
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await click('Сохранить черновик');
  expect(container.textContent).toContain('Весна');
  expect(input.value).toBe('Зима');
  await click('Перенести мои правки');
  expect(input.value).toBe('Зима');
  expect(container.querySelector('textarea')?.value).toBe('Правка коллеги');
  expect(writes).toHaveLength(1);
  await click('Сохранить черновик');
  expect(writes[1]).toMatchObject({ title: 'Зима', version: 2, description: 'Правка коллеги' });
  await click('Удалить обложку');
  await act(async () => {
    const confirm = button('Подтвердить');
    confirm.click();
    confirm.click();
  });
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual({ version: 3 });
  expect(request).toHaveBeenCalledWith(
    '/workspace/brands/1/drops/5/cover',
    expect.objectContaining({ method: 'DELETE' }),
  );
});
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
test.each([503, 403, 401])('zero countdown and read error %i', async (status) => {
  const scheduled = {
    ...drop,
    status: 'scheduled',
    release_at: new Date(Date.now() + 1000).toISOString(),
  };
  request
    .mockResolvedValueOnce({ items: [scheduled] })
    .mockRejectedValueOnce(new ApiError(status, 'error'))
    .mockResolvedValue({ items: [{ ...scheduled, status: 'released' }] });
  await mount();
  expect(container.textContent).toContain('Прогноз');
  await advance(1000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.querySelector('strong')?.textContent).not.toBe('Выпущен');
  if (status === 503) {
    expect(container.textContent).toContain('Ожидает подтверждения');
    await advance(2000);
    expect(container.querySelector('strong')?.textContent).toBe('Выпущен');
  }
  await advance(60000);
  expect(request).toHaveBeenCalledTimes(status === 503 ? 3 : 2);
});
test('persistent failure exhausts three retries and stops', async () => {
  request
    .mockResolvedValueOnce({
      items: [
        { ...drop, status: 'scheduled', release_at: new Date(Date.now() - 1000).toISOString() },
      ],
    })
    .mockRejectedValue(new ApiError(503, 'unavailable'));
  await mount();
  await advance(17000);
  await advance(60000);
  expect(request).toHaveBeenCalledTimes(5);
  expect(container.textContent).toContain('Не удалось загрузить дропы');
});
test('editing the schedule pauses automatic reads past the original deadline', async () => {
  const scheduled = {
    ...drop,
    status: 'scheduled',
    release_at: new Date(Date.now() + 1000).toISOString(),
  };
  request.mockResolvedValueOnce({ items: [scheduled] }).mockResolvedValue(scheduled);
  await mount();
  await click('Открыть');
  const input = container.querySelector('input[type=datetime-local]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '2038-10-10T12:00',
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await advance(25000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(input.value).toBe('2038-10-10T12:00');
});
