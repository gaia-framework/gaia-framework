import assert from 'node:assert/strict';
import { failedClarificationAnswer } from './VoiceClarificationAnswer.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';

describe('Clarification answer failure receipts', () => {
  const answer: VoiceDelegationRecord = {
    id: 'answer',
    sessionId: 'session',
    epoch: 1,
    providerDelegationId: 'gaia-text:command',
    createdAt: 100,
    offsetMs: 0,
    contextRevision: 2,
    status: 'superseded',
    runId: 'reserved',
    resultDelivered: true,
    clarificationTarget: { taskId: 'task', holdId: 'hold' },
    requestReviewPending: false,
    intakeReview: {
      at: 120,
      messageId: 'input',
      contextRevision: 2,
      action: 'needs_attention',
      classifiedAction: 'unresolved',
      reason: 'review_failed',
      preparationMs: 1,
      modelMs: 20000,
      elapsedMs: 20001
    }
  };

  it('projects the settled command without exposing review internals or changing its hold', () => {
    assert.deepEqual(failedClarificationAnswer([answer], 'task', 'hold'), { commandId: 'command' });
    assert.equal(answer.clarificationTarget?.holdId, 'hold');
  });

  it('does not project another task or an obsolete hold', () => {
    assert.equal(failedClarificationAnswer([answer], 'other', 'hold'), undefined);
    assert.equal(failedClarificationAnswer([answer], 'task', 'new-hold'), undefined);
  });

  it('does not clear a newer pending, completed or uncertain answer using an earlier failure', () => {
    for (const status of ['claimed', 'completed', 'superseded'] as const) {
      const newer = {
        ...answer,
        id: 'new',
        providerDelegationId: 'gaia-text:new-command',
        createdAt: 101,
        status,
        requestReviewPending: true
      };

      assert.equal(failedClarificationAnswer([answer, newer], 'task', 'hold'), undefined);
    }
  });

  it('declines ambiguous ordering, unavailable timestamps and non-typed reviews', () => {
    assert.equal(failedClarificationAnswer([answer, {
      ...answer,
      id: 'duplicate'
    }], 'task', 'hold'), undefined);
    assert.equal(failedClarificationAnswer([{
      ...answer,
      createdAt: undefined
    }], 'task', 'hold'), undefined);
    assert.equal(failedClarificationAnswer([{
      ...answer,
      providerDelegationId: 'provider-call'
    }], 'task', 'hold'), undefined);
  });
});
