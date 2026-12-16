import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const specFile = 'crm-workspace.spec.ts';
const requiredTitles = [
  ['crm_staff cannot open CRM or call its API when CRM is enabled'],
  ['crm_foreign cannot open CRM or call its API when CRM is enabled'],
  [
    'owner connects a local MoySklad fixture and previews an atomic snapshot on desktop and mobile',
    'owner synchronizes MoySklad, resolves prices, and imports drafts on the local fixture',
  ],
];

export function verifyCRMReport(report) {
  const { suites, stats, errors } = report ?? {};
  if (!Array.isArray(suites) || suites.length !== 1 || suites[0]?.file !== specFile ||
      !Array.isArray(suites[0].specs) || suites[0].suites?.length ||
      !Array.isArray(errors) || errors.length) {
    throw Error('Expected a complete Playwright report for the dedicated CRM suite');
  }
  const specs = suites[0].specs;
  const titles = specs.map(spec => spec?.title);
  if (specs.length !== requiredTitles.length ||
      !requiredTitles.every(aliases => titles.filter(title => aliases.includes(title)).length === 1)) {
    throw Error('The dedicated CRM report is missing or duplicating a required scenario');
  }
  for (const { title, file, ok, tests } of specs) {
    const test = tests?.[0];
    if (file !== specFile || ok !== true || tests?.length !== 1 ||
        test?.expectedStatus !== 'passed' || test?.status !== 'expected' ||
        test?.results?.length !== 1 || test.results[0]?.retry !== 0 ||
        test.results[0]?.status !== 'passed') {
      throw Error('CRM scenario did not pass exactly once: ' + title);
    }
  }
  if (stats?.expected !== requiredTitles.length || stats.skipped !== 0 ||
      stats.unexpected !== 0 || stats.flaky !== 0) {
    throw Error('The CRM report does not record three clean passes');
  }
  return titles;
}

const bitrix24Spec = 'bitrix24.spec.ts';
const bitrix24Titles = [
  'Bitrix24 desktop: coexistence, credential check and rotation, pause and resume',
  'Bitrix24 mobile: invalid key, local discovery and cancel without saving',
];

export function verifyBitrix24Report(report) {
  const { suites, stats, errors } = report ?? {};
  const suite = suites?.[0];
  const specs = suite?.specs;
  if (!Array.isArray(suites) || suites.length !== 1 || suite.file !== bitrix24Spec ||
      !Array.isArray(specs) || specs.length !== bitrix24Titles.length || suite.suites?.length ||
      !Array.isArray(errors) || errors.length ||
      stats?.expected !== bitrix24Titles.length || stats.skipped !== 0 ||
      stats.unexpected !== 0 || stats.flaky !== 0) {
    throw Error('Expected exactly two clean Bitrix24 browser scenarios and zero skips');
  }
  for (const title of bitrix24Titles) {
    const matches = specs.filter(spec => spec.title === title);
    const spec = matches[0];
    const test = spec?.tests?.[0];
    if (matches.length !== 1 || spec.file !== bitrix24Spec || spec.ok !== true ||
        spec.tests?.length !== 1 || test?.expectedStatus !== 'passed' || test?.status !== 'expected' ||
        test.results?.length !== 1 || test.results[0].status !== 'passed' || test.results[0].retry !== 0) {
      throw Error('Bitrix24 browser scenario did not pass exactly once: ' + title);
    }
  }
  return bitrix24Titles.slice();
}

const fileImportTitles = [
  'desktop CSV maps custom columns, resolves a price conflict and downloads the report',
  'validation-only preview offers a report without creating a job',
  'XLSX template groups three variants and creates a draft without CRM',
];

export function verifyFileImportReport(report) {
  const { suites, stats, errors } = report ?? {};
  if (!Array.isArray(suites) || suites.length !== 1 ||
      suites[0]?.file !== 'product-file-import.spec.ts' ||
      !Array.isArray(suites[0].specs) || !Array.isArray(suites[0].suites) ||
      !Array.isArray(errors) || errors.length) {
    throw Error('Expected a complete Playwright report for the dedicated file import suite');
  }
  const specs = [];
  const collect = suite => {
    specs.push(...(suite.specs ?? []));
    for (const nested of suite.suites ?? []) collect(nested);
  };
  collect(suites[0]);
  const titles = specs.map(spec => spec?.title);
  if (specs.length !== fileImportTitles.length ||
      fileImportTitles.some(title => titles.filter(candidate => candidate === title).length !== 1)) {
    throw Error('The dedicated file import report is missing or duplicating a required scenario');
  }
  for (const { title, file, ok, tests } of specs) {
    const test = tests?.[0];
    if (file !== 'product-file-import.spec.ts' || ok !== true || tests?.length !== 1 ||
        test?.expectedStatus !== 'passed' || test?.status !== 'expected' ||
        test?.results?.length !== 1 || test.results[0]?.retry !== 0 ||
        test.results[0]?.status !== 'passed') {
      throw Error('File import scenario did not pass exactly once: ' + title);
    }
  }
  if (stats?.expected !== fileImportTitles.length || stats.skipped !== 0 ||
      stats.unexpected !== 0 || stats.flaky !== 0) {
    throw Error('The file import report does not record three clean passes and zero skips');
  }
  return titles;
}

const exec = promisify(execFile);
const workspace = fileURLToPath(new URL('../', import.meta.url));
const frontend = join(workspace, 'frontend');
const frontendOrigin = 'http://localhost:5176';
const backendAddress = '127.0.0.1:8086';
const windows = process.platform === 'win32';
const dockerHost = windows ? 'npipe:////./pipe/dockerDesktopLinuxEngine' : 'unix:///var/run/docker.sock';

function start(command, args, options) {
  const child = spawn(command, args, { ...options, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let closed = false;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => { output = (output + chunk).slice(-16_384); });
  }
  const done = new Promise(resolveDone => {
    child.once('error', () => { closed = true; resolveDone(null); });
    child.once('close', code => { closed = true; resolveDone(code); });
  });
  return {
    done,
    ready(marker) {
      if (closed) throw Error(command + ' stopped before the CRM fixture was ready');
      return output.includes(marker);
    },
    async stop() {
      if (closed) return;
      const terminate = (signal) => {
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      };
      if (windows) {
        await exec('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000 }).catch(error => {
          if (!closed) throw error;
        });
      } else {
        terminate('SIGINT');
        await Promise.race([done, sleep(5000, undefined, { ref: false })]);
        if (!closed) terminate('SIGKILL');
      }
      await Promise.race([done, sleep(2000, undefined, { ref: false })]);
      if (!closed) throw Error('Could not stop ' + command);
    },
  };
}

async function waitFor(label, check, signal) {
  const deadline = Date.now() + 60_000;
  do {
    signal.throwIfAborted();
    if (await check()) return;
    await sleep(250, undefined, { signal });
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + label);
}

async function runCRM(mode = 'crm') {
  if (mode !== 'crm' && mode !== 'file-import' && mode !== 'bitrix24') throw Error('Unknown isolated browser fixture');
  const fileImport = mode === 'file-import';
  const bitrix24 = mode === 'bitrix24';
  const temporary = await mkdtemp(join(tmpdir(), 'srez-crm-qa-'));
  const db = 'srez_crm_fixture';
  const container = 'srez-crm-qa-' + randomUUID();
  const password = randomBytes(24).toString('hex');
  const binary = join(temporary, windows ? 'crm-fixture.exe' : 'crm-fixture');
  const reportPath = join(temporary, 'playwright.json');
  const osVariables = /^(PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|APPDATA|LOCALAPPDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|PROGRAMDATA|ALLUSERSPROFILE|TMPDIR|TEMP|TMP|LANG|LC_[A-Z_]+|TZ)$/i;
  const runtime = Object.fromEntries(Object.entries(process.env).filter(([key]) => osVariables.test(key)));
  const signalController = new AbortController();
  const { signal } = signalController;
  const cancel = () => signalController.abort(Error('CRM QA was interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const docker = (args, options = {}) => exec('docker', ['--host', dockerHost, ...args], {
    timeout: 10_000,
    ...options,
    env: { ...runtime, DOCKER_CONTEXT: '', DOCKER_HOST: '', DOCKER_CONFIG: temporary, ...options.env },
  });
  const processes = [];
  let containerRequested = false;
  try {
    await docker(['info', '--format', '{{.ServerVersion}}'], { signal });
    await exec('go', ['test', '-c', '-tags', 'crm_workspace_fixture', '-o', binary, './internal/integration/moysklad'],
      { cwd: workspace, env: runtime, signal, timeout: 240_000 });
    containerRequested = true;
    await docker(['run', '--detach', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data',
      '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB', 'postgres:16-alpine'],
    { signal, timeout: 120_000, env: { POSTGRES_PASSWORD: password, POSTGRES_DB: db } });
    const portBinding = await docker(['port', container, '5432/tcp'], { signal });
    const port = /^127\.0\.0\.1:(\d{1,5})$/.exec(portBinding.stdout.trim())?.[1];
    if (!port) throw Error('The disposable PostgreSQL container has no isolated loopback port');
    await waitFor('PostgreSQL', async () => {
      try {
        await docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', db], { signal });
        return true;
      } catch (error) {
        if (typeof error.code === 'number' && error.code <= 2) return false;
        throw error;
      }
    }, signal);

    const backend = start(binary, ['-test.run=^TestCRMWorkspaceFixture$', '-test.v', '-test.timeout=6m'], {
      cwd: workspace,
      env: {
        ...runtime, GIN_MODE: 'release',
        TEST_DATABASE_URL: 'postgres://postgres:' + password + '@127.0.0.1:' + port + '/' + db + '?sslmode=disable',
        SREZ_CRM_FIXTURE_ADDR: backendAddress, SREZ_CRM_FIXTURE_ORIGIN: frontendOrigin,
        ...(fileImport ? { SREZ_CRM_FIXTURE_DISABLED: '1', SREZ_FILE_IMPORT_E2E: '1' } : {}),
        ...(bitrix24 ? { SREZ_BITRIX24_SIMULATOR: 'true' } : {}),
      },
    });
    processes.push(backend);
    await waitFor('Go CRM fixture', () => backend.ready('CRM_WORKSPACE_FIXTURE_READY http://' + backendAddress), signal);

    const web = start(process.execPath, [join(frontend, 'node_modules/vite/bin/vite.js')], {
      cwd: frontend,
      env: { ...runtime, NO_COLOR: '1', SREZ_FRONTEND_PORT: '5176', SREZ_API_TARGET: 'http://' + backendAddress },
    });
    processes.push(web);
    await waitFor('CRM frontend and health endpoint', async () => {
      if (!web.ready(frontendOrigin)) return false;
      try {
        const response = await fetch(frontendOrigin + '/api/health', { signal: AbortSignal.timeout(1500) });
        return response.ok && (await response.json()).status === 'ok';
      } catch {
        return false;
      }
    }, signal);

    const playwright = start(process.execPath, [join(frontend, 'node_modules/@playwright/test/cli.js'), 'test',
        (fileImport ? 'product-file-import\\.spec\\.ts$' : bitrix24 ? 'bitrix24\\.spec\\.ts$' : 'crm-workspace\\.spec\\.ts$'),
        '--reporter=json', '--retries=0', '--output=' + join(temporary, 'results')],
    {
      cwd: frontend,
      env: {
        ...runtime, CI: '1',
        ...(fileImport ? { SREZ_FILE_IMPORT_E2E: '1' } : bitrix24 ?
          { SREZ_BITRIX24_SIMULATOR: 'true', SREZ_BITRIX24_E2E: '1' } : { SREZ_CRM_E2E: '1' }),
        SREZ_E2E_BASE_URL: frontendOrigin,
        SREZ_CRM_FIXTURE_ORIGIN: frontendOrigin, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
      },
    });
    processes.push(playwright);
    const exitCode = await Promise.race([
      playwright.done,
      sleep(240_000, undefined, { signal, ref: false }).then(() => { throw Error('CRM Playwright timed out'); }),
    ]);
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    // The disposable fixture is removed below. Keep the failed assertion's
    // location for diagnosis, without printing requests or form contents.
    if (bitrix24 && exitCode !== 0) {
      for (const spec of report.suites?.[0]?.specs ?? []) {
        const result = spec.tests?.[0]?.results?.[0];
        if (result?.status === 'passed') continue;
        const line = result?.error?.location?.line ?? spec.line;
        console.error(bitrix24Spec + ':' + line, result?.status ?? 'missing', spec.title);
      }
    }
    const titles = fileImport ? verifyFileImportReport(report) : bitrix24 ? verifyBitrix24Report(report) : verifyCRMReport(report);
    if (exitCode !== 0) throw Error('Playwright exited unsuccessfully despite the CRM report');
    console.log(JSON.stringify({ suite: fileImport ? 'file-import' : bitrix24 ? 'bitrix24-simulator' : 'CRM-on', passed: titles.length, skipped: 0, scenarios: titles }));
  } finally {
    const cleanups = await Promise.allSettled(processes.reverse().map(child => child.stop()));
    try {
      if (containerRequested) {
        await docker(['rm', '-f', container]).catch(error => {
          if (!String(error.stderr).includes('No such container')) throw error;
        });
      }
    } finally {
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
      await rm(temporary, { recursive: true, force: true });
    }
    if (cleanups.some(result => result.status === 'rejected')) throw Error('CRM QA process cleanup failed');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCRM(process.argv[2] ?? 'crm').catch(error => {
    console.error('Browser fixture QA failed:', (error.message || '').split('\n')[0]);
    process.exitCode = 1;
  });
}
