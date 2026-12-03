import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineSuccessorCoordinator, type SuccessorLedger, type SuccessorPlatform } from './MachineSuccessorCoordinator.js';
import { parseSuccessorHandoffArguments, parseSuccessorPreparationArguments, validateSuccessorHandoffRequest,
  validateSuccessorPreparationRequest, type NativeSuccessorRecipient,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorSnapshot } from './MachineSuccessorIntent.js';

/** Synthetic transaction ports only. No actual service, retained identity, disk, network or admission is qualified. */
function fixture(failure?: string) {
  const events: string[] = [], held = new Set<string>();
  const request = parseSuccessorPreparationArguments([randomUUID(), '1'.repeat(64), randomUUID(), '2'.repeat(64)]);
  const issuer = { version: 1 as const, pid: 123, startTime: '123', bootId: randomUUID(),
    unit: 'gaia-machine-successor-preparation-' + randomUUID() + '.service', invocationId: 'a'.repeat(32), commandSha256: '3'.repeat(64) };
  const snapshot: SuccessorSnapshot = { predecessorInput: { device: '8', inode: '1' }, pendingSha256: '4'.repeat(64),
    quarantineSha256: '5'.repeat(64), terminalSha256: request.terminalSha256, originalSha256: '6'.repeat(64),
    configurationSha256: '7'.repeat(64), retainedAuthoritySha256: '8'.repeat(64), retainedStateSha256: '9'.repeat(64),
    candidateManifestSha256: request.manifestSha256, predecessorCodeSha256: 'b'.repeat(64), maskSha256: 'c'.repeat(64) };
  let preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt;
  const step = async (name: string) => { events.push(name); if (failure === name) throw new Error('Synthetic successor refusal'); };
  const lock = async (name: string) => {
    await step(name); held.add(name);
    return { async release() { held.delete(name); events.push(name + ':release'); } };
  };
  const recipient = (): NativeSuccessorRecipient => ({ version: 1, installationId: prepared.successorId, pid: 456,
    startTime: '456', bootId: issuer.bootId, unit: 'gaia-workspace-machine-agent-verified@' + prepared.successorId + '.service',
    invocationId: 'd'.repeat(32), commandSha256: 'e'.repeat(64), input: prepared.successorInput,
    configurationSha256: snapshot.configurationSha256, serviceSha256: prepared.serviceSha256,
    selectionSha256: prepared.selectionSha256, bootstrapAuthoritySha256: prepared.bootstrapAuthoritySha256 });
  const platform: SuccessorPlatform = {
    acquireCoordinator: () => lock('coordinator'), closeAdmission: () => lock('admission'), acquireOfflineLocks: () => lock('offline'),
    async observePreparation() { await step('observe'); return structuredClone(snapshot); },
    async captureIssuer() { await step('issuer:capture'); return issuer; }, async assertIssuer() { await step('issuer:live'); },
    async provision(intent) {
      await step('provision');
      assert(held.has('offline') && held.has('admission') && held.has('coordinator'));
      return { version: 1, kind: 'machine-successor-prepared', successorId: intent.successorId,
        preparationSha256: digest(JSON.stringify(intent) + '\n'), successorInput: { device: '8', inode: '2' },
        bootstrapAuthoritySha256: 'f'.repeat(64), serviceSha256: '0'.repeat(64), selectionSha256: 'a'.repeat(64) };
    },
    async verifyPrepared(_preparation, _prepared, phase) { await step('verify:' + phase); },
    async assertHandoffSource() { await step('source'); return snapshot.retainedStateSha256; }, async stopAndConfirm() { await step('stop'); },
    async startAndConfirm() {
      await step('start'); assert(!held.has('offline')); assert(held.has('admission') && held.has('coordinator')); return recipient();
    },
    async assertAuthenticated() { await step('authenticated'); },
  };
  const ledger: SuccessorLedger = {
    async prepare(intent) { await step('intent:prepare'); preparation = structuredClone(intent); },
    async prepared(_intent, receipt) { await step('prepared'); prepared = structuredClone(receipt); },
    async readPrepared() { await step('read:prepared'); return { preparation, prepared }; },
    async authorize() { await step('intent:handoff'); }, async ticket() { await step('ticket'); },
    async assertClaim() { await step('claim'); }, async complete() { await step('complete'); return 'b'.repeat(64); },
  };
  const coordinator = new MachineSuccessorCoordinator(platform, ledger);
  const handoff = async (action: 'activate' | 'restart' = 'activate') => {
    const result = await coordinator.prepare(request); events.length = 0;
    return { action, ...result, previousCompletionSha256: action === 'activate' ? null : 'c'.repeat(64) };
  };

  return { coordinator, request, events, held, platform, ledger, snapshot, handoff };
}

test('successor fixed requests reject caller paths, UUIDs, commands, extra fields and ambiguous restart lineage', () => {
  const f = fixture(); validateSuccessorPreparationRequest(f.request);
  assert.throws(() => validateSuccessorPreparationRequest({ ...f.request, successorId: randomUUID() } as typeof f.request));
  assert.throws(() => parseSuccessorPreparationArguments(['../escape', '1'.repeat(64), randomUUID(), '2'.repeat(64)]));
  assert.throws(() => parseSuccessorPreparationArguments([f.request.predecessorId, '1'.repeat(64), randomUUID(), '2'.repeat(64), '/caller/path']));
  const args = ['activate', randomUUID(), '1'.repeat(64), 'initial'];
  validateSuccessorHandoffRequest(parseSuccessorHandoffArguments(args));
  for (const invalid of [['restart', ...args.slice(1)], ['activate', args[1], args[2], '2'.repeat(64)], ['start', ...args.slice(1)]]) {
    assert.throws(() => parseSuccessorHandoffArguments(invalid));
  }
});

test('successor preparation persists intent before provisioning, keeps four locks and grants no startup', async () => {
  const f = fixture(), result = await f.coordinator.prepare(f.request);
  assert.notEqual(result.successorId, f.request.predecessorId);
  assert(f.events.indexOf('intent:prepare') < f.events.indexOf('provision'));
  assert(!f.events.includes('ticket') && !f.events.includes('start') && !f.events.includes('complete'));
  assert.equal(f.held.size, 0);
});

test('successor handoff keeps admission closed through actual authentication and completion, releasing offline locks before startup', async () => {
  const f = fixture(), request = await f.handoff();
  const result = await f.coordinator.handoff(request);
  assert.equal(result.recipient.installationId, request.successorId);
  assert(f.events.indexOf('ticket') < f.events.indexOf('offline:release'));
  assert(f.events.indexOf('offline:release') < f.events.indexOf('start'));
  assert(f.events.indexOf('authenticated') < f.events.indexOf('complete'));
  assert(f.events.indexOf('complete') < f.events.indexOf('admission:release'));
  assert(!f.events.includes('stop')); assert.equal(f.held.size, 0);
});

test('explicit later restart writes its own intent before stopping and needs a new startup claim and authentication', async () => {
  const f = fixture(), request = await f.handoff('restart'); await f.coordinator.handoff(request);
  assert(f.events.indexOf('intent:handoff') < f.events.indexOf('stop'));
  assert(f.events.indexOf('stop') < f.events.indexOf('offline'));
  assert(f.events.includes('ticket') && f.events.includes('claim') && f.events.includes('authenticated'));
});

test('changed predecessor snapshot refuses after durable preparation without provisioning or reopening admission', async () => {
  const f = fixture(), observe = f.platform.observePreparation; let calls = 0;
  f.platform.observePreparation = async request => ({ ...await observe(request), ...(calls++ ? { maskSha256: '0'.repeat(64) } : {}) });
  await assert.rejects(f.coordinator.prepare(f.request));
  assert(f.events.includes('intent:prepare')); assert(!f.events.includes('provision')); assert.equal(f.held.size, 0);
});

test('every preparation interruption preserves the boundary and never attempts a startup or automatic replay', async () => {
  for (const boundary of ['coordinator', 'admission', 'offline', 'observe', 'issuer:capture', 'intent:prepare', 'issuer:live', 'provision', 'verify:offline', 'prepared']) {
    const f = fixture(boundary); await assert.rejects(f.coordinator.prepare(f.request));
    assert.equal(f.held.size, 0); assert(!f.events.includes('start')); assert(f.events.filter(name => name === 'provision').length <= 1);
  }
});

test('every handoff interruption stays incomplete, releases locks and never retries or manufactures authentication', async () => {
  for (const boundary of ['read:prepared', 'source', 'intent:handoff', 'issuer:live', 'offline', 'verify:offline', 'ticket', 'start', 'claim', 'authenticated', 'verify:running', 'complete']) {
    const f = fixture(), request = await f.handoff();
    const source = boundary.startsWith('intent') || ['read:prepared', 'ticket', 'claim', 'complete'].includes(boundary) ? f.ledger : f.platform;
    const mapping: Record<string, string> = { 'read:prepared': 'readPrepared', source: 'assertHandoffSource', 'intent:handoff': 'authorize',
      'issuer:live': 'assertIssuer', offline: 'acquireOfflineLocks', 'verify:offline': 'verifyPrepared', 'verify:running': 'verifyPrepared',
      ticket: 'ticket', start: 'startAndConfirm', claim: 'assertClaim', authenticated: 'assertAuthenticated', complete: 'complete' };
    const mutable = source as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, method = mapping[boundary];
    const original = mutable[method];
    mutable[method] = async (...args) => {
      if (boundary === 'verify:running' && args[2] !== 'running') return original.apply(source, args);
      f.events.push(boundary); throw new Error('Synthetic interruption');
    };
    await assert.rejects(f.coordinator.handoff(request)); assert.equal(f.held.size, 0);
    assert(f.events.filter(name => name === 'start').length <= 1);
    if (boundary !== 'complete') assert(!f.events.includes('complete'));
  }
});
