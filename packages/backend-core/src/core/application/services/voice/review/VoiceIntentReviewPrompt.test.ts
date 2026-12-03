import assert from 'node:assert/strict';
import { scopedVoiceIntentPrompt } from './VoiceIntentReviewPrompt.js';

describe('Scoped voice intent prompt', () => {
  const schema = { type: 'object', required: ['action', 'evidenceId', 'consumedText'] };
  const payload = {
    reviewScope: 'existing_work',
    currentInput: ' approve',
    inputMode: 'spoken',
    transcript: [{ role: 'assistant', messageId: 'question', text: 'Approve multiplying 37 by 14?' }],
    coordination: {
      evidenceId: 'fresh',
      currentMessageId: 'canonical',
      currentDecisionInput: 'No, do not approve',
      pendingRequests: [],
      rules: 'Preserve ordered consumption',
      currentDecisionRule: 'Whole canonical utterance is required',
      outputFields: ['action'],
      supportingEvidenceRule: 'Exact current evidence'
    },
    tasks: [
      {
        taskId: 't',
        taskRevision: 7,
        holds: [{ id: 'hold' }],
        pendingApproval: { approvalRequestId: 'a', arguments: { left: 37, right: 14 } }
      }
    ]
  };

  it('retains exact decision, source, task revisions, holds, arguments and assistant questions', () => {
    const input = structuredClone(payload);
    const result = scopedVoiceIntentPrompt(input, schema);

    assert.match(result.input.output, /json/i, 'Provider JSON mode requires a JSON instruction in the input message');
    assert.deepEqual(result.input.tasks, payload.tasks);
    assert.deepEqual(result.input.transcript, payload.transcript);
    assert.equal(result.input.coordination.currentDecisionInput, 'No, do not approve');
    assert.equal(result.input.currentInput, ' approve');
    assert.deepEqual(input, payload, 'Captured input is immutable');
    assert.match(result.instructions, /cannot create new work/);
    assert.match(result.instructions, /Whole canonical utterance is required/);
    assert.equal('outputFields' in result.input.coordination, false);
    assert.equal('rules' in result.input.coordination, false);
    assert.equal(result.instructions.split(JSON.stringify(schema)).length, 2);
  });

  it('adds intake instructions only for delegated request scope', () => {
    const result = scopedVoiceIntentPrompt({ ...payload, reviewScope: 'delegated_request', tasks: [] }, schema);

    assert.match(result.instructions, /Conversational delegation intake/);
    assert.doesNotMatch(result.instructions, /Choose approve or reject only/);
    assert.doesNotMatch(scopedVoiceIntentPrompt(payload, schema).instructions, /Conversational delegation intake/);
  });

  it('retains historical addressed evidence and its exact question restriction', () => {
    const targeted = {
      ...payload,
      reviewScope: 'addressed_answer',
      coordination: {
        ...payload.coordination,
        requestAnswerTarget: { requestId: 'r', questionId: 'q', expectedRevision: 3 },
        pendingRequests: [{ id: 'r', evidence: [{ id: 'old', replaced: true, text: 'historical source' }] }]
      }
    };
    const result = scopedVoiceIntentPrompt(targeted, schema);

    assert.deepEqual(result.input.coordination.requestAnswerTarget, targeted.coordination.requestAnswerTarget);
    assert.deepEqual(result.input.coordination.pendingRequests, targeted.coordination.pendingRequests);
    assert.match(result.instructions, /cannot approve/);
  });

  it('separates approval selection uncertainty from exact request readback and consent', () => {
    const result = scopedVoiceIntentPrompt({
      ...payload,
      tasks: [{
        childPendingApprovals: [
          { approval: { approvalRequestId: 'alpha' } }, { approval: { approvalRequestId: 'beta' } }
        ]
      }]
    }, schema);

    assert.match(result.instructions, /clarificationKind approval_selection/);
    assert.match(result.instructions, /approval_readback and the exact current approvalRequestId/);
    assert.match(result.instructions, /Omit approvalRequestId, confirmation, candidateTaskIds, resolvesHoldId/);
    assert.match(result.instructions, /creates or releases no hold and submits no decision/);
    assert.equal(result.input.tasks[0].childPendingApprovals.length, 2);
  });
});
