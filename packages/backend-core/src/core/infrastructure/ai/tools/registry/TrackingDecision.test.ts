import assert from 'node:assert/strict';
import { createNativePendingApproval } from '../../llm/base/realtime/NativeRealtimeApprovalStore.js';
import { approvedTrackingContext, takeTrackingApproval, trackingControl } from './TrackingDecision.js';

describe('Native read-only tracking decisions', () => {
  const context = { userId: 'person', conversation: { id: 'chat' } };
  const value = { id: 'assignment', revision: 5, command: 'pause' };
  const input = { source: 'ui', decision: 'approve', conversationId: 'chat', userId: 'person' };
  const pending = (name = trackingControl) =>
    createNativePendingApproval('call', name, value, 'Review tracking', 'automation', {
      value,
      collapsed: [],
      redactions: [],
    });
  const params = () => ({
    context: approvedTrackingContext(context, pending(), input),
    providerToolCallId: 'call',
    toolName: trackingControl,
    toolArguments: { ...value },
  });

  it('binds a single in-app decision to the owner, conversation, displayed payload and invocation', () => {
    const request = params();
    assert.equal(takeTrackingApproval({ ...request, context: { ...request.context } }), undefined);
    const check = takeTrackingApproval(request);
    assert(check);
    check();
    assert.equal(takeTrackingApproval(request), undefined);
    request.toolArguments.revision++;
    assert.throws(check);
    for (const change of [
      { providerToolCallId: 'other' },
      { toolName: 'request_delegation' },
      { toolArguments: { ...value, command: 'authorize' } },
    ])
      assert.throws(() => takeTrackingApproval({ ...params(), ...change }));
  });

  it('refuses model decisions, denials, other scopes and any other mandatory function', () => {
    for (const change of [
      { source: 'model' },
      { source: undefined },
      { decision: 'reject' },
      { userId: 'other' },
      { conversationId: 'other' },
    ])
      assert.throws(() => approvedTrackingContext(context, pending(), { ...input, ...change }));
    assert.throws(() => approvedTrackingContext(context, pending('request_delegation'), input));
    assert.throws(() => approvedTrackingContext({ ...context, runId: 'run' }, pending(), input));
    const hidden = pending();
    delete hidden.gatedToolCalls[0].displayArguments;
    assert.throws(() => approvedTrackingContext(context, hidden, input));
  });
});
