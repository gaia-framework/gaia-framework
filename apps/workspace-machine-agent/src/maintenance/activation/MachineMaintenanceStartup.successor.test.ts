import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { MachineMaintenanceCatalog } from './MachineMaintenanceCatalog.js';
import { MachineMaintenanceFiles } from './MachineMaintenanceFiles.js';
import { assertMaintenanceBootstrapAllowed, assertMaintenanceStartupAllowed, claimMaintenanceStartup } from './MachineMaintenanceStartup.js';
import { MachineNativeRecipientReader } from '../successor/MachineNativeRecipient.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { MachineSuccessorAuthority } from '../successor/MachineSuccessorAuthority.js';
import { MachineSuccessorAuthorizer } from '../successor/MachineSuccessorAuthorizer.js';
import { MachineSuccessorFiles } from '../successor/MachineSuccessorFiles.js';
import { createSuccessorHandoff, createSuccessorPreparation, type NativeSuccessorRecipient, type SuccessorPreparationReceipt } from '../successor/MachineSuccessorIntent.js';
import type { SuccessorHistoryEntry } from '../successor/MachineSuccessorHistory.js';

/** The shipped startup entrypoints use actual admission composition with synthetic kernel/ledger ports. */
function nativeFixture(t: TestContext) {
  const issuer = { version: 1 as const, pid: 1, startTime: '1', bootId: randomUUID(), invocationId: 'a'.repeat(32),
    commandSha256: 'b'.repeat(64), unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service' };
  const preparation = createSuccessorPreparation({ predecessorId: randomUUID(), terminalSha256: '1'.repeat(64),
    releaseId: randomUUID(), manifestSha256: '2'.repeat(64) }, { predecessorInput: { device: '8', inode: '1' },
    pendingSha256: '3'.repeat(64), quarantineSha256: '4'.repeat(64), terminalSha256: '1'.repeat(64), originalSha256: '5'.repeat(64),
    configurationSha256: '6'.repeat(64), retainedAuthoritySha256: '7'.repeat(64), retainedStateSha256: '8'.repeat(64),
    candidateManifestSha256: '2'.repeat(64), predecessorCodeSha256: '9'.repeat(64), maskSha256: '0'.repeat(64) }, issuer);
  const prepared: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', preparationSha256: 'a'.repeat(64),
    successorId: preparation.successorId, successorInput: { device: '8', inode: '2' }, bootstrapAuthoritySha256: 'b'.repeat(64),
    serviceSha256: 'c'.repeat(64), selectionSha256: 'd'.repeat(64) };
  const intent = createSuccessorHandoff({ action: 'activate', successorId: preparation.successorId,
    preparationSha256: prepared.preparationSha256, previousCompletionSha256: null }, preparation, prepared,
  { ...issuer, unit: issuer.unit.replace('preparation', 'handoff') });
  const recipient: NativeSuccessorRecipient = { version: 1, installationId: preparation.successorId, pid: 2, startTime: '2',
    bootId: issuer.bootId, invocationId: 'e'.repeat(32), commandSha256: 'f'.repeat(64),
    unit: 'gaia-workspace-machine-agent-verified@' + preparation.successorId + '.service', input: prepared.successorInput,
    configurationSha256: preparation.snapshot.configurationSha256, serviceSha256: prepared.serviceSha256,
    selectionSha256: prepared.selectionSha256, bootstrapAuthoritySha256: prepared.bootstrapAuthoritySha256 };
  const entry: SuccessorHistoryEntry = { intent, intentSha256: '1'.repeat(64), ticketSha256: '2'.repeat(64),
    ticket: { version: 1, kind: 'machine-successor-start', operationId: intent.operationId, intentSha256: '1'.repeat(64), issuer: intent.issuer } };
  let claims = 0, observations = 0, live = true;
  t.mock.method(MachineQuarantineStorage.prototype, 'read', async () => JSON.stringify(preparation) + '\n');
  t.mock.method(MachineNativeRecipientReader.prototype, 'captureCurrent', async () => structuredClone(recipient));
  t.mock.method(MachineSuccessorAuthority.prototype, 'verifyRecipient', async () => { observations++; });
  t.mock.method(MachineSuccessorFiles.prototype, 'preparedForRecipient', async () => ({ preparation, prepared }));
  t.mock.method(MachineSuccessorFiles.prototype, 'history', async () => [entry]);
  t.mock.method(MachineSuccessorAuthorizer.prototype, 'assertLive', async () => { if (!live) throw new Error('Synthetic issuer exited'); });
  t.mock.method(MachineSuccessorFiles.prototype, 'claim', async (context: NativeSuccessorRecipient) => {
    assert.equal(entry.claim, undefined); claims++;
    entry.claim = { version: 1, kind: 'machine-successor-claim', operationId: intent.operationId,
      ticketSha256: entry.ticketSha256!, recipient: structuredClone(context) };
  });
  const fallback = t.mock.method(MachineMaintenanceFiles.prototype, 'pending', async () => { throw new Error('Legacy fallback reached'); });

  return { preparation, prepared, entry, recipient, fallback, counts: () => ({ claims, observations }), exitIssuer() { live = false; } };
}

test('real bootstrap and agent startup composition consumes one fresh ticket and returns a closed work gate', async t => {
  const f = nativeFixture(t);
  await assertMaintenanceBootstrapAllowed();
  await assert.rejects(claimMaintenanceStartup('0'.repeat(64),
    { version: 2, operationId: f.preparation.operationId, releaseId: f.preparation.request.releaseId, manifestSha256: f.preparation.request.manifestSha256 }));
  assert.equal(f.counts().claims, 0);
  await claimMaintenanceStartup(f.prepared.selectionSha256,
    { version: 2, operationId: f.preparation.operationId, releaseId: f.preparation.request.releaseId, manifestSha256: f.preparation.request.manifestSha256 });
  const admission = await assertMaintenanceStartupAllowed();
  assert.ok(admission); await assert.rejects(admission.assertAbsent());
  await assert.rejects(claimMaintenanceStartup(f.prepared.selectionSha256,
    { version: 2, operationId: f.preparation.operationId, releaseId: f.preparation.request.releaseId, manifestSha256: f.preparation.request.manifestSha256 }));
  assert.equal(f.counts().claims, 1); assert.ok(f.counts().observations >= 4); assert.equal(f.fallback.mock.callCount(), 0);
});

test('real startup composition never falls back after native context or fresh issuer refusal', async t => {
  const f = nativeFixture(t); f.exitIssuer();
  await assert.rejects(assertMaintenanceBootstrapAllowed(), /issuer exited/);
  t.mock.method(MachineNativeRecipientReader.prototype, 'captureCurrent', async () => { throw new Error('Synthetic direct/container process'); });
  await assert.rejects(assertMaintenanceStartupAllowed(), /direct\/container/);
  assert.equal(f.counts().claims, 0); assert.equal(f.fallback.mock.callCount(), 0);
});

test('completed recipient startup keeps issuer history but rejects an unapproved later native invocation', async t => {
  const f = nativeFixture(t);
  await claimMaintenanceStartup(f.prepared.selectionSha256,
    { version: 2, operationId: f.preparation.operationId, releaseId: f.preparation.request.releaseId, manifestSha256: f.preparation.request.manifestSha256 });
  f.entry.completion = { version: 1, kind: 'machine-successor-completed', operationId: f.entry.intent.operationId,
    intentSha256: f.entry.intentSha256, claimSha256: '3'.repeat(64), previousCompletionSha256: null, recipient: structuredClone(f.recipient) };
  f.exitIssuer(); const admission = await assertMaintenanceStartupAllowed(); assert.ok(admission); await admission.assertAbsent();
  f.recipient.pid++; f.recipient.invocationId = '0'.repeat(32);
  await assert.rejects(assertMaintenanceStartupAllowed()); await assert.rejects(admission.assertAbsent());
  assert.equal(f.fallback.mock.callCount(), 0);
});

test('startup without a successor marker retains the full legacy catalog refusal', { skip: process.platform !== 'linux' }, async t => {
  t.mock.method(MachineQuarantineStorage.prototype, 'read', async () => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }); });
  t.mock.method(MachineMaintenanceFiles.prototype, 'pending', async () => undefined);
  const catalog = t.mock.method(MachineMaintenanceCatalog.prototype, 'assertOnlyLocal', async () => { throw new Error('Synthetic foreign pending catalog entry'); });
  await assert.rejects(assertMaintenanceBootstrapAllowed(), /foreign pending/);
  await assert.rejects(assertMaintenanceStartupAllowed(), /foreign pending/);
  assert.equal(catalog.mock.callCount(), 2);
});
