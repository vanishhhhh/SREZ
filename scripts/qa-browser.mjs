import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), frontend = resolve(root, 'frontend');
const listOnly = process.argv[2] === '--list';
const scope = listOnly ? 'all' : process.argv[2] || 'all';
const dedicatedSpecs = {
  'checkout-address': 'checkout-address.spec.ts',
  'inventory-reconciliation': 'inventory-reconciliation.spec.ts',
  'product-file-import': 'product-file-import.spec.ts',
};
// Each spec here mocks its own API traffic. Keep mixed suites (auth/buyer) live.
const mockedSpecs = new Set([
  'accessibility.spec.ts', 'catalog-search.spec.ts', 'dashboard.spec.ts', 'fulfillment.spec.ts',
  'guest-sections.spec.ts', 'payments.spec.ts', 'storefront-branding.spec.ts', 'welcome.spec.ts',
]);
if (!['all', 'wishlists', 'seller', 'buyer', 'auth', 'public', 'email-verification', 'password-recovery', ...Object.keys(dedicatedSpecs)].includes(scope)) throw Error('Unknown QA browser scope');
const redact = text => text.replace(/((?:\/api)?\/wishlists\/shared\/|\/w\/)[A-Za-z0-9_-]+/g, '$1[redacted]')
  .replace(/([#?&]token=)[A-Za-z0-9_%+-]+/g, '$1[redacted]')
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-jwt]')
  .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, '[redacted-secret]')
  .replace(/((?:authorization|set-cookie|cookie):)[^\r\n]*/gi, '$1 [redacted]');
const qaProject = process.env.SREZ_QA_PROJECT || 'srez-mvp-qa';
if (!/^srez-[a-z0-9]+(?:-[a-z0-9]+)*-qa$/.test(qaProject)) throw Error('Expected an isolated SREZ Compose QA project');
const qaOrigin = 'http://localhost:5175';
const env = { ...process.env, SREZ_QA_PROJECT: qaProject, CI: '1', SREZ_E2E_BASE_URL: qaOrigin, SREZ_PUBLIC_E2E_URL: qaOrigin, SREZ_AUTH_E2E_LIVE: '1', SREZ_PUBLIC_E2E_LIVE: '1', SREZ_BUYER_E2E_LIVE: '1', SREZ_MVP_E2E_LIVE: '1', SREZ_EXPIRY_DB: `${qaProject}-db-1` };
if (scope === 'inventory-reconciliation') env.SREZ_INVENTORY_QA_E2E = '1';
const cli = resolve(frontend, 'node_modules/@playwright/test/cli.js');
const reporter = '../scripts/qa-browser-timing-reporter.mjs';
const elapsed = start => Math.round(performance.now() - start);
const canBatchMocked = process.platform !== 'win32';
function qaContainer(service, port) {
  const name = `${qaProject}-${service}-1`;
  const inspected = spawnSync('docker', ['inspect', name], { encoding: 'utf8', timeout: 10000 });
  if (inspected.status !== 0) throw Error(`Isolated QA ${service} is unavailable`);
  const [{ Config: { Labels: labels }, NetworkSettings: { Ports: ports }, State }] = JSON.parse(inspected.stdout);
  if (labels['com.docker.compose.project'] !== qaProject || labels['com.docker.compose.service'] !== service || !State.Running) {
    throw Error(`QA ${service} identity mismatch`);
  }
  if (port && !Object.values(ports).flat().some(binding => binding?.HostIp === '127.0.0.1' && binding.HostPort === port)) {
    throw Error(`QA ${service} does not own loopback port ${port} in ${qaProject}`);
  }
  return name;
}
async function restartQAApp() {
  const start = performance.now();
  const container = qaContainer('app');
  // Each spec gets its own in-memory auth/IP window. Keep the actual limiter,
  // all account/IP quotas in PostgreSQL, sessions, media and volumes intact.
  // A container restart retains its address and avoids recreating DB/services.
  const restarted = spawnSync('docker', ['restart', '--timeout', '10', container], { encoding: 'utf8', timeout: 20000 });
  if (restarted.status !== 0) throw Error('Isolated QA app restart failed');
  const restartMs = elapsed(start);
  const healthStart = performance.now();
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(qaOrigin + '/api/health', { signal: AbortSignal.timeout(1500), cache: 'no-store' });
      if (response.ok && (await response.json()).status === 'ok') return { restartMs, healthMs: elapsed(healthStart) };
    } catch { /* Wait for startup and proxy readiness, never retry test actions. */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 200));
  }
  throw Error('Isolated QA app did not become ready through the frontend proxy');
}
async function openMockedFrontend() {
  let blockedRequests = 0;
  const server = createServer((incoming, response) => {
    // Keep serving the same production-style bundle and headers, but never let
    // an unmocked request reach the QA API, media storage or QR proxy.
    let path = '';
    try { path = decodeURIComponent(new URL(incoming.url, qaOrigin).pathname); } catch { /* Deny invalid paths. */ }
    if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//') ||
        !path.startsWith('/') || /[%\\\x00-\x20]/.test(path) ||
        /(^|\/)\.\.?(\/|$)/.test(path) || /^\/+(?:api|media|q)(?:\/|$)/i.test(path) ||
        !['GET', 'HEAD'].includes(incoming.method)) {
      blockedRequests++;
      response.writeHead(403).end();
      return;
    }
    const upstream = request(qaOrigin, {
      path: incoming.url,
      method: incoming.method,
      // Do not forward credentials; the upstream only serves static assets here.
      headers: { accept: incoming.headers.accept ?? '*/*' },
      signal: AbortSignal.timeout(15000),
    }, source => {
      response.writeHead(source.statusCode, source.headers);
      source.pipe(response);
    });
    upstream.on('error', () => {
      if (response.destroyed) return; // Normal when the browser cancels an asset request.
      blockedRequests++;
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    response.on('close', () => upstream.destroy());
    upstream.end();
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    blockedRequests: () => blockedRequests,
    async close() {
      const closed = new Promise((resolveClose, rejectClose) => {
        server.close(error => error ? rejectClose(error) : resolveClose());
      });
      server.closeAllConnections();
      await closed;
    },
  };
}
let files;
if (scope === 'all') {
  // Discover every active spec. Live specs keep their own native process and
  // reset; only the backend-free mock lane is allowed to reuse a worker.
  const listing = spawnSync(process.execPath, [cli, 'test', '--list', '--forbid-only', '--reporter=json'], { cwd: frontend, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (listing.status !== 0) {
    let errors;
    try { errors = JSON.parse(listing.stdout).errors; } catch { /* No complete report. */ }
    for (const error of errors ?? []) console.error('Discovery:', redact(error.message?.split('\n')[0] ?? 'unknown error'));
    throw Error('QA test discovery failed');
  }
  const report = JSON.parse(listing.stdout);
  // Preserve relative paths: two features may both have a "checkout.spec.ts".
  const discovered = new Set(report.suites.map(suite => suite.file.replaceAll('\\', '/')));
  const dedicated = new Set(['crm-workspace.spec.ts', ...Object.values(dedicatedSpecs)]);
  for (const required of ['crm-disabled.spec.ts', ...dedicated, ...mockedSpecs]) {
    if (!discovered.has(required)) throw Error('Missing required browser spec: ' + required);
  }
  files = [...discovered].filter(file => !dedicated.has(file));
  const specPath = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_.-]+\.spec\.ts$/;
  if (!files.length || files.some(file => !specPath.test(file))) throw Error('Unexpected spec discovery');
  if (listOnly) {
    writeFileSync(1, JSON.stringify({ regular: files, dedicated: [...dedicated], mocked: canBatchMocked ? files.filter(file => mockedSpecs.has(file)) : [] }, null, 2) + '\n');
    process.exit(0);
  }
} else files = [scope + '.spec.ts'];
qaContainer('frontend', '5175');
qaContainer('mailpit', '18025');
qaContainer('db');
const log = resolve(root, `mvp-browser-${scope}.log`), out = createWriteStream(log);
function literalFilter(file) {
  // Playwright CLI filters are regexes over absolute paths, not literal file names.
  const path = resolve(frontend, 'e2e', file).replaceAll('\\', '/');
  return '/^' + path.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '$/';
}
async function runGroup(label, expectedFiles, groupEnv, lifecycle, blockedRequests = () => 0) {
  out.write('\nQA group: ' + label + '\n');
  const resultsDir = mkdtempSync(join(tmpdir(), 'srez-playwright-metrics-'));
  const timingFile = join(resultsDir, 'timing.json');
  // Keep the output directories as siblings even for nested specs.
  const output = resolve(frontend, 'test-results', scope + '-' + label.replaceAll('/', '+').replace(/\.spec\.ts$/, ''));
  const start = performance.now();
  try {
    const child = spawn(process.execPath, [cli, 'test', ...expectedFiles.map(literalFilter), '--forbid-only', '--workers=1',
      '--retries=0', '--reporter=list,' + reporter, '--output=' + output],
    { cwd: frontend, env: { ...groupEnv, SREZ_QA_TIMING_FILE: timingFile }, stdio: ['ignore', 'pipe', 'pipe'] });
    let all = ''; const flushes = [];
    for (const stream of [child.stdout, child.stderr]) {
      let pending = ''; stream.setEncoding('utf8');
      stream.on('data', chunk => { pending += chunk; let newline; while ((newline = pending.indexOf('\n')) >= 0) { const safe = redact(pending.slice(0, newline + 1)); out.write(safe); all += safe; pending = pending.slice(newline + 1); } });
      flushes.push(() => { const safe = redact(pending); out.write(safe); all += safe; });
    }
    const exitCode = await new Promise(resolveRun => {
      child.once('error', () => resolveRun(1));
      child.once('close', code => resolveRun(code ?? 1));
    });
    flushes.forEach(flush => flush());
    let metrics = new Map(), validReport = false;
    try {
      const report = JSON.parse(readFileSync(timingFile, 'utf8'));
      metrics = new Map(report.map(record => [record.file, record]));
      validReport = metrics.size === report.length && metrics.size === expectedFiles.length &&
        expectedFiles.every(file => {
          const record = metrics.get(file);
          return record && [record.passed, record.skipped, record.failed, record.testMs].every(n => Number.isSafeInteger(n) && n >= 0);
        });
    } catch { /* Missing or malformed metrics must fail closed. */ }
    if (!validReport) console.error('Incomplete Playwright file report for ' + label);
    const groups = expectedFiles.map(file => {
      const { passed, skipped, failed, testMs } = validReport ? metrics.get(file) : { passed: 0, skipped: 0, failed: 0, testMs: 0 };
      return { file, exitCode: passed > 0 && failed === 0 ? 0 : 1, passed, skipped, testMs };
    });
    const blocked = blockedRequests();
    const failed = exitCode !== 0 || blocked > 0 || !validReport || groups.some(group => group.exitCode !== 0);
    if (failed) {
      // Only already-redacted diagnostics, never raw browser artifacts.
      console.error(all);
      if (blocked) console.error('Mocked browser lane encountered ' + blocked + ' blocked or unavailable frontend requests.');
      for (const group of groups.filter(group => group.exitCode !== 0)) {
        const prefix = process.env.GITHUB_ACTIONS === 'true' ? '::error file=frontend/e2e/' + group.file + '::' : '';
        console.error(prefix + 'Browser spec failed or had no passing tests: ' + group.file);
      }
    }
    return { label, exitCode: failed ? 1 : 0, playwrightMs: elapsed(start), ...lifecycle, groups };
  } finally {
    rmSync(resultsDir, { recursive: true, force: true });
  }
}
const batches = [];
// Windows keeps an independent native process per spec for worker stability.
const mocked = canBatchMocked ? files.filter(file => mockedSpecs.has(file)) : [];
if (mocked.length) {
  const proxy = await openMockedFrontend();
  try {
    const mockEnv = { ...env, SREZ_E2E_BASE_URL: proxy.origin, SREZ_PUBLIC_E2E_URL: proxy.origin };
    for (const key of Object.keys(mockEnv)) {
      if (/^SREZ_(?:.*_E2E(?:_LIVE)?|EXPIRY_DB|QA_PROJECT)$/.test(key)) delete mockEnv[key];
    }
    batches.push(await runGroup('mocked', mocked, mockEnv, { restartMs: 0, healthMs: 0 }, proxy.blockedRequests));
  } finally {
    await proxy.close();
  }
}
for (const file of files.filter(file => !mocked.includes(file))) {
  const lifecycle = await restartQAApp();
  const batch = await runGroup(file, [file], env, lifecycle);
  // Keep the former per-file exit-code semantics for live invocations.
  batch.groups[0].exitCode = batch.exitCode;
  batches.push(batch);
}
const scrub = dir => { try { for (const e of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, e.name); if (e.isDirectory()) scrub(path); else if (/\.(md|json|txt)$/.test(e.name)) { const raw = readFileSync(path, 'utf8'), safe = redact(raw); if (safe !== raw) writeFileSync(path, safe); } } } catch (error) { if (error.code !== 'ENOENT') throw error; } };
scrub(resolve(frontend, 'test-results'));
const groups = batches.flatMap(batch => batch.groups);
const timings = batches.map(({ label, exitCode, playwrightMs, restartMs, healthMs }) => ({ label, exitCode, playwrightMs, restartMs, healthMs }));
const summary = { scope, exitCode: batches.some(batch => batch.exitCode !== 0) ? 1 : 0, passed: groups.reduce((sum, r) => sum + r.passed, 0), groups, timings, log };
writeFileSync(resolve(root, `mvp-browser-${scope}.results.json`), JSON.stringify(summary, null, 2));
await new Promise(resolveEnd => out.end(resolveEnd));
console.log(JSON.stringify(summary)); process.exitCode = summary.exitCode;
