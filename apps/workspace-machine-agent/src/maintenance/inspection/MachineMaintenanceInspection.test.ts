import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createMaintenanceIntent } from '../activation/MachineMaintenanceIntent.js';
import { MachineMaintenanceInspection, parseInspectionArguments, type MaintenanceInspectionLedger,
  type MaintenanceInspectionPlatform, type MaintenanceInspectionReport, type MaintenanceInspectionSnapshot } from './MachineMaintenanceInspection.js';
import { parseDiskMount, parseReadOnlyDiskMount } from '../../storage/RetainedDataDisk.js';

/** Synthetic service/ledger ports. Actual fixed Linux inspection is qualified separately. */
function fixture(failure?: string) {
  const events: string[] = [], installationId = randomUUID();
  const request = { installationId, pendingSha256: '1'.repeat(64), selectionSha256: '2'.repeat(64) };
  let snapshot: MaintenanceInspectionSnapshot = { intent: createMaintenanceIntent({ action: 'activate', installationId,
    expectedSelectionSha256: request.selectionSha256, target: { version: 1, releaseId: randomUUID(), manifestSha256: '3'.repeat(64) } }),
    pendingSha256: request.pendingSha256, receipts: { prepared: { sha256: '4'.repeat(64), authorizerReferencePresent: false },
      start: { sha256: '5'.repeat(64), authorizerReferencePresent: false } } };
  let report: MaintenanceInspectionReport | undefined;
  const step = async (name: string) => { events.push(name); if (name === failure) throw new Error('Synthetic inspection refusal'); };
  const lease = (name: string) => ({ async release() { await step(name + ':release'); } });
  const platform: MaintenanceInspectionPlatform = {
    async acquireCoordinator() { await step('coordinator'); return lease('coordinator'); },
    async closeAdmission() { await step('admission'); return lease('admission'); },
    async acquireOfflineLocks() { await step('offline'); return lease('offline'); },
    async observe() { await step('observe'); return { selectionSha256: request.selectionSha256,
      configurationSha256: '6'.repeat(64), bootstrapAuthoritySha256: '7'.repeat(64), installedAndBootstrapTreesVerified: true,
      existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true, inspector: { pid: 123, unit: 'synthetic', invocationId: 'a'.repeat(32) }, service: { unit: 'synthetic', activeState: 'inactive', mainPid: 0,
        invocationId: '', result: 'success', exitCode: '0' } }; },
  };
  const ledger: MaintenanceInspectionLedger = {
    async inspectionSnapshot() { await step('snapshot'); return structuredClone(snapshot); },
    async recordInspection(value) { await step('audit'); report = value; return { inspectionId: randomUUID(), sha256: '8'.repeat(64) }; },
  };

  return { request, events, platform, ledger, report: () => report, snapshot: () => snapshot,
    change(value: MaintenanceInspectionSnapshot) { snapshot = value; }, inspector: new MachineMaintenanceInspection(platform, ledger) };
}

test('inspection arguments accept only installation UUID and two exact byte checksums', () => {
  const args = [randomUUID(), '1'.repeat(64), '2'.repeat(64)];
  assert.deepEqual(parseInspectionArguments(args), { installationId: args[0], pendingSha256: args[1], selectionSha256: args[2] });
  for (const invalid of [[], args.slice(1), [...args, 'resolve'], ['../other', ...args.slice(1)], [args[0], 'bad', args[2]]]) {
    assert.throws(() => parseInspectionArguments(invalid));
  }
});

test('read-only inspection does not make read-only storage eligible for normal writable execution', () => {
  const config = { mountpoint: '/srv/gaia-data-inspection', filesystemUuid: randomUUID(), minimumAvailableBytes: 1 };
  const mount = { target: config.mountpoint, fstype: 'ext4', uuid: config.filesystemUuid, fsroot: '/', options: 'ro,nodev,nosuid', id: 123, 'maj:min': '8:1' };
  const contents = (options: string) => JSON.stringify({ filesystems: [{ ...mount, options }] });
  parseReadOnlyDiskMount(contents('ro,nodev,nosuid'), config);
  assert.throws(() => parseDiskMount(contents('ro,nodev,nosuid'), config));
  parseDiskMount(contents('rw,nodev,nosuid'), config);
  for (const options of ['rw,nodev,nosuid', 'ro,rw', 'nodev,nosuid']) assert.throws(() => parseReadOnlyDiskMount(contents(options), config));
});

test('inspection retains closed authority, orders all locks and never equates a stopped unit with graceful drain or writer fencing', async () => {
  const f = fixture(); await f.inspector.execute(f.request);
  assert.deepEqual(f.events, ['coordinator', 'admission', 'offline', 'snapshot', 'observe', 'snapshot', 'audit', 'offline:release', 'admission:release', 'coordinator:release']);
  const report = f.report(); assert(report); assert.equal(report.resolutionAllowed, false);
  assert.equal(report.startupTicket, 'legacy_without_issuer'); assert.equal(report.gracefulApplicationDrainProven, false);
  assert.equal(report.physicalWriterFenceProven, false); assert.deepEqual(report.snapshot, f.snapshot());
});

test('changed pending receipt hashes during observation refuse before a durable inspection report', async () => {
  const f = fixture(), observe = f.platform.observe;
  f.platform.observe = async (...args) => {
    const result = await observe(...args), current = f.snapshot();
    f.change({ ...current, receipts: { ...current.receipts, launch: { sha256: '9'.repeat(64), authorizerReferencePresent: false } } });
    return result;
  };
  await assert.rejects(f.inspector.execute(f.request)); assert.equal(f.report(), undefined);
  assert.deepEqual(f.events.slice(-3), ['offline:release', 'admission:release', 'coordinator:release']);
});

test('every inspection refusal releases only acquired locks and never records an approval', async () => {
  await Promise.all(['coordinator', 'admission', 'offline', 'snapshot', 'observe', 'audit'].map(async boundary => {
    const f = fixture(boundary); await assert.rejects(f.inspector.execute(f.request)); assert.equal(f.report(), undefined);
    for (const name of ['coordinator', 'admission', 'offline']) {
      const acquired = f.events.includes(name) && name !== boundary;
      assert.equal(f.events.includes(name + ':release'), acquired);
    }
  }));
});

test('receipt presence does not grant recovery, even with an issuer reference or completion receipt', async () => {
  await Promise.all([false, true].map(async issuer => {
    const f = fixture(), original = f.snapshot();
    f.change({ ...original, receipts: issuer ? { start: { sha256: '4'.repeat(64), authorizerReferencePresent: true },
      completed: { sha256: '5'.repeat(64), authorizerReferencePresent: false } } : {} });
    await f.inspector.execute(f.request); const report = f.report(); assert(report);
    assert.equal(report.startupTicket, issuer ? 'issuer_reference_not_revalidated' : 'not_observed');
    assert.equal(report.resolutionAllowed, false);
  }));
});

test('independent receipt read completion order cannot falsely report a snapshot change', async () => {
  const f = fixture(), read = f.ledger.inspectionSnapshot; let calls = 0;
  f.ledger.inspectionSnapshot = async sha => {
    const snapshot = await read(sha);
    return ++calls === 1 ? snapshot : { ...snapshot, receipts: Object.fromEntries(Object.entries(snapshot.receipts).reverse()) };
  };
  await f.inspector.execute(f.request); assert(f.report());
});
