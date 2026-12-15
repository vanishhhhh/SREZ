import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5196';
export default defineConfig({
  testDir: './local-tests',
  workers: 1,
  reporter: 'list',
  webServer: { command: 'node scripts/section.mjs', url: baseURL, reuseExistingServer: false },
  use: { baseURL, hasTouch: true },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        launchOptions: { executablePath: process.env.SREZ_SECTION_CHROMIUM },
      },
    },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
