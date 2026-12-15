import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';

// Keep only file-level counts and numeric durations in the report.
export default class TimingReporter {
  onBegin(config) {
    this.testDir = config.projects[0].testDir;
    this.files = new Map();
  }

  onTestEnd(test, result) {
    const file = relative(this.testDir, test.location.file).replaceAll('\\', '/');
    let metrics = this.files.get(file);
    if (!metrics) {
      metrics = { file, passed: 0, skipped: 0, failed: 0, testMs: 0 };
      this.files.set(file, metrics);
    }
    if (test.expectedStatus === 'passed' && result.status === 'passed') metrics.passed++;
    if (result.status === 'skipped') metrics.skipped++;
    if (result.status !== 'skipped' && test.expectedStatus !== result.status) metrics.failed++;
    metrics.testMs += result.duration;
  }

  onEnd() {
    writeFileSync(process.env.SREZ_QA_TIMING_FILE, JSON.stringify([...this.files.values()]));
  }
}
