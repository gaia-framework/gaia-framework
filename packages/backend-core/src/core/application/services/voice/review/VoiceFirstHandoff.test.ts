import assert from 'node:assert/strict';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { firstVoiceHandoff } from './VoiceFirstHandoff.js';
import type { VoicePreparedReview } from './VoiceReviewContract.js';

function firstReview(): VoicePreparedReview {
  const text = 'Look up Detroit.';
  const identity = { sessionId: 'session', userId: 'user', conversationId: 'conversation', epoch: 1, generation: 1 };
  const entry = { sessionId: 'session', id: 'entry', messageId: 'message', epoch: 1, speaker: 'user' as const,
    index: 0, revision: 1, text, startMs: 0, endMs: 400, partial: true };
  const session = { identity, contextRevision: 1, entries: () => [entry], context() { }, emit() { } };
  const record: VoicePreparedReview['record'] = { id: 'review', sessionId: 'session', epoch: 1,
    providerDelegationId: 'provider-id', reviewScope: 'delegated_request', status: 'awaiting_context',
    offsetMs: 400, contextRevision: 1, runId: 'run', resultDelivered: false,
    inputSpan: { entryId: 'entry', messageId: 'message', start: 0, text, prefixHash: '', endMs: 400 } };

  return { session, liveSession: session, revision: 1, capturedEntries: [entry], record, records: [record],
    taskRecords: [], tasks: [], input: text,
    trigger: { id: 'message', role: 'user', conversationId: 'conversation', content: [{ type: 'text', text }] } };
}

describe('Joint voice decision eligibility', () => {
  it('recognizes the complete captured text of the first delegation without assuming speech is finished', () => {
    assert(firstVoiceHandoff(firstReview()));
  });

  it('allows a first live utterance after an empty connection, never a replay or earlier work', () => {
    const review = firstReview();
    review.session.identity.epoch = 2;
    review.record.epoch = 2;
    const current = review.capturedEntries[0];
    current.epoch = 2;
    assert.equal(firstVoiceHandoff(review)?.triggerMessageId, current.messageId);

    const earlier = { ...current, id: 'prior', epoch: 1 };
    review.liveSession.entries = () => [earlier, current];
    assert.equal(firstVoiceHandoff(review), undefined);
    review.liveSession.entries = () => [current];
    review.records.push({ ...review.record, id: 'prior', status: 'completed', epoch: 1 });
    assert.equal(firstVoiceHandoff(review), undefined);
    review.records.pop();
    review.record.runAdmitted = true;
    assert.equal(firstVoiceHandoff(review), undefined);
  });

  it('keeps one full-caption decision when a fresh Client handoff points inside the same utterance', () => {
    const review = firstReview();
    review.record.offsetMs = 150;
    const other = { ...review.record, id: 'second', runId: 'other-run', providerDelegationId: 'second-provider-id',
      revision: 0, runAdmitted: false, inputSpan: undefined, offsetMs: 400 };
    review.records.push(other);
    assert.equal(firstVoiceHandoff(review)?.runId, review.record.runId);

    for (const change of [{ offsetMs: 401 }, { revision: 1 }, { runAdmitted: true },
      { epoch: 2 }, { sessionId: 'another-session' }, { providerDelegationId: 'gaia-context:2' }, { providerDelegationId: 'responses:2' },
      { triggerMessageId: 'another' }, { requestReviewPending: true }, { inputSpan: review.record.inputSpan }]) {
      review.records[1] = { ...other, ...change };
      assert.equal(firstVoiceHandoff(review), undefined);
    }
    review.records[1] = other;
    review.record.offsetMs = 401;
    assert.equal(firstVoiceHandoff(review), undefined);
  });

  it('gives an actual handoff priority over an unclaimed readback review for the same caption', () => {
    const review = firstReview();
    const entry = review.capturedEntries[0];
    const shadow = { ...review.record, id: 'shadow', reviewScope: 'delegated_continuation' as const,
      continuation: { delegationId: 'previous', entryId: 'before', readbackEntryId: entry.id,
        characters: 1, prefixHash: 'anchor', messageId: 'prior', epoch: 1 } };
    review.records.push(shadow);
    assert(firstVoiceHandoff(review));
    shadow.continuation.readbackEntryId = 'different';
    assert.equal(firstVoiceHandoff(review), undefined);
  });

  it('binds a paused order to each complete user caption in speech order', () => {
    const review = firstReview();
    const first = review.capturedEntries[0];
    first.text = 'Two tacos';
    const modifier = { ...first, index: 1, id: 'modifier', messageId: 'second', revision: 3, text: 'one without cheese' };
    review.capturedEntries.push(modifier);
    review.trigger.content = [{ type: 'text', text: first.text }];
    const span = review.record.inputSpan!;
    const parts = [first, modifier].map(entry => ({ ...span, entryId: entry.id, messageId: entry.messageId, text: entry.text }));
    span.parts = parts;
    span.text = review.input = parts.map(part => part.text).join('\n');

    assert.deepEqual(firstVoiceHandoff(review)?.caption, { entryId: first.id, revision: 1,
      following: [{ entryId: modifier.id, messageId: modifier.messageId, revision: 3 }] });
    modifier.text += ', actually both';
    assert.equal(firstVoiceHandoff(review), undefined);
    modifier.text = parts[1].text;
    parts[1].start = 1;
    assert.equal(firstVoiceHandoff(review), undefined);
    parts[1].start = 0;
    modifier.startMs = 1000;
    modifier.endMs = 1800;
    const acknowledgment = { ...first, id: 'reply', messageId: 'reply-message', speaker: 'assistant' as const,
      text: 'Mm-hmm.', startMs: 700, endMs: 1200 };
    review.capturedEntries.splice(1, 0, acknowledgment);
    assert.deepEqual(firstVoiceHandoff(review)?.caption?.following, [
      { entryId: acknowledgment.id, messageId: acknowledgment.messageId, revision: 1, assistantTextHash: voiceProposalHash(acknowledgment.text) },
      { entryId: modifier.id, messageId: modifier.messageId, revision: 3 }
    ]);
    const overlapping = firstVoiceHandoff(review)?.caption;
    acknowledgment.endMs = 999;
    assert.deepEqual(firstVoiceHandoff(review)?.caption, overlapping);

    acknowledgment.text = 'Which quantity?';
    assert.equal(firstVoiceHandoff(review)?.caption?.following?.[0].assistantTextHash, voiceProposalHash('Which quantity?'));
    const fragment = { ...acknowledgment, id: 'part-two', messageId: 'part-two-message', text: 'Or tomorrow?' };
    review.capturedEntries.splice(2, 0, fragment);
    assert.deepEqual(firstVoiceHandoff(review)?.caption?.following?.map(part => part.entryId), ['reply', 'part-two', 'modifier']);

    fragment.startMs = modifier.endMs;
    assert.equal(firstVoiceHandoff(review), undefined);
    fragment.startMs = acknowledgment.startMs;
    acknowledgment.text = '';
    assert.equal(firstVoiceHandoff(review), undefined);
  });

  const ordinaryReviews: Record<string, (review: VoicePreparedReview) => void> = {
    control: r => { r.record.reviewScope = 'existing_work'; },
    continuation: r => { r.record.reviewScope = 'delegated_continuation'; },
    answer: r => { r.record.clarificationTarget = { taskId: 'task', holdId: 'hold' }; },
    tentative: r => { r.record.tentative = true; },
    recovery: r => { r.session.identity.epoch++; },
    typed: r => { r.record.providerDelegationId = 'gaia-text:1'; },
    priorReview: r => { r.records.push({ ...r.record, id: 'other' }); },
    staleEpoch: r => { r.record.epoch++; },
    otherSpan: r => { r.record.inputSpan!.messageId = 'older'; },
    changedSpan: r => { r.record.inputSpan!.text = 'older'; },
    activeTask: r => { r.tasks.push({ taskId: 'other', taskRevision: 1, run: null, input: 'prior request' }); },
    omittedChildApprovals: r => { r.tasks.push({
      taskId: 'parent', taskRevision: 1, input: 'earlier', childApprovalsOmitted: true,
      run: { id: 'run', userId: 'user', conversationId: 'conversation', triggerMessageId: 'prior',
        status: 'completed', engineType: 'native', createdAt: new Date(0), updatedAt: new Date(0) }
    }); },
    split: r => { r.record.inputSpan!.start++; },
    appendedText: r => { r.capturedEntries[0].text += ' or Boston'; },
    canonicalMismatch: r => { r.trigger.content = [{ type: 'text', text: 'different' }]; },
    multipleMessages: r => { r.capturedEntries.push({ ...r.capturedEntries[0], id: 'second' }); }
  };
  for (const [name, change] of Object.entries(ordinaryReviews)) {
    it('uses ordinary reasoning for ' + name, () => {
      const review = firstReview();
      change(review);
      assert.equal(firstVoiceHandoff(review), undefined);
    });
  }
});
