import { parseHTML } from 'linkedom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { BrandsPage, normalizeBrandSearch } from './Following';

const { request, auth } = vi.hoisted(() => ({
  request: vi.fn(),
  auth: { status: 'guest', user: { id: 3 } },
}));
vi.mock('../../lib/client', () => ({ session: { request } }));
vi.mock('../../auth/Auth', () => ({ useAuth: () => auth }));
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

function directory(name: string, total = 1) {
  const brand = {
    name,
    id: 1,
    slug: 'demo',
    description: '',
    logo_url: '',
    banner_url: '',
    contacts: { email: '', telegram_url: '', website_url: '' },
  };
  return { items: total ? [{ brand, followers: 1 }] : [], total, subscriptions: 2 };
}
async function render(path = '/brands') {
  request.mockResolvedValueOnce(directory('First', 25));
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <BrandsPage />
      </MemoryRouter>,
    ),
  );
}
async function enter(value: string) {
  const input = container.querySelector('input')!;
  await act(async () => {
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}
async function tick(ms = 250) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.includes(label) || b.getAttribute('aria-label') === label,
  )!;
  await act(async () => button.click());
}
test('debounces normalized search, retains cards, resets page and clears immediately', async () => {
  await render('/brands?page=2');
  request.mockResolvedValueOnce(directory('Мир Vale')).mockResolvedValueOnce(directory('First'));
  await enter('М');
  await tick(150);
  await enter('Мир   Vale');
  await tick(249);
  expect(request).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[aria-busy=true]')?.textContent).toContain('First');
  await tick(1);
  expect(request.mock.calls[1][0]).toBe(
    '/brand-directory?view=all&page=1&q=' + encodeURIComponent('Мир Vale'),
  );
  expect(container.textContent).toContain('Мир Vale');
  await click('Очистить поиск');
  expect(container.querySelector('input')?.value).toBe('');
  expect(container.textContent).toContain('First');
});
test('late response cannot replace newer results', async () => {
  await render();
  let resolveLate!: (value: ReturnType<typeof directory>) => void;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  request.mockReturnValueOnce(late).mockResolvedValueOnce(directory('New'));
  await enter('Old');
  await tick();
  await enter('New');
  await tick();
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => resolveLate(directory('Old')));
  expect(container.textContent).toContain('New');
  expect(container.textContent).not.toContain('Old');
});
test('keeps search and count when switching to subscriptions and back', async () => {
  auth.status = 'authenticated';
  await render();
  request
    .mockResolvedValueOnce(directory('Vale', 25))
    .mockResolvedValueOnce(directory('', 0))
    .mockResolvedValueOnce(directory('Vale'));
  await enter('Vale');
  await tick();
  await click('Подписки');
  expect(container.querySelector('.follow-row')).toBeNull();
  await tick();
  expect(request.mock.calls[2][0]).toBe('/me/follows?view=following&page=1&q=Vale');
  expect(container.textContent).toContain('В подписках ничего не найдено');
  expect(container.textContent).toContain('Подписки (2)');
  await click('Все бренды');
  await tick();
  expect(container.textContent).toContain('Vale');
});
test('retries failed search and displays empty result', async () => {
  await render();
  request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(directory('', 0));
  await enter('None');
  await tick();
  await click('Попробовать снова');
  await tick();
  expect(container.textContent).toContain('Бренды не найдены');
});

test('keeps literal search on the next page and restores unfiltered results for spaces', async () => {
  await render();
  request
    .mockResolvedValueOnce(directory('First %_', 25))
    .mockResolvedValueOnce(directory('Next %_', 25))
    .mockResolvedValueOnce(directory('First', 25));
  await enter('%_');
  await tick();
  await click('Далее');
  await tick();
  expect(request.mock.calls[2][0]).toBe('/brand-directory?view=all&page=2&q=%25_');
  expect(container.textContent).toContain('Next %_');
  await enter('   ');
  expect(request.mock.calls[3][0]).toBe('/brand-directory?view=all&page=1');
  expect(container.textContent).toContain('First');
});

test.each([
  ['\uFEFFМир\uFEFF', '\uFEFFМир\uFEFF'],
  ['\u0085Мир\u00A0\u202FVale\u0085', 'Мир Vale'],
  ['A\uFEFFB', 'A\uFEFFB'],
  ['\u00A0\u202F\u0085', ''],
  ['Мир\t %_', 'Мир %_'],
])('brand whitespace %j', (raw, want) => expect(normalizeBrandSearch(raw)).toBe(want));
