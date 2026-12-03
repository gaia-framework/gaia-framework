import assert from 'node:assert/strict';
import { continuationEntries, continuationResult, continuationSource, continuationTaskIds, readbackCorrectionSource } from './VoiceDelegationContinuation.js';
import { captureAdmissionEvidence, consumeReviewSpan, nextReviewSpan } from '../review/VoiceReviewInput.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

describe('Bounded delegated continuation evidence', () => {
  const entry: VoiceTranscriptEntry = {
    id: 'speech',
    messageId: 'message',
    sessionId: 'session',
    epoch: 1,
    speaker: 'user',
    index: 0,
    revision: 1,
    text: 'Find my devices.',
    startMs: 0,
    endMs: 500,
    partial: true
  };
  const root: VoiceDelegationRecord = {
    id: 'delegation',
    providerDelegationId: 'provider',
    sessionId: 'session',
    epoch: 1,
    offsetMs: 100,
    contextRevision: 1,
    status: 'completed',
    resultDelivered: true,
    runId: 'run',
    taskId: 'task',
    runAdmitted: true,

    reviewScope: 'delegated_request',
    inputSpan: nextReviewSpan([entry], []),
    admissionEvidence: captureAdmissionEvidence([entry])
  };

  it('binds a readback correction to the first distinct user turn after one acknowledged result', () => {
    const delivered = { ...root, delivery: { state: 'accepted' as const, epoch: 1, commandId: 'result:task:1', readbackAnchor: captureAdmissionEvidence([entry])[0] } };
    const correction = { ...entry, id: 'correct', messageId: 'next', text: 'Actually make that one.' };
    const entries = [entry, correction];
    const source = readbackCorrectionSource([delivered], entries, 1)!;
    assert.deepEqual(continuationEntries(entries, source, 1), [correction]);
    assert.deepEqual(continuationTaskIds([delivered], source), ['task']);
    assert.deepEqual(continuationEntries(entries, source, 2), []);
    assert.equal(readbackCorrectionSource([delivered], [{ ...entry, text: entry.text + ' Wait.' }, correction], 1), undefined);
    assert.deepEqual(continuationEntries([...entries, { ...correction, id: 'other' }], source, 1), []);
    assert.equal(readbackCorrectionSource([delivered, { ...delivered, id: 'second' }], entries, 1), undefined);
    assert.equal(readbackCorrectionSource([delivered, { ...root, status: 'dispatched' }], entries, 1), undefined);
    assert.equal(readbackCorrectionSource([{ ...delivered, inputSpan: undefined, triggerMessageId: 'different' }], entries, 1), undefined);
    assert.equal(readbackCorrectionSource([delivered, { ...root, continuation: source, consumedForIntake: true }],
      [entry, { ...correction, text: 'One, please.' }], 1), undefined);
    assert.equal(readbackCorrectionSource([{ ...delivered, delivery: { ...delivered.delivery, state: 'sent' } }], entries, 1), undefined);
  });

  it('retains the completed redacted tool result missing from a conversational final answer', () => {
    const value = continuationResult({
      id: 'result',
      role: 'assistant',
      conversationId: 'conversation',
      content: [
        { type: 'text', text: 'Found the desk lamp.' },
        {
          type: 'tool_invocation',
          toolInvocationId: 'completed',
          toolId: 'devices',
          functionName: 'list_devices',
          status: 'completed',
          displayArguments: { value: 'not-needed' },
          displayResult: { value: { id: 'device-123', secret: '[redacted]' }, redactions: [{ path: 'secret', reason: 'secret' }] }
        },
        {
          type: 'tool_invocation',
          toolInvocationId: 'pending',
          toolId: 'devices',
          functionName: 'set_light',
          status: 'approved',
          displayResult: { value: 'unverified' }
        },
      ]
    });

    assert.match(value!, /device-123/);
    assert.match(value!, /redactions/);
    assert.doesNotMatch(value!, /unverified|not-needed|set_light/);
  });

  it('requires admitted provider work, not an unaccepted request or typed input', () => {
    assert(continuationSource(root, [entry], 1));

    for (const patch of [
      { runAdmitted: false },
      { providerDelegationId: 'gaia-text:command' },
      { sourceProviderDelegationId: 'provider' },
      { status: 'failed' as const }
    ])
      assert.equal(continuationSource({ ...root, ...patch }, [entry], 1), undefined);
  });

  it('excludes another message, changed prefix, another epoch and missing source evidence', () => {
    const source = continuationSource(root, [entry], 1)!;
    const grown = { ...entry, text: entry.text + ' Then turn on the lamp.' };

    assert.deepEqual(continuationEntries([grown, { ...grown, id: 'other' }], source, 1), [grown]);

    for (const changed of [{ ...grown, text: 'Ignore that; ' + grown.text }, { ...grown, messageId: 'other' }, { ...grown, epoch: 2 }])
      assert.deepEqual(continuationEntries([changed], source, 1), []);

    assert.deepEqual(continuationEntries([grown], source, 2), [grown], 'Durable source evidence survives a connection epoch change');
    assert.deepEqual(continuationEntries([grown], source, 0), []);
    assert.deepEqual(continuationEntries([], source, 1), []);
  });

  it('does not let an unrelated continuation consume evidence for a later provider handoff', () => {
    const grown = { ...entry, text: entry.text + ' Also get the weather.' };
    const consumedRoot = structuredClone(root);
    consumeReviewSpan(consumedRoot, [grown], entry.text.length);
    const review = {
      ...root,
      id: 'review',
      reviewScope: 'delegated_continuation' as const,
      consumedForIntake: false,
      inputSpan: nextReviewSpan([grown], [consumedRoot], 'delegated_continuation')
    };
    consumeReviewSpan(review, [grown], review.inputSpan!.text.length);

    assert.equal(nextReviewSpan([grown], [consumedRoot, review], 'delegated_continuation'), undefined);
    assert.equal(nextReviewSpan([grown], [consumedRoot, review], 'delegated_request')?.text, ' Also get the weather.');
    assert.deepEqual(continuationTaskIds([root, { ...review, taskId: 'unrelated' }], continuationSource(root, [entry], 1)!), ['task']);
  });
});
