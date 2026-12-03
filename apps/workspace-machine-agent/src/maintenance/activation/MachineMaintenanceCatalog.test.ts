import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { MachineMaintenanceCatalog } from './MachineMaintenanceCatalog.js';
import { MachineMaintenanceFiles, MachineMaintenancePendingError } from './MachineMaintenanceFiles.js';
import { createMaintenanceIntent } from './MachineMaintenanceIntent.js';
import { createQuarantineIntent } from '../quarantine/MachineQuarantineIntent.js';

const options = { skip: process.platform !== 'linux' || process.getuid?.() !== 0 || process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE !== 'true' };
async function fixture(run: (catalog: MachineMaintenanceCatalog, root: string, input: string, plan: ReturnType<typeof createMaintenanceIntent>) => Promise<void>): Promise<void> {
  if (!(await readFile('/proc/self/mountinfo', 'utf8')).includes(' /etc/gaia/workspace-machine-agent ')) throw new Error('Catalog tests require isolated configuration mount');
  const root = '/etc/gaia/workspace-machine-agent/catalog-test-' + randomUUID();
  await mkdir(root, { mode: 0o700 }); await mkdir(join(root, 'catalog'), { mode: 0o700 });
  const plan = createMaintenanceIntent({ action: 'activate', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } });
  const installation = join(root, 'catalog', plan.installationId), input = join(installation, 'input');
  await mkdir(installation, { mode: 0o700 }); await mkdir(input, { mode: 0o700 }); let passed = false;
  try { await run(new MachineMaintenanceCatalog(join(root, 'catalog')), root, input, plan); passed = true; }
  finally {
    if (passed) await rm(root, { recursive: true });
    else console.error(JSON.stringify({ kind: 'machine-maintenance-catalog-test-retained', root }));
  }
}

test('an empty supported installation catalog is observed without creating state or intent', options, async () => fixture(async (catalog, _root, input) => {
  await catalog.assertAbsent(); await catalog.assertOnlyLocal(undefined, input);
  await assert.rejects(readFile(join(input, 'maintenance-pending.json')), { code: 'ENOENT' });
}));

test('another configuration namespace cannot reopen operations or capacity around retained private intent', options, async () => fixture(async (catalog, root, input, plan) => {
  await new MachineMaintenanceFiles(input, catalog).prepare(plan);
  const alternate = join(root, 'alternate'); await mkdir(alternate, { mode: 0o700 });
  const runtime = new ProtectedStateDirectory(join(root, 'runtime')); await runtime.initialize();
  const gate = new MachineOperationGate(runtime, new MachineMaintenanceFiles(alternate, catalog)); let effects = 0;
  assert.deepEqual(await gate.operation(async () => { effects++; return { state: 'running', code: 'ok' }; }), { state: 'outcome_unknown', code: 'operation_conflict' });
  await assert.rejects(gate.capacity(async () => { effects++; return 1; }), MachineMaintenancePendingError);
  await assert.rejects(catalog.assertOnlyLocal(undefined, alternate), MachineMaintenancePendingError);
  assert.equal(effects, 0);
}));

test('only the exact local intent inode may proceed to existing one-use startup checks', options, async () => fixture(async (catalog, root, input, plan) => {
  await new MachineMaintenanceFiles(input, catalog).prepare(plan);
  await catalog.assertOnlyLocal(plan, input);
  const alternate = join(root, 'alternate'); await mkdir(alternate, { mode: 0o700 });
  await writeFile(join(alternate, 'maintenance-pending.json'), await readFile(join(input, 'maintenance-pending.json')), { mode: 0o600 });
  await assert.rejects(catalog.assertOnlyLocal(plan, alternate), MachineMaintenancePendingError);
  await assert.rejects(catalog.assertOnlyLocal({ ...plan, operationId: randomUUID() }, input));
}));

test('unknown catalog entries and aliased installation or input directories fail closed', options, async () => fixture(async (catalog, root, input) => {
  const unknown = join(root, 'catalog', 'unrecognized'); await mkdir(unknown, { mode: 0o700 });
  await assert.rejects(catalog.assertAbsent()); await rm(unknown, { recursive: true });
  const alias = join(root, 'catalog', randomUUID()); await symlink(root, alias);
  await assert.rejects(catalog.assertAbsent()); await rm(alias);
  await rm(input, { recursive: true }); await symlink(root, input);
  await assert.rejects(catalog.assertAbsent());
}));

test('public or hardlinked pending files refuse and are never silently skipped', options, async () => fixture(async (catalog, root, input, plan) => {
  const pending = join(input, 'maintenance-pending.json'); await writeFile(pending, JSON.stringify(plan), { mode: 0o644 });
  await assert.rejects(catalog.assertAbsent()); await chmod(pending, 0o600);
  await link(pending, join(root, 'duplicate')); await assert.rejects(catalog.assertAbsent());
}));

test('foreign installation references refuse while original pending and receipt bytes remain unchanged', options, async () => fixture(async (catalog, _root, input, plan) => {
  const files = new MachineMaintenanceFiles(input, catalog); await files.prepare(plan);
  const pending = join(input, 'maintenance-pending.json'), original = await readFile(pending);
  const prepared = join(input, 'maintenance-history', plan.operationId + '.prepared.json'), receipt = await readFile(prepared);
  await assert.rejects(catalog.assertAbsent(), MachineMaintenancePendingError);
  assert.deepEqual(await readFile(pending), original); assert.deepEqual(await readFile(prepared), receipt);
  await writeFile(pending, JSON.stringify({ ...plan, installationId: randomUUID() }));
  await assert.rejects(catalog.assertAbsent());
}));

test('durable quarantine closes even a local startup alias and missing original pending cannot reopen admission', options, async () => fixture(async (catalog, root, input, plan) => {
  const request = { installationId: plan.installationId, pendingSha256: '1'.repeat(64), selectionSha256: '2'.repeat(64), inspectionId: randomUUID(), inspectionSha256: '3'.repeat(64) };
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(), unit: 'gaia-machine-quarantine-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '4'.repeat(64) };
  const quarantine = createQuarantineIntent(request, '5'.repeat(64), '6'.repeat(64), issuer);
  // A fresh synthetic input with a quarantine intent and no original pending models loss/corruption.
  await writeFile(join(input, 'quarantine-intent.json'), JSON.stringify(quarantine), { mode: 0o600 });
  await assert.rejects(catalog.assertAbsent(), MachineMaintenancePendingError);
  await assert.rejects(catalog.assertOnlyLocal(undefined, input), MachineMaintenancePendingError);
  const alternate = join(root, 'alternate'); await mkdir(alternate, { mode: 0o700 });
  const runtime = new ProtectedStateDirectory(join(root, 'runtime')); await runtime.initialize();
  const gate = new MachineOperationGate(runtime, new MachineMaintenanceFiles(alternate, catalog));
  let effects = 0; assert.deepEqual(await gate.operation(async () => { effects++; return { state: 'running' }; }), { state: 'outcome_unknown', code: 'operation_conflict' });
  await assert.rejects(gate.capacity(async () => { effects++; return 1; }), MachineMaintenancePendingError); assert.equal(effects, 0);
  await writeFile(join(input, 'maintenance-pending.json'), JSON.stringify(plan), { mode: 0o600 });
  await catalog.assertQuarantineTarget(plan, input); // Read-only closing-disposition observation, never startup permission.
  await assert.rejects(catalog.assertOnlyLocal(plan, input), MachineMaintenancePendingError);
}));
