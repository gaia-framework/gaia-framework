import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { readSuccessorHistory } from './MachineSuccessorHistory.js';
import { createSuccessorHandoff, createSuccessorPreparation, type NativeSuccessorRecipient,
  type SuccessorHandoffIntent, type SuccessorPreparationReceipt } from './MachineSuccessorIntent.js';
import { parseSuccessorPreparation, parseSuccessorPrepared } from './MachineSuccessorRecords.js';
import { MachineSuccessorAuthorizer, successorIssuerUnit } from './MachineSuccessorAuthorizer.js';
import { MachineSuccessorFiles } from './MachineSuccessorFiles.js';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';

const bytes = (value: unknown) => JSON.stringify(value) + '\n';
function fixture() {
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(),
    unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: 'b'.repeat(64) };
  const request = { predecessorId: randomUUID(), terminalSha256: '1'.repeat(64), releaseId: randomUUID(), manifestSha256: '2'.repeat(64) };
  const preparation = createSuccessorPreparation(request, { predecessorInput: { device: '8', inode: '1' }, pendingSha256: '3'.repeat(64),
    quarantineSha256: '4'.repeat(64), terminalSha256: request.terminalSha256, originalSha256: '5'.repeat(64), configurationSha256: '6'.repeat(64),
    retainedAuthoritySha256: '7'.repeat(64), retainedStateSha256: '8'.repeat(64), candidateManifestSha256: request.manifestSha256,
    predecessorCodeSha256: '9'.repeat(64), maskSha256: '0'.repeat(64) }, issuer);
  const prepared: SuccessorPreparationReceipt = { version: 1, kind: 'machine-successor-prepared', preparationSha256: digest(bytes(preparation)),
    successorId: preparation.successorId, successorInput: { device: '8', inode: '2' }, bootstrapAuthoritySha256: 'b'.repeat(64),
    serviceSha256: 'c'.repeat(64), selectionSha256: 'd'.repeat(64) };
  const handoffIssuer = { ...issuer, unit: 'gaia-machine-successor-handoff-' + randomUUID() + '.service' };
  const intent = createSuccessorHandoff({ action: 'activate', successorId: preparation.successorId,
    preparationSha256: prepared.preparationSha256, previousCompletionSha256: null }, preparation, prepared, handoffIssuer);
  const recipient: NativeSuccessorRecipient = { version: 1, installationId: preparation.successorId, pid: 456, startTime: '456',
    bootId: issuer.bootId, unit: 'gaia-workspace-machine-agent-verified@' + preparation.successorId + '.service',
    invocationId: 'e'.repeat(32), commandSha256: 'f'.repeat(64), input: prepared.successorInput,
    configurationSha256: preparation.snapshot.configurationSha256, serviceSha256: prepared.serviceSha256,
    selectionSha256: prepared.selectionSha256, bootstrapAuthoritySha256: prepared.bootstrapAuthoritySha256 };
  const files = new Map<string, string>();
  const add = (operation: SuccessorHandoffIntent, phase: string, value: object) => files.set(operation.operationId + '.' + phase + '.json', bytes(value));
  const complete = (operation = intent, subject = recipient) => {
    add(operation, 'intent', operation);
    const ticket = { version: 1, kind: 'machine-successor-start', operationId: operation.operationId,
      intentSha256: digest(bytes(operation)), issuer: operation.issuer };
    add(operation, 'start', ticket);
    const claim = { version: 1, kind: 'machine-successor-claim', operationId: operation.operationId, ticketSha256: digest(bytes(ticket)), recipient: subject };
    add(operation, 'claim', claim);
    const completion = { version: 1, kind: 'machine-successor-completed', operationId: operation.operationId,
      intentSha256: digest(bytes(operation)), claimSha256: digest(bytes(claim)), previousCompletionSha256: operation.request.previousCompletionSha256,
      recipient: subject };
    add(operation, 'completed', completion);
    return digest(bytes(completion));
  };

  return { preparation, prepared, intent, recipient, files, add, complete, handoffIssuer };
}

/** The actual ledger uses strict synthetic history and an immutable writer that rejects the read-only host path. */
function aliasLedger(t: TestContext) {
  const f = fixture(), host = machineServiceInstance(f.preparation.successorId).input;
  const inputAlias = '/etc/gaia/workspace-machine-agent', observed: string[] = [], writes: string[] = [];
  const identities = new Map([
    [host, { ...f.prepared.successorInput }], [inputAlias, { ...f.prepared.successorInput }],
    [host + '/successor-history', { device: '8', inode: '3' }],
    [inputAlias + '/successor-history', { device: '8', inode: '3' }],
  ]);
  const issuer = new MachineSuccessorAuthorizer();
  t.mock.method(issuer, 'assertLive', async () => {});
  const ledger = new MachineSuccessorFiles(issuer, async path => {
    const normalized = path.replaceAll('\\', '/'); observed.push(normalized);
    const identity = identities.get(normalized); assert.ok(identity, 'Only fixed successor input/history paths can be observed');
    return { ...identity };
  });
  t.mock.method(ledger, 'readPrepared', async () => ({ preparation: f.preparation, prepared: f.prepared }));
  t.mock.method(ledger, 'preparedForRecipient', async () => ({ preparation: f.preparation, prepared: f.prepared }));
  t.mock.method(ledger, 'history', async () => readSuccessorHistory(f.files, f.preparation, f.prepared));
  let afterWrite: (() => void) | undefined;
  t.mock.method(MachineQuarantineStorage.prototype, 'write', async (path: string, value: object) => {
    const normalized = path.replaceAll('\\', '/');
    if (!normalized.startsWith(inputAlias + '/successor-history/')) throw Object.assign(new Error('Read-only host path'), { code: 'EROFS' });
    const name = normalized.split('/').at(-1)!;
    if (f.files.has(name)) throw Object.assign(new Error('Immutable phase exists'), { code: 'EEXIST' });
    const contents = bytes(value); f.files.set(name, contents); writes.push(normalized); afterWrite?.(); return contents;
  });

  return { ...f, ledger, identities, observed, writes, host, inputAlias, afterWrite(action: () => void) { afterWrite = action; } };
}

test('actual handoff ledger writes authorization, ticket, claim and completion only through the exact writable input bind', async t => {
  const f = aliasLedger(t);
  await f.ledger.authorize(f.intent); await f.ledger.ticket(f.intent); await f.ledger.claim(f.recipient);
  const completedSha256 = await f.ledger.complete(f.intent, f.recipient);
  assert.equal(f.writes.length, 4); assert.equal(f.observed.length, 32);
  assert.deepEqual(f.writes.map(path => path.split('.').at(-2)), ['intent', 'start', 'claim', 'completed']);
  const latest = readSuccessorHistory(f.files, f.preparation, f.prepared).at(-1)!;
  assert.equal(latest.completionSha256, completedSha256); assert.deepEqual(latest.completion?.recipient, f.recipient);
});

test('copied, rebound or wrong-history input aliases refuse before writing a handoff phase', async t => {
  const f = aliasLedger(t);
  for (const target of [f.inputAlias, f.host, f.inputAlias + '/successor-history']) {
    const original = f.identities.get(target)!; f.identities.set(target, { ...original, inode: '999' });
    await assert.rejects(f.ledger.authorize(f.intent)); assert.equal(f.writes.length, 0); assert.equal(f.files.size, 0);
    f.identities.set(target, original);
  }
});

test('alias replacement after a durable phase preserves the uncertain intent and cannot issue the next ticket', async t => {
  const f = aliasLedger(t);
  f.afterWrite(() => f.identities.set(f.inputAlias, { device: '8', inode: '999' }));
  await assert.rejects(f.ledger.authorize(f.intent));
  assert.equal(f.writes.length, 1); assert.equal(f.files.size, 1);
  await assert.rejects(f.ledger.ticket(f.intent)); assert.equal(f.writes.length, 1);
  assert.equal(readSuccessorHistory(f.files, f.preparation, f.prepared)[0].completion, undefined);
});

test('private-path reader refusal never falls back to a broader host write grant', async t => {
  const f = aliasLedger(t);
  f.identities.delete(f.inputAlias + '/successor-history');
  await assert.rejects(f.ledger.authorize(f.intent)); assert.equal(f.writes.length, 0);
});

test('immutable successor history requires a complete claim chain bound to the one actual input inode', () => {
  const f = fixture(); f.complete();
  const history = readSuccessorHistory(f.files, f.preparation, f.prepared);
  assert.equal(history.length, 1); assert.deepEqual(history[0].completion?.recipient, f.recipient);
  const original = [...f.files];
  f.complete(f.intent, { ...f.recipient, input: { ...f.recipient.input, inode: '3' } });
  assert.throws(() => readSuccessorHistory(f.files, f.preparation, f.prepared));
  assert.notDeepEqual([...f.files], original);
});

test('explicit fresh restart appends to one completed predecessor and an interrupted new handoff remains the tip', () => {
  const f = fixture(), previousCompletionSha256 = f.complete();
  const next = createSuccessorHandoff({ ...f.intent.request, action: 'restart', previousCompletionSha256 }, f.preparation, f.prepared, f.handoffIssuer);
  f.add(next, 'intent', next);
  const history = readSuccessorHistory(f.files, f.preparation, f.prepared);
  assert.equal(history.length, 2); assert.equal(history[1].intent.operationId, next.operationId); assert.equal(history[1].completion, undefined);
  assert.notEqual(next.operationId, f.intent.operationId);
});

test('forked, orphaned, unknown and filename-mismatched histories refuse without consuming or modifying a record', () => {
  const make = (change: (f: ReturnType<typeof fixture>) => void) => {
    const f = fixture(); f.complete(); change(f); const before = [...f.files];
    assert.throws(() => readSuccessorHistory(f.files, f.preparation, f.prepared)); assert.deepEqual([...f.files], before);
  };
  make(f => f.files.set('unknown.json', '{}'));
  make(f => f.files.delete(f.intent.operationId + '.start.json'));
  make(f => { const first = f.files.get(f.intent.operationId + '.intent.json')!; f.files.delete(f.intent.operationId + '.intent.json'); f.files.set(randomUUID() + '.intent.json', first); });
  make(f => { const next = createSuccessorHandoff({ ...f.intent.request, action: 'restart', previousCompletionSha256: '0'.repeat(64) }, f.preparation, f.prepared, f.handoffIssuer); f.add(next, 'intent', next); });
  make(f => { const fork = createSuccessorHandoff(f.intent.request, f.preparation, f.prepared, f.handoffIssuer); f.add(fork, 'intent', fork); });
});

test('copied configuration, wrong native invocation and different public bindings do not match an existing completed claim', () => {
  for (const mutation of [{ invocationId: '1'.repeat(32) }, { pid: 999 }, { selectionSha256: '0'.repeat(64) }, { installationId: randomUUID() }]) {
    const f = fixture(); f.complete();
    const path = f.intent.operationId + '.completed.json', value = JSON.parse(f.files.get(path)!);
    value.recipient = { ...value.recipient, ...mutation }; f.files.set(path, bytes(value));
    assert.throws(() => readSuccessorHistory(f.files, f.preparation, f.prepared));
  }
});

test('successor preparation and recipient records reject unknown fields, invalid inodes and contradictory manifests', () => {
  const f = fixture(); assert.deepEqual(parseSuccessorPreparation(bytes(f.preparation)), f.preparation);
  assert.deepEqual(parseSuccessorPrepared(bytes(f.prepared)), f.prepared);
  assert.throws(() => parseSuccessorPreparation(bytes({ ...f.preparation, resolved: true })));
  assert.throws(() => parseSuccessorPrepared(bytes({ ...f.prepared, successorInput: { device: 8, inode: '2' } })));
  assert.throws(() => parseSuccessorPreparation(bytes({ ...f.preparation, snapshot: { ...f.preparation.snapshot, candidateManifestSha256: '0'.repeat(64) } })));
});

test('successor issuers use distinct exact native roles rather than maintenance, quarantine, or caller-selected units', () => {
  const unit = 'gaia-machine-successor-handoff-' + randomUUID() + '.service';
  assert.equal(successorIssuerUnit('0::/system.slice/' + unit, 'successor-handoff'), unit);
  for (const groups of ['0::/system.slice/other.service', '0::/one\n0::/two', '0::/system.slice/' + unit.replace('successor-handoff', 'maintenance')]) {
    assert.throws(() => successorIssuerUnit(groups, 'successor-handoff'));
  }
  assert.throws(() => successorIssuerUnit('0::/system.slice/' + unit, 'successor-preparation'));
});
