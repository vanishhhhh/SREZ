import { afterEach, expect, it, vi } from 'vitest';
import { SessionClient } from './client';
afterEach(() => vi.unstubAllGlobals());
it('does not create a session after registration, including failed SMTP', async () => {
  const response = {
    message: 'Registration request accepted.',
    resend_after_seconds: 60,
  };
  const fetcher = vi.fn(
    async (_url: string, _options?: RequestInit) =>
      new Response(JSON.stringify(response), { status: 202 }),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new SessionClient();
  const result = await client.register({
    email: 'pending@example.com',
    username: 'pending',
    display_name: 'Pending',
    password: 'long password 123',
    agreement_accepted: true,
    agreement_version: '2026-12-07',
  });
  expect(result).toEqual(response);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]).toHaveLength(2);
  expect(JSON.stringify(client.snapshot())).not.toContain('access_token');
});
it('keeps a denied login anonymous', async () => {
  const fetcher = vi.fn(
    async () => new Response(JSON.stringify({ error: 'invalid credentials' }), { status: 401 }),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new SessionClient();
  await expect(client.login('pending', 'password')).rejects.toMatchObject({
    code: 'invalid credentials',
  });
  expect(client.snapshot().status).toBe('anonymous');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
