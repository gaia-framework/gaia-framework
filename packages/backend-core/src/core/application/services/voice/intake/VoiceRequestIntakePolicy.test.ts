import assert from 'node:assert/strict';
import { validateIntakeProposal } from './VoiceRequestIntakePolicy.js';
import type { VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';

describe('Delegation-led request authority', () => {
  const request: VoiceTaskIntent = {
    action: 'new',
    interpretation: 'identified_request',
    requestGoal: 'Weather in Monroe',
    resolvedInstruction: 'Get weather in Monroe, Michigan.'
  };

  it('does not let a control review create a new unrelated request', () => {
    assert.throws(() => validateIntakeProposal(request, 'existing_work', []), /cannot start new work/);
    assert.doesNotThrow(() => validateIntakeProposal(request, 'delegated_request', []));
  });

  it('requires an identified goal rather than promoting uncertainty to a request', () => {
    for (const interpretation of ['conversation', 'insufficient_evidence'] as const)
      assert.throws(() => validateIntakeProposal({ ...request, interpretation }, 'delegated_request', []), /identified request/);

    assert.throws(() => validateIntakeProposal({ ...request, requestGoal: undefined }, 'delegated_request', []), /identified request/);
  });

  it('allows addressed clarification but forbids control-review admission', () => {
    assert.doesNotThrow(() => validateIntakeProposal({ ...request, requestTarget: { requestId: 'weather', expectedRevision: 2 } }, 'addressed_answer', []));
    assert.throws(() => validateIntakeProposal({ ...request, followUpTaskId: 'weather' }, 'existing_work', []), /cannot start new work/);
  });

  it('does not associate a fabricated assistant question', () => {
    assert.throws(() => validateIntakeProposal({ ...request, action: 'clarify', questionMessageId: 'invented' }, 'delegated_request', []), /question source/);
  });

  it('requires a fresh handoff for a completed-task follow-up under conversational intake', () => {
    assert.throws(() => validateIntakeProposal({ ...request, followUpTaskId: 'weather' }, 'existing_work', []), /completed task follow-up/);
    assert.doesNotThrow(() => validateIntakeProposal({ ...request, followUpTaskId: 'weather' }, 'delegated_request', []));
  });
});
