import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compareAgainstBase,
  compareDocuments,
  isInitialAdoptionBase,
  removeOwnedBaseline,
  resolveComparisonBinary,
  resolveComparisonOutput,
  serviceDocuments,
  writeComparisonEvidence,
} from './compare.js';

const browserOwner = 'apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.ts';

const introducedOwners = {
  'code-worker': 'packages/backend-core/src/infrastructure/code/openapi/CodeWorker.openapi.ts',
  'code-tasks': 'packages/backend-core/src/infrastructure/code/openapi/CodeTasks.openapi.ts',
  'browser-startup': browserOwner,
  'cold-recovery-authority': 'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.openapi.ts',
  'cold-recovery-blob': 'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.openapi.ts',
};

const temporary = mkdtempSync(join(tmpdir(), 'gaia-oasdiff-check-'));
after(() => rmSync(temporary, { recursive: true, force: true }));
const binary = process.env.OASDIFF_BINARY ?? 'oasdiff';
const baseline = join(temporary, 'base');
const candidate = join(temporary, 'candidate');
const document = (path = '/items') => ({
  openapi: '3.1.1',
  info: { title: 'Compatibility fixture', version: 'test' },
  paths: { [path]: { get: { responses: { 200: { description: 'OK' } } } } },
});

test('owned baseline cleanup removes long dependency paths without changing Git configuration', () => {
  const root = join(temporary, 'cleanup-repository');
  mkdirSync(root);
  execFileSync('git', ['init', '--quiet', root]);
  writeFileSync(join(root, 'README.md'), 'Cleanup fixture');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'Fixture'], { cwd: root });
  execFileSync('git', ['config', '--local', 'core.longpaths', 'false'], { cwd: root });
  const temporaryRoot = realpathSync(tmpdir());
  const owned = mkdtempSync(join(temporaryRoot, 'gaia-openapi-baseline-'));
  const checkout = join(owned, 'checkout');
  execFileSync('git', ['worktree', 'add', '--detach', checkout, 'HEAD'], { cwd: root, stdio: 'pipe' });
  const dependency = join(checkout, 'node_modules', 'dependency', 'resources'.repeat(8),
    'types'.repeat(8), 'requests'.repeat(6), `${'generated-declaration'.repeat(3)}.d.ts`);
  assert(dependency.length > 260);
  mkdirSync(dirname(dependency), { recursive: true });
  writeFileSync(dependency, 'declare const value: string;');
  const log = join(temporary, 'long-path-cleanup.log');
  removeOwnedBaseline(root, temporaryRoot, owned, checkout, true, log);
  assert(!existsSync(owned));
  assert.equal(readFileSync(log, 'utf8'), '');
  assert.equal(execFileSync('git', ['config', '--local', 'core.longpaths'], { cwd: root, encoding: 'utf8' }).trim(), 'false');
  assert.equal(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' })
    .split('worktree ').length - 1, 1);
});

test('owned cleanup preserves diagnostic output and fails without deleting a rejected checkout', () => {
  const root = join(temporary, 'cleanup-not-a-repository');
  mkdirSync(root);
  const temporaryRoot = realpathSync(tmpdir());
  const owned = mkdtempSync(join(temporaryRoot, 'gaia-openapi-baseline-'));
  const checkout = join(owned, 'checkout');
  mkdirSync(checkout);
  const marker = join(checkout, 'preserved-evidence.txt');
  writeFileSync(marker, 'Cleanup must not continue after Git rejects removal.');
  const log = join(temporary, 'rejected-cleanup.log');
  assert.throws(() => removeOwnedBaseline(root, temporaryRoot, owned, checkout, true, log),
    error => error instanceof Error && error.message.includes(log));
  assert.match(readFileSync(log, 'utf8'), /not a git repository/i);
  assert.equal(readFileSync(marker, 'utf8'), 'Cleanup must not continue after Git rejects removal.');
  // This rejected fixture was never attached. Its exact owned path still passes
  // the normal filesystem guard when retiring the test's disposable marker.
  removeOwnedBaseline(root, temporaryRoot, owned, checkout, false, log);
});

test('a checker argument can only identify the installed compatibility checker', () => {
  for (const invalid of ['./oasdiff', '../oasdiff', '--version', 'oasdiff --version', process.execPath, temporary]) {
    assert.throws(() => resolveComparisonBinary(invalid), /installed oasdiff/);
  }
  assert.equal(resolveComparisonBinary(resolveComparisonBinary('oasdiff')), resolveComparisonBinary(binary));
});

test('the CLI refuses to redirect comparison evidence or choose a different executable', () => {
  const cli = fileURLToPath(new URL('./compare.ts', import.meta.url));
  const examples = [
    ['--output', 'artifacts/other-reports', 'Comparison reports are written to artifacts/openapi'],
    ['--oasdiff', process.execPath, 'Use the installed oasdiff executable'],
  ];
  for (const [flag, value, message] of examples) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, '--base', 'a'.repeat(40), flag, value], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(message), result.stderr);
  }
});

test('evidence writes preserve hard-link targets and support replacing ordinary reports', () => {
  const target = join(temporary, 'protected-target.txt');
  const report = join(temporary, 'linked-report.txt');
  writeFileSync(target, 'original');
  linkSync(target, report);
  assert.throws(() => writeComparisonEvidence(report, 'replacement'), /link or non-regular file/);
  assert.equal(readFileSync(target, 'utf8'), 'original');
  rmSync(report);
  writeComparisonEvidence(report, 'first');
  writeComparisonEvidence(report, 'second');
  assert.equal(readFileSync(report, 'utf8'), 'second');
  assert.equal(readFileSync(target, 'utf8'), 'original');
});

test('evidence writes refuse symbolic links without modifying their targets', (context) => {
  const target = join(temporary, 'symlink-target.txt');
  const report = join(temporary, 'symlink-report.txt');
  writeFileSync(target, 'original');
  try {
    symlinkSync(target, report, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    context.skip('Creating file symlinks requires Windows Developer Mode or elevation; Linux CI exercises this case.');
    return;
  }
  assert.throws(() => writeComparisonEvidence(report, 'replacement'), /link or non-regular file/);
  assert.equal(readFileSync(target, 'utf8'), 'original');
});

function writeFixture(root: string, value: unknown): void {
  for (const path of Object.values(serviceDocuments)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(value));
  }
}

test('the pinned compatibility checker accepts unchanged documents across all registered services', () => {
  writeFixture(baseline, document());
  writeFixture(candidate, document());
  const output = join(temporary, 'unchanged');
  compareDocuments({ baseline, candidate, output, binary });
  for (const service of Object.keys(serviceDocuments)) {
    assert.deepEqual(JSON.parse(readFileSync(join(output, `${service}.breaking.json`), 'utf8')), []);
    assert.deepEqual(JSON.parse(readFileSync(join(output, `${service}.breaking-unfiltered.json`), 'utf8')), []);
    assert.equal(readFileSync(join(output, `${service}.stderr.log`), 'utf8'), '');
  }
});

test('comparison evidence rejects repository escapes and Git metadata before creating files', () => {
  const root = join(temporary, 'output-boundary');
  mkdirSync(root);
  assert.equal(resolveComparisonOutput(root, 'artifacts/openapi'), join(realpathSync(root), 'artifacts/openapi'));
  assert.equal(resolveComparisonOutput(root, join(root, 'evidence')), join(realpathSync(root), 'evidence'));
  const invalidOutputs = [
    root,
    '..',
    '../outside-evidence',
    join(temporary, 'absolute-outside'),
    '.git',
    '.git/hooks/evidence',
  ];
  for (const output of invalidOutputs) {
    assert.throws(
      () => compareAgainstBase({ root, base: 'a'.repeat(40), output, binary }),
      /Comparison output must be a subdirectory/,
    );
  }
  assert.equal(existsSync(join(temporary, 'outside-evidence')), false);
  assert.equal(existsSync(join(temporary, 'absolute-outside')), false);
  assert.equal(existsSync(join(root, '.git')), false);
});

test('comparison evidence refuses symlink or junction ancestors, including dangling links', () => {
  const root = join(temporary, 'linked-output');
  const external = join(temporary, 'external-evidence');
  mkdirSync(root);
  mkdirSync(external);
  const link = join(root, 'artifacts');
  symlinkSync(resolve(external), link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => resolveComparisonOutput(root, 'artifacts/openapi'), /symbolic links or junctions/);
  assert.equal(existsSync(join(external, 'openapi')), false);
  rmSync(link);
  symlinkSync(resolve(external, 'not-created'), link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => resolveComparisonOutput(root, 'artifacts/openapi'), /symbolic links or junctions/);
});

test('a removed endpoint fails and preserves the actual oasdiff finding', () => {
  writeFixture(baseline, document());
  writeFixture(candidate, { ...document(), paths: {} });
  const output = join(temporary, 'removed');
  assert.throws(
    () => compareDocuments({ baseline, candidate, output, binary }),
    /compatibility check failed/,
  );
  const findings = JSON.parse(readFileSync(join(output, 'openapi.breaking.json'), 'utf8'));
  assert.equal(findings[0]?.id, 'api-path-removed-without-deprecation');
});

test('initial adoption permits only the reviewed develop and main baseline commits', () => {
  assert.equal(isInitialAdoptionBase('3f464cde85d78644f90412a0726999393b468183'), true);
  assert.equal(isInitialAdoptionBase('6c549cc5c80b431d8bde84bdadd09dd9570d6be5'), true);

  for (const base of [
    'main',
    'develop',
    '6c549cc5',
    '6c549cc5c80b431d8bde84bdadd09dd9570d6be4',
    '94e84d99d75b54c2ff0ea34c2ac7599ea5c8c669',
  ]) {
    assert.equal(isInitialAdoptionBase(base), false);
  }
});

test('future commits missing the baseline generator fail instead of silently adopting', () => {
  const root = join(temporary, 'missing-baseline');
  writeFixture(root, document());
  writeFileSync(join(root, 'README.md'), 'Missing-generator fixture');
  execFileSync('git', ['init', '--quiet', root]);
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Contract Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'Fixture',
    ],
    { cwd: root },
  );
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.throws(
    () => compareAgainstBase({ root, base, output: join(root, 'evidence'), binary }),
    /Missing baseline generator/,
  );
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim();
  assert.throws(
    () => compareAgainstBase({ root, base: tree, output: join(root, 'evidence'), binary }),
    /Baseline commit did not resolve exactly/,
  );
  assert.throws(
    () => compareAgainstBase({ root, base: 'develop', output: join(root, 'evidence'), binary }),
    /exact 40-character/,
  );
});

test('baseline generation uses a detached exact commit and its own immutable workspace install', () => {
  const root = join(temporary, 'independent-baseline');
  writeFixture(root, document());
  mkdirSync(join(root, '.yarn/releases'), { recursive: true });
  mkdirSync(join(root, 'scripts/openapi'), { recursive: true });
  mkdirSync(join(root, 'packages/fixture-schema'), { recursive: true });
  writeFileSync(join(root, '.yarnrc.yml'), 'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\n');
  copyFileSync(
    fileURLToPath(new URL('../../.yarn/releases/yarn-4.12.0.cjs', import.meta.url)),
    join(root, '.yarn/releases/yarn-4.12.0.cjs'),
  );
  // Seed a local project boundary, then let Yarn replace the lock with this fixture's dependencies.
  copyFileSync(fileURLToPath(new URL('../../yarn.lock', import.meta.url)), join(root, 'yarn.lock'));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      packageManager: 'yarn@4.12.0',
      workspaces: ['packages/*'],
      dependencies: { '@contract-fixture/schema': 'workspace:*' },
      scripts: { 'openapi:generate': 'node scripts/openapi/generate.ts' },
    }),
  );
  writeFileSync(
    join(root, 'packages/fixture-schema/package.json'),
    JSON.stringify({ name: '@contract-fixture/schema', version: '1.0.0', main: 'index.cjs' }),
  );
  writeFileSync(
    join(root, 'packages/fixture-schema/index.cjs'),
    'module.exports = { owner: "baseline-own-dependency" };',
  );
  writeFileSync(
    join(root, 'scripts/openapi/generate.ts'),
    `
    import {mkdirSync, writeFileSync} from 'node:fs';
    import {dirname} from 'node:path';
    import schema from '@contract-fixture/schema';
    if (schema.owner !== 'baseline-own-dependency') throw new Error('Wrong baseline dependency');
    for (const path of ${JSON.stringify(Object.entries(serviceDocuments).filter(([name]) => !(name in introducedOwners)).map(([, path]) => path))}) {
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, JSON.stringify(${JSON.stringify(document())}));
    }
  `,
  );
  execFileSync(process.execPath, [join(root, '.yarn/releases/yarn-4.12.0.cjs'), 'install', '--mode=skip-build'], {
    cwd: root,
    stdio: 'pipe',
    env: { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: 'false' },
  });
  execFileSync('git', ['init', '--quiet', root]);
  execFileSync(
    'git',
    [
      'add',
      'package.json',
      '.yarnrc.yml',
      'yarn.lock',
      '.yarn/releases',
      'scripts',
      'packages/fixture-schema',
    ],
    { cwd: root },
  );
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Contract Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'Independent generator fixture',
    ],
    { cwd: root },
  );
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  for (const source of Object.values(introducedOwners)) {
    mkdirSync(dirname(join(root, source)), { recursive: true });
    writeFileSync(join(root, source), '// Synthetic candidate owns this service contract.\n');
  }
  const output = join(root, 'evidence');
  compareAgainstBase({ root, base, output, binary });
  const report = JSON.parse(readFileSync(join(output, 'comparison.json'), 'utf8'));
  assert.equal(report.base, base);
  assert.equal(report.adoption, false);
  assert.deepEqual(report.introduced, Object.keys(introducedOwners));
  assert.equal(existsSync(join(output, 'browser-startup.breaking.json')), false);
  assert.equal(existsSync(join(output, 'base-protocol-build.log')), false);
  writeNativeIgnore(root, 'browser-startup', 'unapproved');
  assert.throws(() => compareAgainstBase({ root, base, output: join(root, 'ignored-browser'), binary }), /may not preapprove/);
  rmSync(join(root, 'scripts/openapi/ignores/browser-startup.txt'));
  assert.match(readFileSync(join(output, 'base-install.log'), 'utf8'), /Yarn 4\.12\.0/);
  assert.equal(
    execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' }).split('worktree ')
      .length - 1,
    1,
  );

  // A later baseline imports a protocol workspace whose runtime entry exists only after its own build.
  const protocol = join(root, 'packages/workspace-machine-protocol');
  mkdirSync(protocol);
  writeFileSync(join(protocol, 'package.json'), JSON.stringify({
    name: '@gaia-framework/workspace-machine-protocol', version: '1.0.0', main: 'dist/index.cjs',
    scripts: { build: 'node build.cjs' },
  }));
  writeFileSync(join(protocol, 'build.cjs'), [
    "const fs = require('node:fs');",
    "fs.mkdirSync('dist', { recursive: true });",
    `fs.writeFileSync('dist/index.cjs', 'module.exports = { owner: "baseline-own-dependency" };');`,
  ].join('\n'));
  writeFileSync(join(root, 'packages/fixture-schema/package.json'), JSON.stringify({
    name: '@contract-fixture/schema', version: '1.0.0', main: 'index.cjs',
    dependencies: { '@gaia-framework/workspace-machine-protocol': 'workspace:*' },
  }));
  writeFileSync(join(root, 'packages/fixture-schema/index.cjs'), "module.exports = require('@gaia-framework/workspace-machine-protocol');");
  execFileSync(process.execPath, [join(root, '.yarn/releases/yarn-4.12.0.cjs'), 'install', '--mode=skip-build'], {
    cwd: root, stdio: 'pipe', env: { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: 'false' },
  });
  execFileSync('git', ['add', 'packages/workspace-machine-protocol', 'packages/fixture-schema', 'yarn.lock'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Contract Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'Compile the baseline protocol before reading its schemas'], { cwd: root });
  const protocolBase = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(join(protocol, 'build.cjs'), "throw Error('Candidate build used for baseline');");
  const protocolOutput = join(root, 'protocol-evidence');
  compareAgainstBase({ root, base: protocolBase, output: protocolOutput, binary });
  assert.equal(JSON.parse(readFileSync(join(protocolOutput, 'comparison.json'), 'utf8')).base, protocolBase);
  assert.ok(existsSync(join(protocolOutput, 'base-protocol-build.log')));
  assert.equal(existsSync(join(protocol, 'dist/index.cjs')), false);

  const historicalOwner = introducedOwners['cold-recovery-authority'].replace('/operator/authority/', '/operator/');
  writeFileSync(join(root, historicalOwner), '// The same contract before the operator directory split.\n');
  execFileSync('git', ['add', historicalOwner], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Contract Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'Track a pre-move recovery contract'], { cwd: root });
  const oldLayout = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.throws(() => compareAgainstBase({ root, base: oldLayout, output: join(root, 'moved-recovery'), binary }),
    /Missing cold-recovery-authority baseline/);
  execFileSync('git', ['rm', '--', historicalOwner], { cwd: root });

  // Once the exact baseline owns the source, a missing browser document must fail strictly.
  execFileSync('git', ['add', browserOwner], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Contract Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'Existing browser owner without its document'], { cwd: root });
  const ownedBase = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.throws(() => compareAgainstBase({ root, base: ownedBase, output: join(root, 'missing-browser'), binary }),
    /Missing browser-startup baseline/);

  writeFileSync(join(root, 'scripts/openapi/generate.ts'), 'throw new Error("Fixture generation failed");');
  execFileSync('git', ['add', 'scripts/openapi/generate.ts'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Contract Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'Failing generator fixture',
    ],
    { cwd: root },
  );
  const failingBase = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const failedOutput = join(root, 'failed-evidence');
  assert.throws(() => compareAgainstBase({ root, base: failingBase, output: failedOutput, binary }), /failed/);
  assert.match(readFileSync(join(failedOutput, 'base-generation.log'), 'utf8'), /Fixture generation failed/);
  assert.equal(
    execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' }).split('worktree ')
      .length - 1,
    1,
  );
});

function writeNativeIgnore(candidateRoot: string, service: string, finding: string): void {
  const directory = join(candidateRoot, 'scripts/openapi/ignores');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${service}.txt`), `${finding}\n`);
}

test('native ignore files apply only to their owning service and preserve unfiltered evidence', () => {
  const candidateRoot = join(temporary, 'native-service');
  writeFixture(baseline, document());
  writeFixture(candidateRoot, { ...document(), paths: {} });
  writeNativeIgnore(candidateRoot, 'openapi', 'GET /items api path removed without deprecation');
  const output = join(temporary, 'native-service-evidence');

  assert.throws(
    () => compareDocuments({ baseline, candidate: candidateRoot, output, binary }),
    /voice-media-worker: compatibility check failed/,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(output, 'openapi.breaking.json'), 'utf8')), []);
  const unfiltered = JSON.parse(readFileSync(join(output, 'openapi.breaking-unfiltered.json'), 'utf8'));
  assert.equal(unfiltered[0]?.id, 'api-path-removed-without-deprecation');
  const worker = JSON.parse(readFileSync(join(output, 'voice-media-worker.breaking.json'), 'utf8'));
  assert.equal(worker[0]?.id, 'api-path-removed-without-deprecation');
});

test('native ignore files do not suppress a removed endpoint at a different path', () => {
  const candidateRoot = join(temporary, 'native-path');
  writeFixture(baseline, {
    ...document(),
    paths: { ...document('/items').paths, ...document('/other').paths },
  });
  writeFixture(candidateRoot, { ...document(), paths: {} });
  writeNativeIgnore(candidateRoot, 'openapi', 'GET /items api path removed without deprecation');
  const output = join(temporary, 'native-path-evidence');

  assert.throws(
    () => compareDocuments({ baseline, candidate: candidateRoot, output, binary }),
    /openapi: compatibility check failed/,
  );
  const findings = JSON.parse(readFileSync(join(output, 'openapi.breaking.json'), 'utf8'));
  assert.deepEqual(findings.map((finding: { path: string }) => finding.path), ['/other']);
});

test('native ignore files do not suppress a different finding on the same endpoint', () => {
  const candidateRoot = join(temporary, 'native-finding');
  writeFixture(baseline, document());
  writeFixture(candidateRoot, {
    ...document(),
    paths: { '/items': { get: { responses: { 204: { description: 'No content' } } } } },
  });
  writeNativeIgnore(candidateRoot, 'openapi', 'GET /items api path removed without deprecation');
  const output = join(temporary, 'native-finding-evidence');

  assert.throws(
    () => compareDocuments({ baseline, candidate: candidateRoot, output, binary }),
    /openapi: compatibility check failed/,
  );
  const findings = JSON.parse(readFileSync(join(output, 'openapi.breaking.json'), 'utf8'));
  assert.equal(findings[0]?.id, 'response-success-status-removed');
});

test('native ignore files allow explicitly listed findings across all registered services', () => {
  const candidateRoot = join(temporary, 'native-approved');
  writeFixture(baseline, document());
  writeFixture(candidateRoot, { ...document(), paths: {} });
  for (const service of Object.keys(serviceDocuments)) {
    writeNativeIgnore(candidateRoot, service, 'GET /items api path removed without deprecation');
  }
  const output = join(temporary, 'native-approved-evidence');

  compareDocuments({ baseline, candidate: candidateRoot, output, binary });
  for (const service of Object.keys(serviceDocuments)) {
    assert.deepEqual(JSON.parse(readFileSync(join(output, `${service}.breaking.json`), 'utf8')), []);
  }
});

test('native ignore-file read failures fail the comparison and preserve checker diagnostics', () => {
  const candidateRoot = join(temporary, 'native-invalid-file');
  writeFixture(baseline, document());
  writeFixture(candidateRoot, document());
  mkdirSync(join(candidateRoot, 'scripts/openapi/ignores/openapi.txt'), { recursive: true });
  const output = join(temporary, 'native-invalid-file-evidence');

  assert.throws(
    () => compareDocuments({ baseline, candidate: candidateRoot, output, binary }),
    /openapi: compatibility check failed/,
  );
  assert.match(readFileSync(join(output, 'openapi.stderr.log'), 'utf8'), /can't process err ignore file/i);
});


test('direct comparison still requires the browser baseline even with an extra introduction argument', () => {
  const old = join(temporary, 'missing-browser-base'), current = join(temporary, 'missing-browser-candidate');
  writeFixture(old, document()); writeFixture(current, document());
  rmSync(join(old, serviceDocuments['browser-startup']));
  assert.throws(() => Reflect.apply(compareDocuments, undefined, [{ baseline: old, candidate: current,
    output: join(temporary, 'missing-browser-output'), binary }, true]), /Missing browser-startup baseline/);
});
