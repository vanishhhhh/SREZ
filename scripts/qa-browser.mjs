import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
if (!['all', 'wishlists', 'seller', 'buyer', 'auth', 'public', 'email-verification', 'password-recovery', ...Object.keys(dedicatedSpecs)].includes(scope)) throw Error('Unknown QA browser scope');
const redact = text => text.replace(/((?:\/api)?\/wishlists\/shared\/|\/w\/)[A-Za-z0-9_-]+/g, '$1[redacted]')
  .replace(/([#?&]token=)[A-Za-z0-9_%+-]+/g, '$1[redacted]')
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-jwt]')
  .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, '[redacted-secret]')
  .replace(/((?:authorization|set-cookie|cookie):)[^\r\n]*/gi, '$1 [redacted]');
const qaProject = process.env.SREZ_QA_PROJECT || 'srez-mvp-qa';
if (!/^srez-[a-z0-9]+(?:-[a-z0-9]+)*-qa$/.test(qaProject)) throw Error('Expected an isolated SREZ Compose QA project');
const env = { ...process.env, SREZ_QA_PROJECT: qaProject, CI: '1', SREZ_E2E_BASE_URL: 'http://localhost:5175', SREZ_PUBLIC_E2E_URL: 'http://localhost:5175', SREZ_AUTH_E2E_LIVE: '1', SREZ_PUBLIC_E2E_LIVE: '1', SREZ_BUYER_E2E_LIVE: '1', SREZ_MVP_E2E_LIVE: '1', SREZ_EXPIRY_DB: `${qaProject}-db-1` };
if (scope === 'inventory-reconciliation') env.SREZ_INVENTORY_QA_E2E = '1';
const cli = resolve(frontend, 'node_modules/@playwright/test/cli.js');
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
  const container = qaContainer('app');
  // Each spec gets its own in-memory auth/IP window. Keep the actual limiter,
  // all account/IP quotas in PostgreSQL, sessions, media and volumes intact.
  // A container restart retains its address and avoids recreating DB/services.
  const restarted = spawnSync('docker', ['restart', '--timeout', '10', container], { encoding: 'utf8', timeout: 20000 });
  if (restarted.status !== 0) throw Error('Isolated QA app restart failed');
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://localhost:5175/api/health', { signal: AbortSignal.timeout(1500), cache: 'no-store' });
      if (response.ok && (await response.json()).status === 'ok') return;
    } catch { /* Wait for startup and proxy readiness, never retry test actions. */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 200));
  }
  throw Error('Isolated QA app did not become ready through the frontend proxy');
}
let files;
if (scope === 'all') {
  // Discover every active spec, then give each its own native process. This
  // avoids Windows worker reuse fast-fails without skipping/retrying tests.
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
  const dedicated = new Set(['crm-workspace.spec.ts', 'bitrix24.spec.ts', ...Object.values(dedicatedSpecs)]);
  for (const required of ['crm-disabled.spec.ts', ...dedicated]) {
    if (!discovered.has(required)) throw Error('Missing required browser spec: ' + required);
  }
  files = [...discovered].filter(file => !dedicated.has(file));
  const specPath = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_.-]+\.spec\.ts$/;
  if (!files.length || files.some(file => !specPath.test(file))) throw Error('Unexpected spec discovery');
  // Only an explicit CLI argument may narrow a full run. Each runner discovers
  // the same sorted paths, including new specs, independently of filesystem order.
  if (process.argv[3] !== undefined) {
    const shard = /^--shard=([1-9]\d*)\/([1-9]\d*)$/.exec(process.argv[3]);
    if (!shard || +shard[1] > +shard[2] || +shard[2] > files.length) throw Error('Invalid browser shard');
    files = files.sort().filter((_, index) => index % +shard[2] === +shard[1] - 1);
  }
  if (listOnly) {
    writeFileSync(1, JSON.stringify({ regular: files, dedicated: [...dedicated] }, null, 2) + '\n');
    process.exit(0);
  }
} else files = [scope + '.spec.ts'];
qaContainer('frontend', '5175');
qaContainer('mailpit', '18025');
qaContainer('db');
const log = resolve(root, `mvp-browser-${scope}.log`), out = createWriteStream(log);
const results = [];
for (const file of files) {
  await restartQAApp();
  out.write(`\nQA group: ${file}\n`);
  const result = await new Promise(resolveRun => {
    // Playwright CLI filters are regexes over absolute paths, not literal file names.
    const path = resolve(frontend, 'e2e', file).replaceAll('\\', '/');
    const filter = '/^' + path.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '$/';
    // Keep sibling output directories so foo.spec.ts cannot clean foo/bar.spec.ts.
    const output = resolve(frontend, 'test-results', scope + '-' + file.replaceAll('/', '+').replace(/\.spec\.ts$/, ''));
    const child = spawn(process.execPath, [cli, 'test', filter, '--forbid-only', '--reporter=list', '--output=' + output], { cwd: frontend, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let all = ''; const flushes = [];
    for (const stream of [child.stdout, child.stderr]) {
      let pending = ''; stream.setEncoding('utf8');
      stream.on('data', chunk => { pending += chunk; let newline; while ((newline = pending.indexOf('\n')) >= 0) { const safe = redact(pending.slice(0, newline + 1)); out.write(safe); all += safe; pending = pending.slice(newline + 1); } });
      flushes.push(() => { const safe = redact(pending); out.write(safe); all += safe; });
    }
    child.on('error', () => resolveRun({ file, exitCode: 1, passed: 0 }));
    child.on('close', code => {
      flushes.forEach(flush => flush());
      const plain = all.replace(/\u001b\[[0-9;]*m/g, '');
      const passed = [...plain.matchAll(/^\s*(\d+) passed\b/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
      if(code!==0||passed===0)console.error(all);
      resolveRun({ file, exitCode: code ?? 1, passed });
    });
  });
  // The CI runner has no access to local log files after failure. Emit only
  // already-redacted diagnostics; do not upload private browser artifacts.
  if (result.exitCode !== 0 || result.passed === 0) {
    const reason = result.exitCode !== 0 ? 'Browser spec failed' : 'No browser tests passed';
    const prefix = process.env.GITHUB_ACTIONS === 'true' ? '::error file=frontend/e2e/' + file + '::' : '';
    console.error(prefix + reason + ': ' + file + '. See sanitized output above.');
  }
  results.push(result);
}
const scrub = dir => { try { for (const e of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, e.name); if (e.isDirectory()) scrub(path); else if (/\.(md|json|txt)$/.test(e.name)) { const raw = readFileSync(path, 'utf8'), safe = redact(raw); if (safe !== raw) writeFileSync(path, safe); } } } catch (error) { if (error.code !== 'ENOENT') throw error; } };
scrub(resolve(frontend, 'test-results'));
const summary = { scope, exitCode: results.some(r => r.exitCode !== 0 || r.passed === 0) ? 1 : 0, passed: results.reduce((sum, r) => sum + r.passed, 0), groups: results, log };
writeFileSync(resolve(root, `mvp-browser-${scope}.results.json`), JSON.stringify(summary, null, 2));
await new Promise(resolveEnd => out.end(resolveEnd));
console.log(JSON.stringify(summary)); process.exitCode = summary.exitCode;
