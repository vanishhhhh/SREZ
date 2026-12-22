// Isolate the checked-in QA fixtures from other projects using 5175 and 18025.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../frontend/', import.meta.url));
const dir = resolve(root, 'test-results/platform-admin');
const pipe = execFileSync(
  'docker',
  ['context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}'],
  { encoding: 'utf8' },
).trim();
if (pipe !== 'npipe:////./pipe/dockerDesktopLinuxEngine')
  throw Error('Local Docker Desktop required');
function verifyPort(service, port, local) {
  const name = 'srez-platform-admin-qa-' + service + '-1';
  const binding = execFileSync(
    'docker',
    ['--context', 'desktop-linux', 'port', name, String(port)],
    { encoding: 'utf8' },
  );
  if (binding.trim() !== '127.0.0.1:' + local) throw Error('Unexpected QA service ' + service);
}
verifyPort('frontend', 8080, 5185);
verifyPort('mailpit', 8025, 18095);
verifyPort('seaweedfs', 8333, 18485);
const base = 'http://localhost:5185';
const health = await fetch(base + '/api/health', { redirect: 'error' });
if (!health.ok) throw Error('QA API unavailable');
mkdirSync(resolve(dir, 'e2e'), { recursive: true });
const specs = ['workspace-visual', 'workspace', 'brand-orders', 'dashboard', 'payments'];
const fixtures = [
  'commerce-v2-fixture',
  'delivery-fixture',
  'media-fixture',
  'mvp-fixtures',
  'studio-fixtures',
  'verification-fixture',
  'workspace-fixture',
];
for (const file of [
  'playwright.config.ts',
  ...specs.map((n) => 'e2e/' + n + '.spec.ts'),
  ...fixtures.map((n) => 'e2e/' + n + '.ts'),
]) {
  const body = readFileSync(resolve(root, file), 'utf8')
    .replace('const widths = [1440, 768, 390]', 'const widths = [1440, 800, 768, 720, 390]')
    .replaceAll('localhost:5175', 'localhost:5185')
    .replaceAll('127.0.0.1:18025', '127.0.0.1:18095')
    .replaceAll("from '../src/", "from '../../../src/")
    .replaceAll("from '../scripts/", "from '../../../scripts/");
  writeFileSync(resolve(dir, file), body);
}
const order = process.argv[2] === '--order';
if (order)
  writeFileSync(
    resolve(dir, 'e2e/control.spec.ts'),
    readFileSync(new URL('./platform-admin-order.ts', import.meta.url)),
  );
execFileSync(
  process.execPath,
  [
    resolve(root, 'node_modules/@playwright/test/cli.js'),
    'test',
    '--reporter=list',
    '--output',
    order ? 'control-results' : 'visual-results',
    ...(order ? ['control.spec.ts'] : specs.map((n) => n + '.spec.ts')),
  ],
  {
    cwd: dir,
    stdio: 'inherit',
    env: {
      ...process.env,
      SREZ_QA_PROJECT: 'srez-platform-admin-qa',
      SREZ_E2E_BASE_URL: base,
      SREZ_MVP_E2E_LIVE: '1',
      SREZ_VISUAL_CAPTURE: '1',
      SREZ_QA_BROWSER: 'chromium',
      SREZ_QA_BROWSER_CHANNEL: 'chromium',
    },
  },
);
