import { defineConfig } from '@playwright/test';
import { execFileSync } from 'node:child_process';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
if (
  docker('context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}') !==
    'npipe:////./pipe/dockerDesktopLinuxEngine' ||
  docker('--context', 'desktop-linux', 'port', 'srez-platform-market-qa-frontend-1', '8080') !==
    '127.0.0.1:5186'
)
  throw Error('Local market02 required');
export default defineConfig({
  testDir: './local-tests/admin',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 10000 },
  reporter: 'list',
  outputDir: 'test-results/platform-admin-ui',
  use: {
    baseURL: 'http://localhost:5186',
    browserName: 'chromium',
    channel: 'chromium',
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    viewport: { width: 1440, height: 940 },
    actionTimeout: 10000,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
