import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const sandboxInventory = [
  'OrderInventoryMixedMultiBrand', 'OrderInventoryCheckoutRollback',
  'OrderInventoryConcurrentCheckoutAndStockPatch', 'OrderInventoryDemoIsolation',
  'OrderInventoryCheckoutVsCorrection', 'OrderInventoryTwoActiveBrands',
  'OrderInventoryCatalogDeletionRace', 'OrderInventoryProjectionMismatchRollsBack',
  'OrderInventoryPaymentRaces', 'FulfillmentLifecycleAndTenantBoundaries',
  'FulfillmentRefundVsHandover', 'FulfillmentRefusesUncertainFinancialEvidence',
  'FulfillmentOperatorShipmentAndRecipient', 'FulfillmentCancellationAfterAllocationAlreadyReleased',
  'FulfillmentRecipientHTTPExpiryAndRevocation', 'Dashboard', 'DashboardCheckoutLockIndependence', 'OrderFinanceEvidence',
  'PersonalStatistics',
];
const activation = [
  'InventoryReconciliationDrainAndApproval', 'InventoryReconciliationAgainstPaymentAndCheckout',
  'InventoryReconciliationCheckoutRace', 'InventoryReconciliationVsLegacyCleanup',
  'InventoryReconciliationDemoGate', 'FulfillmentLegacyResolutionUnlocksReconciliation',
];
const plan = {
  commerce: { database: 'srez_payments_sandbox', tests: ['PromocodeCommerceSettlement', 'PromocodeCommerceTerminalRecovery', 'PromocodeCommerceUpgradeFrom040', 'PromocodeCommerceQuotaRollbackAndLate', 'PromocodeCommerceFirstOnlyAndStale', 'PromocodeCommerceFirstOnlyConcurrentLegacy', 'PromocodeCommerceDeactivationWait', 'PromocodeCommercePersonalLimitAndMissingHold', 'PromocodeCommercePaymentRaces', 'HTTPPromocodeCommerceMultiBrand'], packages: ['./internal/storage/postgresql', './internal/handler'], flags: { TEST_DISPOSABLE_ACTIVE_INVENTORY: '1' } },
  payment: { database: 'srez_payments_sandbox', tests: ['SandboxPaymentLifecycle', 'SandboxLateSuccessCreatesOneRefund', 'PaymentRacesReservationRelease', 'RefundOperatorAudit', 'PaymentClaimsOnlyNextOperation'] },
  inventory: { database: 'srez_payments_sandbox', tests: sandboxInventory, flags: { TEST_DISPOSABLE_ACTIVE_INVENTORY: '1' } },
  'inventory-ordinary': { database: 'postgres', tests: ['OrderInventoryOrdinaryExecutionBoundary'], flags: { TEST_DISPOSABLE_ACTIVE_INVENTORY: '1', TEST_DISPOSABLE_ORDINARY_INVENTORY: '1' } },
  activation: { database: 'srez_inventory_qa', tests: activation, flags: { TEST_INVENTORY_QA_ROLE: '1' } },
  recovery: { database: 'srez_payments_sandbox', tests: ['PaymentRecoveryAudit', 'PromocodeCommerceRecovery', 'FulfillmentEvidenceVerifierPrivileges'], flags: { TEST_DISPOSABLE_PAYMENT_ROLES: '1' } },
};

if (process.argv[2] === 'exclude') {
  console.log('^TestPostgres(' + Object.values(plan).flatMap(({ tests }) => tests).join('|') + ')$');
} else {
  const name = process.argv[2];
  // Focused regression run. This must not remove tests from the full suite.
  plan['platform-fixtures'] = {
    database: 'srez_payments_sandbox',
    packages: ['./scripts/market02'],
    tests: ['FixtureRoles'],
    options: ['-tags=marketqa'],
  };
  plan['platform-admin'] = {
    database: 'srez_payments_sandbox',
    packages: ['./internal/handler', './internal/storage/postgresql'],
    tests: [
      'PlatformAdminHTTP', 'DashboardHTTP', 'HTTPProductVariantManagement', 'HTTPFulfillmentPrivacy',
      'Dashboard', 'DashboardCheckoutLockIndependence', 'OrderFinanceEvidence', 'RefundOperatorAudit',
      'BrandOrdersBackfillPreservesMissingHistoricalBrand', 'HTTPPromocodeCommerceMultiBrand',
    ],
    flags: { TEST_DISPOSABLE_ACTIVE_INVENTORY: '1' },
    options: ['-timeout=480s'],
  };
  // Extra tagged coverage. Keep the untagged regression tests in the full run.
  plan['crm-simulator'] = {
    database: 'srez_crm_fixture',
    tests: [
      'CRM09CUpgradePreservesMoySklad', 'CRMPortalIsolation', 'CRMBitrix24', 'CRMExport',
      'CRMConcurrentProviders', 'CRMRefundBeforePreview', 'CRMCheckoutDuringPortalOutage',
      'CRMTrial', 'CRMNewDestination', 'CRMBeforeDispatch', 'CRMApplicationRestart',
    ],
    options: ['-tags=crmqa', '-timeout=480s'],
    flags: { GIN_MODE: 'release', CRM_QA_PORT: '' },
  };
  const lane = plan[name];
  if (!Object.hasOwn(plan, name)) throw Error('Unknown PostgreSQL QA lane');
  const password = randomBytes(24).toString('hex');
  const run = (args, env = process.env) => spawnSync('docker', args, { env, encoding: 'utf8' });
  const result = run([
    'run', '--rm', '-d', '--tmpfs', '/var/lib/postgresql/data',
    '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB',
    'postgres:16-alpine',
  ], { ...process.env, POSTGRES_DB: lane.database, POSTGRES_PASSWORD: password });
  if (result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || result.signal || result.status;
    throw Error('Could not start disposable PostgreSQL: ' + String(detail).replaceAll(password, '[redacted]'));
  }
  const container = result.stdout.trim();
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      ready = run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0;
      if (!ready) await sleep(1000);
    }
    if (!ready) throw Error('Disposable PostgreSQL startup timed out');
    const port = run(['port', container, '5432/tcp']).stdout.trim().split(':').at(-1);
    if (!/^\d+$/.test(port)) throw Error('Missing PostgreSQL loopback port');
    const user = name === 'activation' ? 'qa_runtime' : 'postgres';
    if (name === 'activation') {
      const sql = `CREATE ROLE srez_inventory_activation_qa NOLOGIN;
        CREATE ROLE qa_runtime LOGIN PASSWORD '${password}';
        GRANT srez_inventory_activation_qa TO qa_runtime;
        ALTER DATABASE srez_inventory_qa OWNER TO qa_runtime;`;
      if (run(['exec', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql]).status !== 0) {
        throw Error('Could not provision isolated inventory role');
      }
    }
    const tests = lane.tests.map((test) => 'TestPostgres' + test);
    const output = spawnSync('go', [
      'test', '-race', '-json', '-count=1', ...(lane.options || ['-timeout=180s']),
      ...(lane.packages || ['./internal/storage/postgresql']), '-run', '^(' + tests.join('|') + ')$',
    ], {
      env: { ...process.env, ...lane.flags, TEST_DATABASE_URL: `postgres://${user}:${password}@127.0.0.1:${port}/${lane.database}?sslmode=disable` },
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    let skipped = false;
    const passed = new Set();
    for (const line of (output.stdout || '').split('\n')) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.Action === 'pass' && event.Test) passed.add(event.Test);
      if (event.Action === 'skip' && event.Test) skipped = true;
      if (event.Action === 'output' && event.Test) process.stdout.write(event.Output);
    }
    const missing = tests.filter((test) => !passed.has(test));
    if (output.status !== 0 || skipped || missing.length) {
      console.error(JSON.stringify({ lane: name, missing, skipped, status: output.status }));
      process.exitCode = 1;
    }
  } finally {
    run(['stop', container]);
  }
}
