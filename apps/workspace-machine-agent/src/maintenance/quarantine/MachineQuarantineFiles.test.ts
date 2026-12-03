import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, lstat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineMaintenanceFiles, MachineMaintenancePendingError } from '../activation/MachineMaintenanceFiles.js';
import { createMaintenanceIntent } from '../activation/MachineMaintenanceIntent.js';
import { MachineQuarantineFiles, quarantineOriginalDigest } from './MachineQuarantineFiles.js';
import { createQuarantineIntent, type MachineQuarantineRequest } from './MachineQuarantineIntent.js';
import { LinuxMachineUnitQuarantine } from './LinuxMachineUnitQuarantine.js';
import type { MaintenanceInspectionReport } from '../inspection/MachineMaintenanceInspection.js';

const options = { skip: process.platform !== 'linux' || process.getuid?.() !== 0 || process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE !== 'true' };
async function fixture() {
  if (!(await readFile('/proc/self/mountinfo', 'utf8')).includes(' /etc/gaia/workspace-machine-agent ')) throw new Error('Quarantine tests require isolated configuration mount');
  const root = '/etc/gaia/workspace-machine-agent/quarantine-test-' + randomUUID(); await mkdir(root, { mode: 0o700 });
  // Synthetic empty catalog only in this isolated private ledger fixture, never a production startup path.
  const files = new MachineMaintenanceFiles(root, { async assertAbsent() {} });
  const plan = createMaintenanceIntent({ action: 'activate', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } });
  await files.prepare(plan);
  const pending = await readFile(join(root, 'maintenance-pending.json')), pendingSha256 = digest(pending.toString());
  const snapshot = await files.inspectionSnapshot(pendingSha256);
  const report: MaintenanceInspectionReport = { version: 1, kind: 'machine-maintenance-inspection', snapshot, observedAt: new Date().toISOString(), resolutionAllowed: false,
    startupTicket: 'not_observed', gracefulApplicationDrainProven: false, physicalWriterFenceProven: false,
    observations: { selectionSha256: '1'.repeat(64), configurationSha256: '3'.repeat(64), bootstrapAuthoritySha256: '4'.repeat(64),
      installedAndBootstrapTreesVerified: true, existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true,
      inspector: { pid: 1, unit: 'synthetic', invocationId: 'a'.repeat(32) }, service: { unit: 'synthetic', activeState: 'inactive', mainPid: 0, invocationId: '', result: 'success', exitCode: '0' } } };
  const inspection = await files.recordInspection(report);
  const request: MachineQuarantineRequest = { installationId: plan.installationId, pendingSha256, selectionSha256: '1'.repeat(64), inspectionId: inspection.inspectionId, inspectionSha256: inspection.sha256 };
  const ledger = new MachineQuarantineFiles(root), original = await ledger.original(request);
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(), unit: 'gaia-machine-quarantine-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '5'.repeat(64) };
  const intent = createQuarantineIntent(request, quarantineOriginalDigest(original), digest(JSON.stringify(report.observations)), issuer);
  console.log(JSON.stringify({ kind: 'quarantine-synthetic-ledger-retained', root }));

  return { root, files, plan, pending, ledger, original, intent, request };
}
test('private quarantine records preserve original pending/history/inspection and terminal disposition grants no admission', options, async () => {
  const f = await fixture(), before = await lstat(join(f.root, 'maintenance-pending.json'));
  await f.ledger.prepare(f.intent);
  const mask = { path: '/synthetic', inode: '1', device: '2', target: '/dev/null' };
  await assert.rejects(f.ledger.record(f.intent, 'terminal', { mask }));
  await f.ledger.record(f.intent, 'masked', { mask }); await f.ledger.record(f.intent, 'terminal', { mask, admissionAllowed: true });
  await assert.rejects(f.ledger.prepare(f.intent)); await assert.rejects(f.ledger.record(f.intent, 'terminal', { mask }));
  assert.deepEqual(await readFile(join(f.root, 'maintenance-pending.json')), f.pending);
  assert.equal((await lstat(join(f.root, 'maintenance-pending.json'))).ino, before.ino);
  assert.deepEqual(await f.ledger.original(f.request), f.original);
  for (const name of await readdir(join(f.root, 'quarantine-history'))) {
    const path = join(f.root, 'quarantine-history', name), record = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(record.admissionAllowed, false); assert.equal(record.disposition, 'abandoned_outcome_unknown'); assert.equal((await lstat(path)).mode & 0o7777, 0o600);
  }
  await assert.rejects(f.files.assertAbsent(), MachineMaintenancePendingError);
  await assert.rejects(f.files.claimStart(f.plan, '1'.repeat(64), 'a'.repeat(32), 123), MachineMaintenancePendingError);
  await assert.rejects(f.files.complete(f.plan, '1'.repeat(64), 'a'.repeat(32), 123), MachineMaintenancePendingError);
});
test('stale inspection checksums, unexpected prior history and unsafe audit links refuse before quarantine preparation', options, async () => {
  const f = await fixture();
  await assert.rejects(f.ledger.original({ ...f.request, inspectionSha256: '0'.repeat(64) }));
  await symlink(join(f.root, 'maintenance-inspections', f.request.inspectionId + '.json'), join(f.root, 'maintenance-inspections', randomUUID() + '.json'));
  const alias = (await readdir(join(f.root, 'maintenance-inspections'))).find(name => name !== f.request.inspectionId + '.json')!;
  await assert.rejects(f.ledger.original({ ...f.request, inspectionId: alias.slice(0, -5) }));
  await writeFile(join(f.root, 'maintenance-history', 'unknown.json'), '{}', { mode: 0o600 });
  await assert.rejects(f.ledger.prepare(f.intent)); await assert.rejects(lstat(join(f.root, 'quarantine-intent.json')), { code: 'ENOENT' });
});
test('exclusive fixed mask refuses existing objects, reloads once and verifies the exact retained inode', options, async () => {
  const f = await fixture(), directory = join(f.root, 'units'); await mkdir(directory, { mode: 0o700 });
  let masked = false; const commands = { async journal() { throw new Error('Unexpected journal call'); }, async systemctl(args: readonly string[]) {
    if (args.includes('list-jobs')) return '';
    if (args.includes('daemon-reload')) { masked = true; return ''; }
    const unit = 'gaia-workspace-machine-agent-verified@' + f.request.installationId + '.service';
    return ['Id=' + unit, 'Names=' + unit, 'ActiveState=inactive', 'MainPID=0', 'ControlGroup=', 'Slice=' + (masked ? '' : 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice'), 'LoadState=' + (masked ? 'masked' : 'loaded'),
      'FragmentPath=' + join(directory, unit), 'DropInPaths=', 'SourcePath=', 'Transient=no', 'NeedDaemonReload=no'].join('\n');
  } };
  const adapter = new LinuxMachineUnitQuarantine(f.request.installationId, commands, directory), mask = await adapter.create();
  await assert.rejects(adapter.create()); await adapter.reloadAndVerify(mask);
  await assert.rejects(adapter.verify({ ...mask, inode: 'wrong' }));
  assert.equal((await lstat(mask.path)).isSymbolicLink(), true);
});
