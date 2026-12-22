import assert from 'node:assert/strict';
import { applyVoiceRunScope } from './VoiceRunInstructionPolicy.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';

describe('Voice Run approval proposals', () => {
  const voice: CreateVoiceRunRequest = {
    runId: 'run',
    sessionId: 'session',
    userId: 'owner',
    conversationId: 'conversation',
    taskId: 'task',
    contextRevision: 1,
    triggerMessageId: 'request'
  };

  it('explains proposal versus execution without changing ordinary chat instructions', () => {
    const original = 'Respect the requested operation and the user’s restrictions.';

    assert.equal(applyVoiceRunScope(original), original);

    const scoped = applyVoiceRunScope(original, voice);

    assert(scoped.startsWith(original));

    assert.match(scoped, /normal function-call interface/);
    assert.match(scoped, /blocks execution until exact consent is recorded/);
    assert.match(scoped, /Respect explicit instructions not to propose an operation/);
    assert.match(scoped, /Never infer consent from earlier conversation or changed arguments/);
    assert.match(scoped, /If approval is rejected, say the declined operation did not run/);
    assert.match(scoped, /Do not retry it, use another route, or supply a substitute answer/);
    assert.match(scoped, /Preserve verified results of separate completed operations/);
  });

  it('uses the Desk name and distinguishes a pending review from a completed action', () => {
    const scoped = applyVoiceRunScope('', voice);

    assert.match(scoped, /For a Desk request, wait for complete content/);
    assert.match(scoped, /A pending review never means sent or scheduled/);
  });

  it('keeps correction reconciliation and independent task ownership alongside approval proposals', () => {
    const facts = JSON.stringify({
      priorRuns: [{
        id: 'old',
        operations: [],
        newOperationsBlocked: true
      }]
    });
    const scoped = applyVoiceRunScope('Original instructions', {
      ...voice,
      reconcilesRunIds: ['old']
    }, facts);

    assert.match(scoped, /Do not call their tools, recreate their approvals/);
    assert.match(scoped, /Earlier approvals do not authorize changed arguments/);
    assert.match(scoped, /prepared tool invocation in history is not proof of execution/);

    assert(scoped.endsWith(facts));
  });
});
