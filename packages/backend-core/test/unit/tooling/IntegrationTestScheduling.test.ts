import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadConfigLayersFromFiles } from '../../../src/config/config.js';
import { mochaOptions } from '../../run-integration-tests.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);

interface Selection {
  files: string[];
  parallel?: boolean;
  jobs?: number;
  timeout: number;
}

// Use the installed Mocha collector, not a second implementation of its globs.
// The child only discovers files; it never imports tests or starts fixtures.
function selection(group?: 'serial' | 'parallel'): Selection {
  const source = `
    import { createRequire } from 'node:module';
    import { integrationRuns, mochaOptions } from './test/run-integration-tests.ts';
    const require = createRequire(import.meta.url);
    const { loadOptions } = require('mocha/lib/cli/options.cjs');
    const collect = require('mocha/lib/cli/collect-files.cjs');
    const group = process.argv[1];
    const args = group
      ? [...mochaOptions, ...integrationRuns[group]]
      : ['--no-config', '--extension', 'ts', '--exclude', 'test/unit/**/*.test.ts', 'test/**/*.test.ts'];
    const options = loadOptions(['--no-package', ...args]);
    const { files } = collect({ ...options, file: options.file ?? [], ignore: options.ignore ?? [], spec: options._ });
    console.log(JSON.stringify({ files, parallel: options.parallel, jobs: options.jobs, timeout: options.timeout }));
  `;
  const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', source, ...(group ? [group] : [])], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });

  return JSON.parse(output) as Selection;
}

describe('Integration test scheduling coverage', function () {
  this.timeout(10_000);

  it('partitions every original test file exactly once and keeps resource-sensitive files serial', () => {
    const original = selection();
    const serial = selection('serial');
    const parallel = selection('parallel');
    const scheduled = [...serial.files, ...parallel.files];

    assert(serial.files.length > 0 && parallel.files.length > 0);
    assert.equal(new Set(scheduled).size, scheduled.length, 'No duplicate test execution');
    assert.deepEqual(new Set(scheduled), new Set(original.files), 'No skipped or extra files');
    for (const file of ['SubagentProgress.integration.test.ts', 'SubagentMultiuserLoad.integration.test.ts', 'WorkspaceReconnect.integration.test.ts'])
      assert(serial.files.some(path => path.endsWith(file)), `${file} must not compete with another fixture`);
    assert(!serial.parallel, 'Shared-resource suites remain serial');
    assert.equal(parallel.parallel, true);
    assert.equal(parallel.jobs, 2, 'Bound concurrency on the existing runner');
    assert.equal(serial.timeout, 10_000);
    assert.equal(parallel.timeout, serial.timeout);
  });

  it('keeps Mocha options from overriding the backend test config', () => {
    const config = loadConfigLayersFromFiles({ basePath: root, envName: 'test', argv: mochaOptions });

    assert(Object.hasOwn(config, 'objectStorage'));
    assert(Object.hasOwn(config, 'logging'));
  });

  it('keeps both groups inside the original combined unit/integration coverage command', () => {
    const { scripts } = require('../../../package.json') as { scripts: Record<string, string> };

    assert.equal(scripts.test, 'yarn test:unit && yarn test:integration');
    assert(scripts['test:integration'].endsWith('node --import tsx test/run-integration-tests.ts'));
    assert.equal(scripts['test:integration:serial'], 'yarn test:integration serial "$@"');
    assert.equal(scripts['test:integration:parallel'], 'yarn test:integration parallel "$@"');
    assert.equal(scripts.coverage, 'nyc --reporter=lcov --reporter=html yarn test');
  });
});
