import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineSuccessorAuthority, assertSuccessorHandoffTip, assertSuccessorImmutableSnapshot,
  assertSuccessorPublicBindings, assertSuccessorQuarantineRecords, assertSuccessorRetainedState,
  assertSuccessorServicePhase, assertSuccessorRetainedMounts, assertSuccessorRestartPending, successorRunningRecipient } from './MachineSuccessorAuthority.js';
import { LinuxMachineSuccessorPlatform } from './LinuxMachineSuccessorPlatform.js';
import { LinuxMachineUnitQuarantine } from '../quarantine/LinuxMachineUnitQuarantine.js';
import { LinuxMachineService } from '../systemd/LinuxMachineService.js';
import { MachineSuccessorAuthorizer } from './MachineSuccessorAuthorizer.js';
import { createSuccessorHandoff, createSuccessorPreparation, type NativeSuccessorRecipient,
  type SuccessorPreparationReceipt, type SuccessorSnapshot } from './MachineSuccessorIntent.js';
import type { SuccessorCodeBindings } from './MachineSuccessorPayload.js';
import type { SuccessorHistoryEntry } from './MachineSuccessorHistory.js';
import type { MachineQuarantineIntent } from '../quarantine/MachineQuarantineIntent.js';
import type { QuarantineObservations } from '../quarantine/MachineQuarantineCoordinator.js';

const bytes = (value: unknown) => JSON.stringify(value) + '\n';

/** Public synthetic bindings only; no identity/key generation, retained state or runtime actions. */
function fixture() {
  const request = { predecessorId: randomUUID(), terminalSha256: '1'.repeat(64), releaseId: randomUUID(), manifestSha256: '2'.repeat(64) };
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(),
    unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: 'b'.repeat(64) };
  const assignment = { machineId: randomUUID(), userId: 'synthetic-owner', computerId: randomUUID(), assignmentGeneration: 3 };
  const configurationBytes = '{"synthetic":"configuration"}\n';
  const predecessor: SuccessorCodeBindings = { configurationBytes, serviceBytes: 'old-service', selectionBytes: 'old-selection', bootstrapBytes: 'old-bootstrap',
    input: { device: '8', inode: '1' }, codeSha256: '3'.repeat(64),
    config: { version: 1, endpoint: 'wss://example.invalid/machine', disk: { mountpoint: '/srv/gaia-data-synthetic',
      filesystemUuid: randomUUID(), minimumAvailableBytes: 1 }, images: { architecture: 'linux/amd64',
      allowed: { supervisor: ['example.invalid/supervisor@sha256:' + '0'.repeat(64)], workload: ['example.invalid/workload@sha256:' + '0'.repeat(64)] } },
      capacity: { cpuMillis: 100, memoryBytes: 134217728 } },
    installation: { version: 1, installationId: request.predecessorId, assignment, publicKey: 'x'.repeat(43),
      configurationSha256: digest(configurationBytes), bootstrapAuthoritySha256: digest('old-bootstrap') },
    selected: { version: 1, releaseId: randomUUID(), manifestSha256: '4'.repeat(64) },
    bootstrap: { version: 1, operationId: randomUUID(), sourceReleaseId: randomUUID(), manifestSha256: '5'.repeat(64) } };
  const snapshot: SuccessorSnapshot = { predecessorInput: predecessor.input, pendingSha256: '6'.repeat(64), quarantineSha256: '7'.repeat(64),
    terminalSha256: request.terminalSha256, originalSha256: '8'.repeat(64), configurationSha256: digest(configurationBytes),
    retainedAuthoritySha256: '9'.repeat(64), retainedStateSha256: '0'.repeat(64), candidateManifestSha256: request.manifestSha256,
    predecessorCodeSha256: predecessor.codeSha256, maskSha256: 'a'.repeat(64) };
  const preparation = createSuccessorPreparation(request, snapshot, issuer);
  const successor: SuccessorCodeBindings = { ...structuredClone(predecessor), input: { device: '8', inode: '2' },
    serviceBytes: 'new-service', selectionBytes: 'new-selection', bootstrapBytes: 'new-bootstrap',
    installation: { ...structuredClone(predecessor.installation), installationId: preparation.successorId, bootstrapAuthoritySha256: digest('new-bootstrap') },
    selected: { version: 2, operationId: preparation.operationId, releaseId: request.releaseId, manifestSha256: request.manifestSha256 },
    bootstrap: { version: 1, operationId: preparation.operationId, sourceReleaseId: request.releaseId, manifestSha256: request.manifestSha256 } };
  const prepared: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', preparationSha256: digest(bytes(preparation)),
    successorId: preparation.successorId, successorInput: successor.input, bootstrapAuthoritySha256: digest(successor.bootstrapBytes),
    serviceSha256: digest(successor.serviceBytes), selectionSha256: digest(successor.selectionBytes) };
  const handoffIssuer = { ...issuer, unit: 'gaia-machine-successor-handoff-' + randomUUID() + '.service' };
  const intent = createSuccessorHandoff({ action: 'activate', successorId: preparation.successorId,
    preparationSha256: prepared.preparationSha256, previousCompletionSha256: null }, preparation, prepared, handoffIssuer);
  const recipient: NativeSuccessorRecipient = { version: 1, installationId: preparation.successorId, pid: 456, startTime: '456', bootId: issuer.bootId,
    unit: 'gaia-workspace-machine-agent-verified@' + preparation.successorId + '.service', invocationId: 'c'.repeat(32), commandSha256: 'd'.repeat(64),
    input: prepared.successorInput, configurationSha256: snapshot.configurationSha256, serviceSha256: prepared.serviceSha256,
    selectionSha256: prepared.selectionSha256, bootstrapAuthoritySha256: prepared.bootstrapAuthoritySha256 };

  return { request, issuer, predecessor, successor, preparation, prepared, snapshot, intent, recipient };
}

test('every immutable predecessor field remains exact while whole protected state has a separate transaction fence', () => {
  const f = fixture(); assertSuccessorImmutableSnapshot(f.snapshot, structuredClone(f.snapshot));
  for (const field of Object.keys(f.snapshot).filter(name => name !== 'retainedStateSha256') as Array<keyof SuccessorSnapshot>) {
    const changed = structuredClone(f.snapshot);
    if (field === 'predecessorInput') changed.predecessorInput.inode = '999';
    else changed[field] = 'f'.repeat(64);
    assert.throws(() => assertSuccessorImmutableSnapshot(f.snapshot, changed), field);
  }
});

test('staging/offline/running pin their protected state and admission permits legitimate later workspaces', () => {
  const { snapshot } = fixture();
  const original = { retainedAuthoritySha256: snapshot.retainedAuthoritySha256, retainedStateSha256: snapshot.retainedStateSha256 };
  const later = { ...original, retainedStateSha256: 'e'.repeat(64) };
  for (const phase of ['staging', 'offline', 'running'] as const) {
    assertSuccessorRetainedState(snapshot, original, phase);
    assert.throws(() => assertSuccessorRetainedState(snapshot, later, phase));
    assertSuccessorRetainedState(snapshot, later, phase, later.retainedStateSha256);
  }
  assertSuccessorRetainedState(snapshot, later, 'admission');
  assertSuccessorRetainedState(snapshot, { retainedAuthoritySha256: snapshot.retainedAuthoritySha256 }, 'admission');
  assert.throws(() => assertSuccessorRetainedState(snapshot, { ...later, retainedAuthoritySha256: 'f'.repeat(64) }, 'admission'));
});

test('copied configuration and public binding changes cannot substitute another input, owner, assignment or selected tree', () => {
  const f = fixture(); assertSuccessorPublicBindings(f.preparation, f.prepared, f.predecessor, f.successor);
  const faults: Array<(binding: SuccessorCodeBindings) => void> = [
    b => { b.configurationBytes += ' '; }, b => { b.input.inode = '999'; }, b => { b.input.device = '99'; },
    b => { b.installation.installationId = randomUUID(); }, b => { b.installation.publicKey = 'y'.repeat(43); },
    b => { b.installation.assignment.machineId = randomUUID(); }, b => { b.installation.assignment.computerId = randomUUID(); },
    b => { b.installation.assignment.userId = 'another-owner'; }, b => { b.installation.assignment.assignmentGeneration++; },
    b => { b.serviceBytes += ' '; }, b => { b.selectionBytes += ' '; }, b => { b.bootstrapBytes += ' '; },
    b => { b.selected.releaseId = randomUUID(); }, b => { b.selected.manifestSha256 = 'f'.repeat(64); },
    b => { b.selected = { version: 1, releaseId: f.request.releaseId, manifestSha256: f.request.manifestSha256 }; },
    b => { b.bootstrap.operationId = randomUUID(); }, b => { b.bootstrap.sourceReleaseId = randomUUID(); },
    b => { b.bootstrap.manifestSha256 = 'f'.repeat(64); },
  ];
  for (const mutate of faults) {
    const changed = structuredClone(f.successor); mutate(changed);
    assert.throws(() => assertSuccessorPublicBindings(f.preparation, f.prepared, f.predecessor, changed));
  }
  assert.throws(() => assertSuccessorPublicBindings(f.preparation, { ...f.prepared, preparationSha256: 'f'.repeat(64) }, f.predecessor, f.successor));
});

test('first activation needs inactive service and no prior history; explicit restart pins exactly completed live invocation and fresh state', () => {
  const f = fixture(), inactive = { ActiveState: 'inactive', MainPID: '0' };
  assert.equal(assertSuccessorHandoffTip(f.intent, undefined, inactive, f.snapshot.retainedStateSha256), undefined);
  assert.throws(() => assertSuccessorHandoffTip(f.intent, undefined, { ActiveState: 'active', MainPID: '456' }, f.snapshot.retainedStateSha256));
  assert.throws(() => assertSuccessorHandoffTip(f.intent, undefined, inactive, 'e'.repeat(64)));
  const completedSha256 = 'f'.repeat(64), restart = { ...f.intent,
    request: { ...f.intent.request, action: 'restart' as const, previousCompletionSha256: completedSha256 } };
  const tip: SuccessorHistoryEntry = { intent: f.intent, intentSha256: digest(bytes(f.intent)), completionSha256: completedSha256,
    completion: { version: 1, kind: 'machine-successor-completed', operationId: f.intent.operationId, intentSha256: digest(bytes(f.intent)),
      claimSha256: 'e'.repeat(64), previousCompletionSha256: null, recipient: f.recipient } };
  const active = { ActiveState: 'active', MainPID: String(f.recipient.pid), InvocationID: f.recipient.invocationId };
  assert.deepEqual(assertSuccessorHandoffTip(restart, tip, active, 'e'.repeat(64)), f.recipient);
  for (const bad of [undefined, { ...tip, completion: undefined }, { ...tip, completionSha256: '0'.repeat(64) }]) {
    assert.throws(() => assertSuccessorHandoffTip(restart, bad, active, 'e'.repeat(64)));
  }
  assert.throws(() => assertSuccessorHandoffTip(restart, tip, { ...active, InvocationID: '0'.repeat(32) }, 'e'.repeat(64)));
  assert.throws(() => assertSuccessorHandoffTip(restart, tip, { ...active, MainPID: '999' }, 'e'.repeat(64)));
  assert.throws(() => assertSuccessorHandoffTip(f.intent, tip, inactive, f.snapshot.retainedStateSha256));
});

test('phase service observations never treat inactive admission or active offline service as ready', () => {
  for (const phase of ['staging', 'offline'] as const) {
    assertSuccessorServicePhase({ ActiveState: 'inactive', MainPID: '0' }, phase);
    assert.throws(() => assertSuccessorServicePhase({ ActiveState: 'active', MainPID: '456' }, phase));
  }
  for (const phase of ['running', 'admission'] as const) {
    assertSuccessorServicePhase({ ActiveState: 'active', MainPID: '456' }, phase);
    for (const MainPID of ['0', '-1', '1.2', '', 'unknown']) assert.throws(() => assertSuccessorServicePhase({ ActiveState: 'active', MainPID }, phase));
    assert.throws(() => assertSuccessorServicePhase({ ActiveState: 'inactive', MainPID: '0' }, phase));
  }
});

function completedRestart() {
  const f = fixture(), completionSha256 = 'e'.repeat(64);
  const completed: SuccessorHistoryEntry = { intent: f.intent, intentSha256: digest(bytes(f.intent)), completionSha256,
    completion: { version: 1, kind: 'machine-successor-completed', operationId: f.intent.operationId,
      intentSha256: digest(bytes(f.intent)), claimSha256: 'd'.repeat(64), previousCompletionSha256: null, recipient: f.recipient } };
  const intent = createSuccessorHandoff({ ...f.intent.request, action: 'restart', previousCompletionSha256: completionSha256 },
    f.preparation, f.prepared, f.intent.issuer);
  intent.retainedStateSha256 = 'f'.repeat(64);
  const pending: SuccessorHistoryEntry = { intent, intentSha256: digest(bytes(intent)) };

  return { ...f, completed, intent, pending };
}

test('completed inactive successor can request a fresh restart without treating historical boot or PID as current authority', () => {
  const f = completedRestart(), inactive = { ActiveState: 'inactive', MainPID: '0', Result: 'success', ExecMainStatus: '0', InvocationID: '' };
  assert.equal(assertSuccessorHandoffTip(f.intent, f.completed, inactive, f.intent.retainedStateSha256), undefined);
  for (const fault of [{ ActiveState: 'failed' }, { MainPID: '456' }, { Result: 'exit-code' }, { ExecMainStatus: '1' }]) {
    assert.throws(() => assertSuccessorHandoffTip(f.intent, f.completed, { ...inactive, ...fault }, f.intent.retainedStateSha256));
  }
  assert.throws(() => assertSuccessorHandoffTip(f.intent, { ...f.completed, completion: undefined }, inactive, f.intent.retainedStateSha256));
  assert.throws(() => assertSuccessorHandoffTip(f.intent, { ...f.completed, completionSha256: '0'.repeat(64) }, inactive, f.intent.retainedStateSha256));
  assert.throws(() => assertSuccessorRetainedState(f.snapshot, { retainedAuthoritySha256: f.snapshot.retainedAuthoritySha256,
    retainedStateSha256: '0'.repeat(64) }, 'offline', f.intent.retainedStateSha256));
});

test('durable restart source requires the exact fresh unconsumed intent immediately after its completed predecessor', () => {
  const f = completedRestart();
  assert.equal(assertSuccessorRestartPending(f.intent, [f.completed, f.pending]), f.completed);
  for (const history of [[], [f.completed], [f.pending], [{ ...f.completed, completion: undefined }, f.pending],
    [{ ...f.completed, completionSha256: '0'.repeat(64) }, f.pending],
    [f.completed, { ...f.pending, intent: { ...f.intent, retainedStateSha256: '0'.repeat(64) } }],
    [f.completed, { ...f.pending, ticket: { version: 1 as const, kind: 'machine-successor-start' as const,
      operationId: f.intent.operationId, intentSha256: f.pending.intentSha256, issuer: f.intent.issuer } }],
    [f.completed, { ...f.pending, completion: f.completed.completion }]]) {
    assert.throws(() => assertSuccessorRestartPending(f.intent, history));
  }
});

function restartPlatform(t: TestContext, state: 'active' | 'inactive') {
  const f = completedRestart(), events: string[] = [];
  let failure: string | undefined;
  t.mock.method(MachineSuccessorAuthority.prototype, 'assertRestartSource', async () => {
    events.push('fresh-state-and-source'); if (failure === 'changed-state') throw new Error('Synthetic changed retained state'); return state;
  });
  t.mock.method(MachineSuccessorAuthorizer.prototype, 'assertLive', async () => { events.push('live-issuer'); });
  t.mock.method(LinuxMachineService.prototype, 'stopAndConfirm', async () => { events.push('stop'); });
  t.mock.method(LinuxMachineUnitQuarantine.prototype, 'before', async () => {
    events.push('inactive-unit-jobs-cgroup'); if (failure) throw new Error('Synthetic ' + failure);
  });
  const platform = new LinuxMachineSuccessorPlatform(undefined, undefined,
    async installationId => new LinuxMachineService(installationId, f.predecessor.config.disk.mountpoint));

  return { ...f, events, platform, fail(value: string) { failure = value; } };
}

test('actual native platform revalidates an inactive completed restart and never sends an unnecessary stop', async t => {
  const f = restartPlatform(t, 'inactive'); await f.platform.stopAndConfirm(f.intent);
  assert.deepEqual(f.events, ['fresh-state-and-source', 'live-issuer', 'inactive-unit-jobs-cgroup']);
});

test('actual native platform retains graceful stop only for the exact live completed restart source', async t => {
  const f = restartPlatform(t, 'active'); await f.platform.stopAndConfirm(f.intent);
  assert.deepEqual(f.events, ['fresh-state-and-source', 'live-issuer', 'stop', 'inactive-unit-jobs-cgroup']);
});

test('actual inactive restart platform refuses changed retained state, unknown queued jobs and nonempty cgroup without stopping or starting', async t => {
  const f = restartPlatform(t, 'inactive');
  for (const failure of ['changed-state', 'unknown-queued-job', 'populated-cgroup']) {
    f.events.length = 0; f.fail(failure); await assert.rejects(f.platform.stopAndConfirm(f.intent));
    assert.ok(f.events.includes('fresh-state-and-source'));
    if (failure !== 'changed-state') assert.ok(f.events.includes('inactive-unit-jobs-cgroup'));
    assert.ok(!f.events.includes('stop'));
  }
});

test('running verification before explicit restart stop uses only its exact completed predecessor before a new ticket or claim', () => {
  const f = fixture(), completionSha256 = 'e'.repeat(64), freshState = 'f'.repeat(64);
  const completed: SuccessorHistoryEntry = { intent: f.intent, intentSha256: digest(bytes(f.intent)), completionSha256,
    completion: { version: 1, kind: 'machine-successor-completed', operationId: f.intent.operationId, intentSha256: digest(bytes(f.intent)),
      claimSha256: 'd'.repeat(64), previousCompletionSha256: null, recipient: f.recipient } };
  const intent = { ...f.intent, retainedStateSha256: freshState,
    request: { ...f.intent.request, action: 'restart' as const, previousCompletionSha256: completionSha256 } };
  const pending: SuccessorHistoryEntry = { intent, intentSha256: digest(bytes(intent)) };
  assert.deepEqual(successorRunningRecipient([completed, pending], freshState), f.recipient);
  for (const history of [[], [pending], [{ ...completed, completion: undefined }, pending],
    [completed, { ...pending, intent: { ...intent, request: { ...intent.request, previousCompletionSha256: '0'.repeat(64) } } }],
    [completed, { ...pending, intent: { ...intent, request: { ...f.intent.request } } }],
    [completed, { ...pending, ticket: { version: 1 as const, kind: 'machine-successor-start' as const, operationId: intent.operationId,
      intentSha256: pending.intentSha256, issuer: intent.issuer } }]]) {
    assert.throws(() => successorRunningRecipient(history, freshState));
  }
  assert.throws(() => successorRunningRecipient([completed, pending], f.snapshot.retainedStateSha256));
  const claimed = { ...pending, claim: { version: 1 as const, kind: 'machine-successor-claim' as const,
    operationId: intent.operationId, ticketSha256: '0'.repeat(64), recipient: { ...f.recipient, pid: 789 } } };
  assert.deepEqual(successorRunningRecipient([completed, claimed], freshState), claimed.claim.recipient);
});

test('complete mount inventory rejects same-device nested bind aliases and different devices while allowing the operator root bind', () => {
  const root = '/srv/gaia-data-synthetic';
  const base = '1 0 8:0 / / rw - ext4 /dev/root rw\n2 1 8:17 / ' + root + ' rw - ext4 /dev/data rw\n';
  assertSuccessorRetainedMounts(base, root, '8:17');
  assertSuccessorRetainedMounts(base + '3 2 8:17 / ' + root + ' ro - ext4 /dev/data rw\n', root, '8:17');
  for (const extra of ['3 2 8:17 / ' + root + '/machine-agent ro - ext4 /dev/data rw\n',
    '3 2 8:17 / ' + root + '/managed-workspaces/a\\040b ro - ext4 /dev/data rw\n',
    '3 2 8:18 / ' + root + '/managed-workspaces ro - ext4 /dev/other rw\n']) {
    assert.throws(() => assertSuccessorRetainedMounts(base + extra, root, '8:17'));
  }
  for (const invalid of [base.replace('2 1 8:17', '2 1 8:18'), base.replace('8:17 / ', '8:17 /subtree '),
    base.replace(root + ' rw - ext4', root + ' rw - tmpfs'), '', 'malformed']) {
    assert.throws(() => assertSuccessorRetainedMounts(invalid, root, '8:17'));
  }
});

test('original quarantine terminal must retain exact disposition, matching mask and independently inspected public authority', () => {
  const f = fixture(), quarantine: MachineQuarantineIntent = { version: 1, dispositionId: randomUUID(),
    request: { installationId: f.request.predecessorId, pendingSha256: f.snapshot.pendingSha256, selectionSha256: digest(f.predecessor.selectionBytes),
      inspectionId: randomUUID(), inspectionSha256: 'f'.repeat(64) }, snapshotSha256: 'e'.repeat(64), observationSha256: 'd'.repeat(64), issuer: f.issuer };
  const observations: QuarantineObservations = { configurationSha256: digest(f.predecessor.configurationBytes), installationSha256: digest(f.predecessor.serviceBytes),
    selectionSha256: digest(f.predecessor.selectionBytes), bootstrapAuthoritySha256: digest(f.predecessor.bootstrapBytes), retainedStateSha256: f.snapshot.retainedStateSha256,
    installedAndBootstrapTreesVerified: true, existingIdentityAndRetainedIdleObserved: true, retainedDataReadOnlyInInspector: true,
    inspector: { pid: f.issuer.pid, unit: f.issuer.unit, invocationId: f.issuer.invocationId }, service: {
      unit: 'gaia-workspace-machine-agent-verified@' + f.request.predecessorId + '.service', activeState: 'inactive', mainPid: 0,
      invocationId: 'a'.repeat(32), result: 'success', exitCode: '0' } };
  const original = { inspection: { observations } };
  const mask = { path: '/etc/systemd/system/' + observations.service.unit, device: '8', inode: '123', target: '/dev/null', dropIn: null };
  const masked = { version: 1, dispositionId: quarantine.dispositionId, intentSha256: digest(bytes(quarantine)),
    disposition: 'abandoned_outcome_unknown', admissionAllowed: false, mask };
  const terminal = { ...masked, observations, gracefulApplicationDrainProven: false, physicalWriterFenceProven: false };
  assert.deepEqual(assertSuccessorQuarantineRecords(quarantine, original, bytes(masked), bytes(terminal), f.predecessor), {
    mask, retainedStateSha256: f.snapshot.retainedStateSha256 });
  for (const change of [{ version: 2 }, { dispositionId: randomUUID() }, { intentSha256: '0'.repeat(64) },
    { disposition: 'safe' }, { admissionAllowed: true }, { gracefulApplicationDrainProven: true }, { physicalWriterFenceProven: true },
    { extra: 'unknown-v1-field' },
    { mask: { ...mask, inode: '999' } }, { observations: { ...observations, configurationSha256: '0'.repeat(64) } },
    { observations: { ...observations, retainedDataReadOnlyInInspector: false } },
    { observations: { ...observations, service: { ...observations.service, mainPid: 456 } } }]) {
    assert.throws(() => assertSuccessorQuarantineRecords(quarantine, original, bytes(masked), bytes({ ...terminal, ...change }), f.predecessor));
  }
  assert.throws(() => assertSuccessorQuarantineRecords(quarantine, original, bytes({ ...masked, extra: 'unknown-v1-field' }), bytes(terminal), f.predecessor));
});

test('authority rejects caller-shaped preparation before tree verification or any runtime mutation', async () => {
  const f = fixture(); let calls = 0;
  const authority = new MachineSuccessorAuthority(async () => { calls++; throw new Error('Must not reach verifier'); });
  await assert.rejects(authority.observePreparation({ ...f.request, predecessorId: '../escape' }));
  await assert.rejects(authority.verifyPrepared(f.preparation, { ...f.prepared, successorId: randomUUID() }, 'offline'));
  assert.equal(calls, 0);
});
