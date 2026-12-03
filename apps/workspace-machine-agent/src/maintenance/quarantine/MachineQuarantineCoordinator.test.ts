import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createMaintenanceIntent, maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';
import { MachineQuarantineCoordinator, type QuarantineLedger, type QuarantinePlatform, type QuarantineObservations } from './MachineQuarantineCoordinator.js';
import { parseQuarantineArguments, validateQuarantineRequest } from './MachineQuarantineIntent.js';
import type { QuarantineOriginal } from './MachineQuarantineFiles.js';
import { assertNoQuarantineJob, assertQuarantineInactive } from './LinuxMachineUnitQuarantine.js';
import { quarantineOperatorUnit } from './MachineQuarantineAuthorizer.js';

/** Synthetic observation/ledger ports; no assertion of actual systemd/storage/identity qualification. */
function fixture(failure?: string) {
  const request = parseQuarantineArguments([randomUUID(), '1'.repeat(64), '2'.repeat(64), randomUUID(), '3'.repeat(64)]);
  const events: string[] = [], unit = maintenanceServiceUnit(request.installationId);
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(), unit: 'gaia-machine-quarantine-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '4'.repeat(64) };
  const observations: QuarantineObservations = { selectionSha256: request.selectionSha256, configurationSha256: '5'.repeat(64), bootstrapAuthoritySha256: '6'.repeat(64),
    installationSha256: '7'.repeat(64), retainedStateSha256: '8'.repeat(64), installedAndBootstrapTreesVerified: true, existingIdentityAndRetainedIdleObserved: true,
    retainedDataReadOnlyInInspector: true, inspector: { pid: issuer.pid, unit: issuer.unit, invocationId: issuer.invocationId },
    service: { unit, activeState: 'inactive', mainPid: 0, invocationId: '', result: 'success', exitCode: '0' } };
  const snapshot = { intent: createMaintenanceIntent({ action: 'activate', installationId: request.installationId, expectedSelectionSha256: request.selectionSha256,
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '9'.repeat(64) } }), pendingSha256: request.pendingSha256,
    receipts: { prepared: { sha256: 'b'.repeat(64), authorizerReferencePresent: false } } };
  const original: QuarantineOriginal = { snapshot, inspectionSha256: request.inspectionSha256, inspection: { version: 1, kind: 'machine-maintenance-inspection', snapshot,
    observations, observedAt: new Date().toISOString(), resolutionAllowed: false, startupTicket: 'not_observed', gracefulApplicationDrainProven: false, physicalWriterFenceProven: false } };
  const step = async (name: string) => { events.push(name); if (name === failure) throw new Error('Synthetic quarantine refusal'); };
  const lease = (name: string) => ({ async release() { await step(name + ':release'); } });
  const platform: QuarantinePlatform = {
    async acquireCoordinator() { await step('coordinator'); return lease('coordinator'); }, async closeAdmission() { await step('admission'); return lease('admission'); },
    async acquireOfflineLocks() { await step('offline'); return lease('offline'); },
    async observe(_request, _original, mask) { await step(mask ? 'observe:after' : 'observe:before'); return structuredClone(observations); },
    async captureIssuer() { await step('issuer:capture'); return issuer; }, async assertIssuer() { await step('issuer:check'); },
    async createMask() { await step('mask'); return { path: '/synthetic/' + unit, device: '1', inode: '2', target: '/dev/null', dropIn: null }; },
    async reloadAndVerify() { await step('reload'); },
  };
  const ledger: QuarantineLedger = { async original() { await step('original'); return structuredClone(original); },
    async prepare() { await step('prepare'); }, async assertOriginal() { await step('original:check'); }, async record(_intent, phase, value) { await step('record:' + phase); records.push(value); } };
  const records: object[] = [];

  return { request, events, observations, original, platform, ledger, records, coordinator: new MachineQuarantineCoordinator(platform, ledger) };
}
test('quarantine accepts only five exact UUID/checksum references and no caller disposition, path or command', () => {
  const f = fixture(); validateQuarantineRequest(f.request);
  const args = [f.request.installationId, f.request.pendingSha256, f.request.selectionSha256, f.request.inspectionId, f.request.inspectionSha256];
  for (const values of [args.slice(1), [...args, 'caller-id'], ['../escape', ...args.slice(1)], [args[0], 'bad', ...args.slice(2)]]) assert.throws(() => parseQuarantineArguments(values));
  assert.throws(() => validateQuarantineRequest({ ...f.request, command: 'start' } as typeof f.request));
});
test('quarantine persists intent before its one mask and terminal outcome never grants admission', async () => {
  const f = fixture(), result = await f.coordinator.execute(f.request);
  assert.equal(result.admissionAllowed, false);
  assert.deepEqual(f.events, ['coordinator','admission','offline','original','observe:before','issuer:capture','prepare','issuer:check','original:check','observe:before','issuer:check','original:check','mask','reload',
    'issuer:check','original:check','record:masked','observe:after','issuer:check','original:check','record:terminal','offline:release','admission:release','coordinator:release']);
  assert.equal(f.events.filter(event => event === 'mask').length, 1);
  assert.equal((f.records[1] as { physicalWriterFenceProven: boolean }).physicalWriterFenceProven, false);
});
test('every transaction refusal releases acquired locks without replay, unmask, retry or fabricated terminal receipt', async () => {
  await Promise.all(['coordinator','admission','offline','original','observe:before','issuer:capture','prepare','issuer:check','original:check','mask','reload','record:masked','observe:after','record:terminal'].map(async boundary => {
    const f = fixture(boundary); await assert.rejects(f.coordinator.execute(f.request));
    assert(f.events.filter(event => event === 'mask').length <= 1);
    for (const name of ['coordinator','admission','offline']) assert.equal(f.events.includes(name + ':release'), f.events.includes(name) && name !== boundary);
    if (boundary !== 'record:terminal') assert(!f.events.includes('record:terminal'));
  }));
});
test('a configuration change after the original inspection refuses before durable preparation or masking', async () => {
  const f = fixture(); f.observations.configurationSha256 = '0'.repeat(64);
  f.original.inspection.observations = { ...f.observations, configurationSha256: '5'.repeat(64) };
  await assert.rejects(f.coordinator.execute(f.request)); assert(!f.events.includes('prepare')); assert(!f.events.includes('mask'));
});
test('changed protected record bytes after the mask leave an incomplete retained disposition without terminal success', async () => {
  const f = fixture(), observe = f.platform.observe;
  f.platform.observe = async (...args) => ({ ...await observe(...args), ...(args[2] ? { retainedStateSha256: '0'.repeat(64) } : {}) });
  await assert.rejects(f.coordinator.execute(f.request)); assert(f.events.includes('record:masked')); assert(!f.events.includes('record:terminal'));
});
test('issuer loss after the actual mask port refuses without attempting another mask or terminal record', async () => {
  const f = fixture(); let checks = 0;
  f.platform.assertIssuer = async () => { f.events.push('issuer:check'); if (++checks === 3) throw new Error('Synthetic issuer lost'); };
  await assert.rejects(f.coordinator.execute(f.request));
  assert.equal(f.events.filter(event => event === 'mask').length, 1); assert(!f.events.includes('record:terminal'));
});
test('inactive PID0, no alias, empty expected cgroup and absence of any queued target job are separate requirements', () => {
  const unit = maintenanceServiceUnit(randomUUID()), good = { Id: unit, Names: unit, ActiveState: 'inactive', MainPID: '0', ControlGroup: '', LoadState: 'loaded',
    Slice: 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice' };
  assertQuarantineInactive(good, unit); assertNoQuarantineJob('', unit); assertNoQuarantineJob('1 unrelated.service start waiting', unit);
  for (const changed of [{ MainPID: '1' }, { Names: unit + ' alias.service' }, { ActiveState: 'active' }, { ControlGroup: '/foreign' }]) assert.throws(() => assertQuarantineInactive({ ...good, ...changed }, unit));
  for (const jobs of ['1 ' + unit + ' start waiting', '1 ' + unit + ' stop running', 'unknown output']) assert.throws(() => assertNoQuarantineJob(jobs, unit));
});
test('quarantine issuer context accepts only its exact UUID-derived role and not a maintenance or arbitrary unit', () => {
  const unit = 'gaia-machine-quarantine-' + randomUUID() + '.service'; assert.equal(quarantineOperatorUnit('0::/system.slice/' + unit), unit);
  for (const groups of ['0::/system.slice/other.service', '0::/system.slice/' + unit.replace('quarantine', 'maintenance'), '0::/one\n0::/two']) assert.throws(() => quarantineOperatorUnit(groups));
});
