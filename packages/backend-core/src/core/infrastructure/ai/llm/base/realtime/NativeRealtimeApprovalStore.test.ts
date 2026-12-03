import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'mocha';
import { createNativePendingApproval, NativeRealtimeApprovalStore, type NativeApprovalResolution } from './NativeRealtimeApprovalStore.js';

function pendingExecution() {
  let resolve!: (result: NativeApprovalResolution) => void;
  const promise = new Promise<NativeApprovalResolution>(done => { resolve = done; });

  return { promise, resolve };
}

describe('NativeRealtimeApprovalStore', () => {
  const offer = { approvalRequestId: 'offer', connectionId: 'call', userId: 'owner' };
  const decision = { approvalRequestId: offer.approvalRequestId, userId: offer.userId, decision: 'approve' as const };
  const result: NativeApprovalResolution = { functionName: 'calculator', status: 'completed', output: { result: 391 } };

  it('keeps the original ordinal approval fingerprint across nested key orderings', () => {
    const upper = { '\u00e9': 2, 'e\u0301': 1 };
    const reorderedUpper = { 'e\u0301': 1, '\u00e9': 2 };
    const first = { a: [2, 1], A: upper };
    const reordered = { A: reorderedUpper, a: [2, 1] };
    const expected = createHash('sha256').update('{"A":{"e\u0301":1,"\u00e9":2},"a":[2,1]}').digest('hex');
    const fingerprint = (args: typeof first) => createNativePendingApproval('call', 'tool', args, 'Review').gatedToolCalls[0].toolArgumentsHash;

    assert.equal(fingerprint(first), expected);
    assert.equal(fingerprint(reordered), expected);
    assert.notEqual(fingerprint({ ...first, a: [1, 2] }), expected);
  });

  it('accepts a decision only from the owner of the same call, including after it finishes', async () => {
    const store = new NativeRealtimeApprovalStore<typeof offer>();
    store.add(offer);
    let executions = 0;
    const execute = async () => { executions++; return result; };

    for (const finished of [false, true]) {
      if (finished) await store.resolve(offer.connectionId, decision, execute);
      await assert.rejects(store.resolve('another-call', decision, execute), /not found/);
      await assert.rejects(store.resolve(offer.connectionId, { ...decision, userId: 'another-user' }, execute), /not found/);
    }

    assert.equal(executions, 1);
  });

  it('shares an in-flight decision and continues the provider exactly once', async () => {
    const store = new NativeRealtimeApprovalStore<typeof offer>();
    store.add(offer);
    const work = pendingExecution();
    let executions = 0;
    const execute = () => { executions++; return work.promise; };

    const first = store.resolve(offer.connectionId, decision, execute);
    const duplicate = store.resolve(offer.connectionId, decision, execute);
    work.resolve(result);

    assert.equal((await first).shouldContinueProvider, true);
    assert.equal((await duplicate).shouldContinueProvider, false);
    assert.equal((await store.resolve(offer.connectionId, decision, execute)).alreadyResolved, true);
    assert.equal(executions, 1);
  });

  it('discards the continuation if the call ends before an approved invocation settles', async () => {
    const store = new NativeRealtimeApprovalStore<typeof offer>();
    store.add(offer);
    const work = pendingExecution();

    const pending = store.resolve(offer.connectionId, decision, () => work.promise);
    store.clearConnection(offer.connectionId);
    work.resolve(result);

    assert.equal((await pending).shouldContinueProvider, false);
    assert.equal(store.resolved(offer.connectionId, decision), undefined);
    await assert.rejects(store.resolve(offer.connectionId, decision, () => Promise.resolve(result)), /not found/);
  });
});
