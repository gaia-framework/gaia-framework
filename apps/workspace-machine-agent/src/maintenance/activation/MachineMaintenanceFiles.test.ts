import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, link, lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { MachineMaintenanceFiles, MachineMaintenancePendingError } from './MachineMaintenanceFiles.js';
import { createMaintenanceIntent } from './MachineMaintenanceIntent.js';
import type { MaintenanceAuthorizer, MaintenanceAuthorizerReference } from './MachineMaintenanceAuthorizer.js';
import type { MaintenanceInspectionSnapshot, MaintenanceInspectionReport } from '../inspection/MachineMaintenanceInspection.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';

const native = process.platform === 'linux' && process.getuid?.() === 0 && process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE === 'true';
const options = { skip: !native };
function intent() {
  return createMaintenanceIntent({ action: 'upgrade', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } });
}

/** Synthetic issuing-process port; real process/unit liveness has separate native qualification. */
function syntheticAuthorizer() {
  let live = true;
  const reference: MaintenanceAuthorizerReference = { version: 1, pid: 123, startTime: '123', bootId: randomUUID(),
    unit: 'gaia-machine-maintenance-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: 'b'.repeat(64) };
  const port: MaintenanceAuthorizer = { async capture() { return reference; }, async assertLive(value) {
    if (!live || JSON.stringify(value) !== JSON.stringify(reference)) throw new Error('Synthetic authorizer is absent');
  } };
  return { port, stop() { live = false; } };
}

async function fixture(run: (files: MachineMaintenanceFiles, root: string, authorizer: ReturnType<typeof syntheticAuthorizer>) => Promise<void>, retain = false): Promise<void> {
  const mounts = (await readFile('/proc/self/mountinfo', 'utf8')).trim().split('\n').map(line => line.split(' ')[4]);
  if (!mounts.includes('/etc/gaia/workspace-machine-agent')) throw new Error('Maintenance tests require an isolated configuration mount');
  const root = '/etc/gaia/workspace-machine-agent/maintenance-test-' + randomUUID(); await mkdir(root, { mode: 0o700 }); let passed = false;
  const authorizer = syntheticAuthorizer();
  try { await run(new MachineMaintenanceFiles(root, undefined, authorizer.port), root, authorizer); passed = true; }
  finally {
    if (passed && !retain) await rm(root, { recursive: true });
    else console.error(JSON.stringify({ kind: 'machine-maintenance-test-retained', passed, root }));
  }
}

test('immutable intent and one-use startup ticket retain original bytes, exclusive receipts and private permissions', options, async () => fixture(async (files, root) => {
  const plan = intent(); await files.prepare(plan);
  const original = await readFile(join(root, 'maintenance-pending.json'));
  await assert.rejects(files.prepare(intent()), MachineMaintenancePendingError);
  await assert.rejects(files.assertAbsent(), MachineMaintenancePendingError);
  await assert.rejects(files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234));
  await files.authorizeStart(plan, '3'.repeat(64));
  await assert.rejects(files.claimStart(plan, '5'.repeat(64), '4'.repeat(32), 1234));
  await files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234);
  await assert.rejects(files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234));
  await assert.rejects(files.complete(plan, '3'.repeat(64), '6'.repeat(32), 1234));
  await assert.rejects(files.complete(plan, '5'.repeat(64), '4'.repeat(32), 1234));
  assert.deepEqual(await readFile(join(root, 'maintenance-pending.json')), original);
  await files.complete(plan, '3'.repeat(64), '4'.repeat(32), 1234); await files.assertAbsent();
  const history = join(root, 'maintenance-history');
  assert.deepEqual(await readFile(join(history, plan.operationId + '.intent.json')), original);
  assert.equal((await lstat(history)).mode & 0o7777, 0o700);
  for (const name of await readdir(history)) assert.equal((await lstat(join(history, name))).mode & 0o7777, 0o600);
  assert.equal((await readdir(history)).length, 5);
}));

test('aliases, hardlinks, public intent modes and unsafe history refuse before startup or completion', options, async () => fixture(async (files, root) => {
  const pending = join(root, 'maintenance-pending.json'), target = join(root, 'target');
  await writeFile(target, JSON.stringify(intent()), { mode: 0o600 });
  for (const alias of [symlink, link]) {
    await alias(target, pending); await assert.rejects(files.pending()); await rm(pending);
  }
  const plan = intent(); await files.prepare(plan); await chmod(pending, 0o644); await assert.rejects(files.pending());
  await chmod(pending, 0o600);
  await chmod(join(root, 'maintenance-history'), 0o755); await assert.rejects(files.authorizeStart(plan, '3'.repeat(64)));
}));

test('startup observation waits only for absent claim and refuses wrong invocation, PID or unsafe receipts', options, async () => fixture(async (files, root) => {
  const plan = intent(); await files.prepare(plan); await files.authorizeStart(plan, '3'.repeat(64));
  await assert.rejects(files.assertClaimIfPresent(plan, 'bad', 0));
  assert.equal(await files.assertClaimIfPresent(plan, '4'.repeat(32), 1234), false);
  await files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234);
  assert.equal(await files.assertClaimIfPresent(plan, '4'.repeat(32), 1234), true);
  await assert.rejects(files.assertClaimIfPresent(plan, '5'.repeat(32), 1234));
  await assert.rejects(files.assertClaimIfPresent(plan, '4'.repeat(32), 1235));
  await chmod(join(root, 'maintenance-history', plan.operationId + '.launch.json'), 0o644);
  await assert.rejects(files.assertClaimIfPresent(plan, '4'.repeat(32), 1234));
}));

test('an unconsumed ticket loses startup authority when its issuing process is absent', options, async () => fixture(async (files, root, authorizer) => {
  const plan = intent(); await files.prepare(plan); await files.authorizeStart(plan, '3'.repeat(64));
  const pending = await readFile(join(root, 'maintenance-pending.json'));
  const start = await readFile(join(root, 'maintenance-history', plan.operationId + '.start.json'));
  authorizer.stop();
  await assert.rejects(files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234));
  await assert.rejects(lstat(join(root, 'maintenance-history', plan.operationId + '.launch.json')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(root, 'maintenance-pending.json')), pending);
  assert.deepEqual(await readFile(join(root, 'maintenance-history', plan.operationId + '.start.json')), start);
}));

test('an already claimed startup cannot pass entrypoint or completion checks after authorizer loss', options, async () => fixture(async (files, root, authorizer) => {
  const plan = intent(); await files.prepare(plan); await files.authorizeStart(plan, '3'.repeat(64));
  await files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234); authorizer.stop();
  await assert.rejects(files.assertClaim(plan, '4'.repeat(32), 1234));
  await assert.rejects(files.complete(plan, '3'.repeat(64), '4'.repeat(32), 1234));
  assert.equal((await readdir(join(root, 'maintenance-history'))).length, 3);
  assert.deepEqual(await files.pending(), plan);
}));

test('legacy tickets lacking authorizer identity remain retained and cannot acquire a launch claim', options, async () => fixture(async (files, root) => {
  const plan = intent(); await files.prepare(plan); await files.authorizeStart(plan, '3'.repeat(64));
  const path = join(root, 'maintenance-history', plan.operationId + '.start.json');
  const value = JSON.parse(await readFile(path, 'utf8')); delete value.authorizer;
  await writeFile(path, JSON.stringify(value) + '\n'); const original = await readFile(path);
  await assert.rejects(files.claimStart(plan, '3'.repeat(64), '4'.repeat(32), 1234));
  assert.deepEqual(await readFile(path), original);
  await assert.rejects(lstat(join(root, 'maintenance-history', plan.operationId + '.launch.json')), { code: 'ENOENT' });
}));

function inspectionReport(snapshot: MaintenanceInspectionSnapshot): MaintenanceInspectionReport {
  return { version: 1, kind: 'machine-maintenance-inspection', snapshot, observedAt: new Date().toISOString(), resolutionAllowed: false,
    startupTicket: 'issuer_reference_not_revalidated', gracefulApplicationDrainProven: false, physicalWriterFenceProven: false,
    observations: { selectionSha256: '3'.repeat(64), configurationSha256: '4'.repeat(64), bootstrapAuthoritySha256: '5'.repeat(64),
      installedAndBootstrapTreesVerified: true, existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true,
      inspector: { pid: 123, unit: 'synthetic', invocationId: 'a'.repeat(32) },
      service: { unit: 'synthetic', activeState: 'inactive', mainPid: 0, invocationId: '', result: 'success', exitCode: '0' } } };
}

test('explicit inspection appends a private digest-addressed report without changing pending or history bytes', options, async () => fixture(async (files, root) => {
  const plan = intent(); await files.prepare(plan); await files.authorizeStart(plan, '3'.repeat(64));
  const pending = await readFile(join(root, 'maintenance-pending.json')), expected = digest(pending.toString());
  const snapshot = await files.inspectionSnapshot(expected); assert.deepEqual(snapshot.intent, plan);
  assert.equal(snapshot.receipts.start.authorizerReferencePresent, true);
  const originalHistory = await Promise.all((await readdir(join(root, 'maintenance-history'))).sort().map(name => readFile(join(root, 'maintenance-history', name))));
  const result = await files.recordInspection(inspectionReport(snapshot));
  const report = await readFile(join(root, 'maintenance-inspections', result.inspectionId + '.json'));
  assert.equal(digest(report.toString()), result.sha256); assert.equal(JSON.parse(report.toString()).resolutionAllowed, false);
  assert.equal((await lstat(join(root, 'maintenance-inspections'))).mode & 0o7777, 0o700);
  assert.equal((await lstat(join(root, 'maintenance-inspections', result.inspectionId + '.json'))).mode & 0o7777, 0o600);
  assert.deepEqual(await readFile(join(root, 'maintenance-pending.json')), pending);
  assert.deepEqual(await Promise.all((await readdir(join(root, 'maintenance-history'))).sort().map(name => readFile(join(root, 'maintenance-history', name)))), originalHistory);
  await assert.rejects(files.assertAbsent(), MachineMaintenancePendingError);
}));

test('stale inspection references, changed receipts and aliased audit directories refuse before report publication', options, async () => fixture(async (files, root) => {
  const plan = intent(); await files.prepare(plan);
  const pending = await readFile(join(root, 'maintenance-pending.json')), expected = digest(pending.toString());
  await assert.rejects(files.inspectionSnapshot('0'.repeat(64)));
  const snapshot = await files.inspectionSnapshot(expected); await files.authorizeStart(plan, '3'.repeat(64));
  await assert.rejects(files.recordInspection(inspectionReport(snapshot)));
  const current = await files.inspectionSnapshot(expected), directory = join(root, 'maintenance-inspections');
  await symlink(root, directory); await assert.rejects(files.recordInspection(inspectionReport(current))); await rm(directory);
  assert.deepEqual(await readFile(join(root, 'maintenance-pending.json')), pending);
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
}));

test('pending intent keeps management and capacity closed after the actual operator is SIGKILLed', { ...options, timeout: 15_000 }, async () => fixture(async (files, root) => {
  const runtime = new ProtectedStateDirectory(join(root, 'locks')); await runtime.initialize();
  const gate = new MachineOperationGate(runtime, files), plan = intent();
  const gateUrl = new URL('../../process/MachineOperationGate.js', import.meta.url).href;
  const stateUrl = new URL('../../state/ProtectedStateDirectory.js', import.meta.url).href;
  const filesUrl = new URL('./MachineMaintenanceFiles.js', import.meta.url).href;
  const script = `import {MachineOperationGate} from ${JSON.stringify(gateUrl)};
    import {ProtectedStateDirectory} from ${JSON.stringify(stateUrl)};
    import {MachineMaintenanceFiles} from ${JSON.stringify(filesUrl)};
    const files=new MachineMaintenanceFiles(${JSON.stringify(root)});
    const lock=await new MachineOperationGate(new ProtectedStateDirectory(${JSON.stringify(runtime.root)}),files).acquireMaintenance();
    await files.prepare(${JSON.stringify(plan)});process.stdout.write('prepared');setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', bytes => bytes.toString() === 'prepared' ? resolve() : reject(new Error('Invalid readiness')));
      child.once('error', reject); child.once('exit', () => reject(new Error('Missing preparation')));
    });
    const original = await readFile(join(root, 'maintenance-pending.json'));
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; assert.equal(child.signalCode, 'SIGKILL');
    const released = await gate.acquireMaintenance(); await released.release();
    let effects = 0;
    assert.deepEqual(await gate.operation(async () => { effects++; return { state: 'running' }; }), { state: 'outcome_unknown', code: 'operation_conflict' });
    await assert.rejects(gate.capacity(async () => { effects++; return 1; }), MachineMaintenancePendingError);
    assert.equal(effects, 0); assert.deepEqual(await readFile(join(root, 'maintenance-pending.json')), original);
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; }
  }
}, true));
