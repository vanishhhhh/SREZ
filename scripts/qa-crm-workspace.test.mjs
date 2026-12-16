import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyCRMReport, verifyBitrix24Report } from './qa-crm-workspace.mjs';

const file = 'crm-workspace.spec.ts';
const ownerSync = 'owner connects a local MoySklad fixture and previews an atomic snapshot on desktop and mobile';
const ownerImport = 'owner synchronizes MoySklad, resolves prices, and imports drafts on the local fixture';

function report(owner = ownerSync) {
  const titles = [
    'crm_staff cannot open CRM or call its API when CRM is enabled',
    'crm_foreign cannot open CRM or call its API when CRM is enabled',
    owner,
  ];
  return {
    suites: [{
      file,
      specs: titles.map(title => ({
        file, title, ok: true,
        tests: [{ expectedStatus: 'passed', status: 'expected', results: [{ status: 'passed', retry: 0 }] }],
      })),
    }],
    errors: [],
    stats: { expected: 3, skipped: 0, unexpected: 0, flaky: 0 },
  };
}

test('requires clean passes for the CRM sync and stacked import suites', () => {
  assert.equal(verifyCRMReport(report()).at(-1), ownerSync);
  assert.equal(verifyCRMReport(report(ownerImport)).at(-1), ownerImport);
});

test('requires both Bitrix24 scenarios to pass once on the isolated fixture', () => {
  const data = report();
  const suite = data.suites[0];
  data.stats.expected = 2;
  suite.file = 'bitrix24.spec.ts';
  suite.specs.pop();
  for (const spec of suite.specs) spec.file = suite.file;
  suite.specs[0].title = 'Bitrix24 desktop: coexistence, credential check and rotation, pause and resume';
  suite.specs[1].title = 'Bitrix24 mobile: invalid key, local discovery and cancel without saving';
  assert.equal(verifyBitrix24Report(data).length, 2);
  assert.throws(() => verifyBitrix24Report(report()));
  for (const change of [
    copy => { copy.suites[0].specs.pop(); },
    copy => { copy.suites[0].specs[1].title = suite.specs[0].title; },
    copy => { copy.suites[0].specs[0].tests[0].results[0].retry = 1; },
    copy => { copy.suites[0].specs[1].tests[0].status = 'skipped'; },
    copy => { copy.stats.flaky = 1; },
  ]) {
    const copy = structuredClone(data);
    change(copy);
    assert.throws(() => verifyBitrix24Report(copy));
  }
});

test('rejects empty reports and missing or substituted CRM scenarios', () => {
  assert.throws(() => verifyCRMReport(undefined));
  assert.throws(() => verifyCRMReport({ suites: [] }));
  const missing = report();
  missing.suites[0].specs.pop();
  assert.throws(() => verifyCRMReport(missing), /missing or duplicating/);
  const substituted = report();
  substituted.suites[0].specs[2].title = 'owner sees that CRM is disabled in the default QA workspace';
  assert.throws(() => verifyCRMReport(substituted), /missing or duplicating/);
});

test('rejects a partial pass even when Playwright exits successfully', () => {
  const partial = report();
  const { specs } = partial.suites[0];
  specs[2].tests[0].status = 'skipped';
  specs[2].tests[0].results[0].status = 'skipped';
  partial.stats = { expected: 2, skipped: 1, unexpected: 0, flaky: 0 };
  assert.throws(() => verifyCRMReport(partial), /did not pass exactly once/);
  const allSkipped = report();
  for (const spec of allSkipped.suites[0].specs) spec.tests[0].results = [];
  allSkipped.stats = { expected: 0, skipped: 3, unexpected: 0, flaky: 0 };
  assert.throws(() => verifyCRMReport(allSkipped), /did not pass exactly once/);
});

test('rejects retries, expected failures, and inconsistent results', () => {
  const retried = report();
  retried.suites[0].specs[0].tests[0].results.unshift({ status: 'failed', retry: 0 });
  assert.throws(() => verifyCRMReport(retried), /did not pass exactly once/);
  const expectedFailure = report();
  const [scenario] = expectedFailure.suites[0].specs[0].tests;
  scenario.expectedStatus = 'failed';
  scenario.results[0].status = 'failed';
  assert.throws(() => verifyCRMReport(expectedFailure), /did not pass exactly once/);
  const inconsistent = report();
  inconsistent.stats.skipped = 1;
  assert.throws(() => verifyCRMReport(inconsistent), /does not record three clean passes/);
});
