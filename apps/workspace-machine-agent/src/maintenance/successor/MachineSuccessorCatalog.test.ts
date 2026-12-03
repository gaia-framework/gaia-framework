import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineMaintenancePendingError } from '../activation/MachineMaintenancePendingError.js';
import { assertSuccessorCatalogEntries, type SuccessorCatalogAllowance, type SuccessorCatalogEntry } from './MachineSuccessorCatalog.js';
import { createSuccessorPreparation, type SuccessorPreparationReceipt } from './MachineSuccessorIntent.js';

/** Policy inputs are already guarded host-reader observations, not actual Linux/catalog qualification. */
function fixture() {
  const request = { predecessorId: randomUUID(), terminalSha256: '1'.repeat(64), releaseId: randomUUID(), manifestSha256: '2'.repeat(64) };
  const predecessor: SuccessorCatalogEntry = { installationId: request.predecessorId, input: { device: '8', inode: '1' },
    pending: 'original pending bytes', quarantine: 'original quarantine bytes', quarantineHistory: true };
  const preparation = createSuccessorPreparation(request, { predecessorInput: predecessor.input,
    pendingSha256: digest(predecessor.pending!), quarantineSha256: digest(predecessor.quarantine!), terminalSha256: request.terminalSha256,
    originalSha256: '3'.repeat(64), configurationSha256: '4'.repeat(64), retainedAuthoritySha256: '5'.repeat(64), retainedStateSha256: '6'.repeat(64),
    candidateManifestSha256: request.manifestSha256, predecessorCodeSha256: '7'.repeat(64), maskSha256: '8'.repeat(64) },
  { version: 1, pid: 1, startTime: '1', bootId: randomUUID(), unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service',
    invocationId: 'a'.repeat(32), commandSha256: '9'.repeat(64) });
  const prepared: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', successorId: preparation.successorId,
    preparationSha256: digest(JSON.stringify(preparation) + '\n'), successorInput: { device: '8', inode: '2' },
    bootstrapAuthoritySha256: 'b'.repeat(64), serviceSha256: 'c'.repeat(64), selectionSha256: 'd'.repeat(64) };
  const unrelated = (): SuccessorCatalogEntry => ({ installationId: randomUUID(), input: { device: '8', inode: '3' }, quarantineHistory: false });
  const staged = (): SuccessorCatalogEntry => ({ installationId: preparation.successorId, input: prepared.successorInput,
    preparation: JSON.stringify(preparation) + '\n', quarantineHistory: false });
  const stage = (ready = false) => {
    predecessor.preparation = JSON.stringify(preparation) + '\n';
    predecessor.successorHistory = ready ? [preparation.operationId + '.prepared.json'] : [];
    const successor = staged();
    if (ready) { successor.prepared = JSON.stringify(prepared) + '\n'; successor.successorHistory = []; }
    const allowance: SuccessorCatalogAllowance = { request, preparation, prepared, phase: ready ? 'ready' : 'staging' };
    return { successor, allowance };
  };

  return { request, preparation, prepared, predecessor, unrelated, stage };
}

test('successor catalog accounts every installation and never skips a foreign pending or terminal quarantine', () => {
  const f = fixture(), allowance: SuccessorCatalogAllowance = { request: f.request, phase: 'before-preparation' };
  assertSuccessorCatalogEntries([f.predecessor, f.unrelated()], allowance);
  for (const mutation of [{ pending: 'foreign legacy intent' }, { quarantine: 'foreign intent', quarantineHistory: true },
    { quarantineHistory: true }, { preparation: JSON.stringify(f.preparation) }, { successorHistory: [] }]) {
    const entries = [f.predecessor, { ...f.unrelated(), ...mutation }], before = structuredClone(entries);
    assert.throws(() => assertSuccessorCatalogEntries(entries, allowance), MachineMaintenancePendingError);
    assert.deepEqual(entries, before);
  }
});

test('preparation refuses earlier preparation markers and cannot adopt a newly created successor namespace', () => {
  const f = fixture(); f.predecessor.preparation = JSON.stringify(f.preparation) + '\n';
  assert.throws(() => assertSuccessorCatalogEntries([f.predecessor], { request: f.request, phase: 'before-preparation' }), MachineMaintenancePendingError);
  f.predecessor.successorHistory = [];
  assertSuccessorCatalogEntries([f.predecessor], { request: f.request, preparation: f.preparation, phase: 'prepared-intent' });
  const { successor } = f.stage();
  assert.throws(() => assertSuccessorCatalogEntries([f.predecessor, successor], { request: f.request, preparation: f.preparation, phase: 'prepared-intent' }));
});

test('staging and ready phases require their exact record/inode boundaries rather than equal copied configuration', () => {
  const f = fixture(), staged = f.stage();
  assertSuccessorCatalogEntries([f.predecessor, staged.successor], staged.allowance);
  assert.throws(() => assertSuccessorCatalogEntries([f.predecessor, { ...staged.successor, input: { device: '8', inode: '99' } }], staged.allowance));
  staged.successor.successorHistory = [];
  assert.throws(() => assertSuccessorCatalogEntries([f.predecessor, staged.successor], staged.allowance));
  const ready = f.stage(true); assertSuccessorCatalogEntries([f.predecessor, ready.successor], ready.allowance);
  assert.throws(() => assertSuccessorCatalogEntries([f.predecessor, { ...ready.successor, prepared: undefined }], ready.allowance));
});

test('missing, duplicated, malformed or foreign catalog identities remain refusals for a valid recipient', () => {
  const f = fixture(), { successor, allowance } = f.stage(true);
  for (const entries of [[successor], [f.predecessor], [f.predecessor, successor, { ...successor }],
    [f.predecessor, successor, { ...f.unrelated(), installationId: '../foreign' }]]) {
    assert.throws(() => assertSuccessorCatalogEntries(entries, allowance));
  }
});

test('changed original pending bytes, quarantine bytes, input inode or extra predecessor history cannot authorize a handoff', () => {
  for (const change of [{ pending: 'changed' }, { quarantine: 'changed' }, { input: { device: '8', inode: '99' } },
    { successorHistory: ['unexpected.json'] }]) {
    const f = fixture(), { successor, allowance } = f.stage(true);
    assert.throws(() => assertSuccessorCatalogEntries([{ ...f.predecessor, ...change }, successor], allowance));
  }
});
