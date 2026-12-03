import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyRequestProposal, captureRequestEvidence, pendingRequestRecords, publicRequest, requestModelContext, stageRequestSourceResolution } from './VoiceRequestContext.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

const record = (id: string): VoiceDelegationRecord => ({
  id,
  taskId: `task:${id}`,
  taskRevision: 1,
  sessionId: 'session',
  epoch: 1,
  providerDelegationId: id,

  runId: `run:${id}`,
  runAdmitted: false,
  status: 'awaiting_context',
  offsetMs: 0,
  contextRevision: 1,
  resultDelivered: false
});

const evidence = (id: string, text: string) => ({
  id,
  messageId: `message:${id}`,
  text,
  contextRevision: 1,
  mediaIds: [] as string[]
});

describe('Durable Live request context', () => {
  it('reuses the identified clarification across paraphrases and attaches the actual Live question', () => {
    const first = { ...record('first') };
    applyRequestProposal(first, [], { action: 'clarify', clarification: 'Which state?', requestGoal: 'Weather for Monroe' }, evidence('first', 'Weather for Monroe'));
    const questionId = first.requestContext!.question!.id;
    const next = { ...record('next') };
    const result = applyRequestProposal(next, [first], {
      action: 'clarify',
      clarification: 'Which state is that in?',
      requestTarget: { requestId: first.id, expectedRevision: 1 },
      reuseQuestionId: questionId,
      questionMessageId: 'spoken-question'
    }, evidence('next', 'What was the question?'))!;

    assert.deepEqual(result.requestContext!.question, {
      id: questionId,
      text: 'Which state?',
      source: 'live',
      messageId: 'spoken-question'
    });
    assert.equal(result.requestContext!.originMessageId, 'message:first');
    assert.throws(() => applyRequestProposal(next, [first], {
      action: 'clarify',
      requestTarget: { requestId: first.id, expectedRevision: 1 },
      reuseQuestionId: 'another-question'
    }, evidence('next', 'What was the question?')));
  });

  it('stages source resolution without granting authority or mutating the retained request before commit', () => {
    const first = record('prefix');
    applyRequestProposal(first, [], { action: 'pending' }, { ...evidence('prefix', 'I'), mediaIds: ['accepted-image'] });
    const second = record('suffix');
    const before = structuredClone(first);
    stageRequestSourceResolution(second, [first], {
      action: 'correct',
      taskId: 'image-task',
      sourceRequestTarget: { requestId: first.id, expectedRevision: 1 },
      supportingEvidenceIds: ['prefix', 'suffix']
    },
      { ...evidence('suffix', ' approve'), contextRevision: 2 });

    assert.deepEqual(first, before);
    assert.equal(second.status, 'awaiting_context');
    assert.equal(second.approvalDecision, undefined);
    assert.equal(second.requestSourceResolution?.earliestContextRevision, 1);
    assert.deepEqual(second.requestSourceResolution?.mediaIds, ['accepted-image']);

    second.requestAnswerTarget = { requestId: first.id, expectedRevision: 1, questionId: 'question' };

    assert.throws(() => stageRequestSourceResolution(second, [first], {
      action: 'approve',
      taskId: 'calculator',
      sourceRequestTarget: { requestId: first.id, expectedRevision: 1 },
      supportingEvidenceIds: ['prefix', 'suffix']
    }, evidence('suffix', ' approve')));
  });

  for (const boundary of [4, 13, 22, 28, 34])
    it(`preserves meaning across caption boundary ${boundary}`, () => {
      const instruction = 'Get current weather for Monroe, Michigan.';
      const first = record('first');
      applyRequestProposal(first, [], { action: 'pending' }, evidence(first.id, instruction.slice(0, boundary)));
      const second = record('second');
      const complete = applyRequestProposal(second, [first], {
        action: 'new',
        requestTarget: { requestId: first.id, expectedRevision: 1 },
        resolvedInstruction: instruction,
        supportingEvidenceIds: ['first', 'second']
      }, evidence(second.id, instruction.slice(boundary)))!;

      assert.equal(complete.id, first.id);
      assert.equal(complete.runId, first.runId);
      assert.equal(complete.acceptedInput, instruction);
      assert.equal(second.requestId, first.id);
      assert.equal(complete.requestContext!.evidence.map(item => item.text).join(''), instruction);
      assert.equal(publicRequest(complete).runId, undefined, 'A reserved identity is not an admitted Run');
    });

  it('keeps an unanswered question while unrelated conversation and independent work proceed', () => {
    const first = record('first');
    applyRequestProposal(first, [], { action: 'clarify', clarification: 'Which state?' }, evidence('first', 'Weather for Monroe'));
    const captured = structuredClone(first);

    assert.equal(
      applyRequestProposal(record('story'), [first], { action: 'none' }, evidence('story', 'There was a dog')),
      undefined
    );

    const second = record('second');
    applyRequestProposal(second, [first], { action: 'new', resolvedInstruction: 'Read my image' }, evidence('second', 'Describe this image'));

    assert.deepEqual(first, captured);
    assert.equal(second.status, 'claimed');
    assert.equal(pendingRequestRecords([first, second]).length, 1);
  });

  it('resolves a completed ordinary conversation fragment without dispatch, cancellation or a dangling question', () => {
    const first = record('first');
    applyRequestProposal(first, [], { action: 'pending' }, evidence('first', 'The robot has green books. Please tell me'));
    const answer = record('answer');
    const resolved = applyRequestProposal(answer, [first], { action: 'none', requestTarget: { requestId: 'first', expectedRevision: 1 } },
      evidence('answer', ' what color its books are.'))!;

    assert.equal(resolved.requestContext!.state, 'resolved');
    assert.equal(resolved.status, 'completed');
    assert.equal(resolved.requestContext!.evidence.length, 2);
    assert.equal(resolved.requestContext!.question, undefined);
    assert.equal(pendingRequestRecords([resolved]).length, 0);
    assert.equal(publicRequest(resolved).runId, undefined);
  });

  it('preserves original evidence beyond the recent transcript window and marks replacements explicitly', () => {
    const first = record('first');
    const entry: VoiceTranscriptEntry = {
      id: 'caption',
      messageId: 'message',
      sessionId: 'session',
      epoch: 1,
      speaker: 'user',
      index: 1,
      revision: 1,
      partial: true,
      startMs: 0,
      endMs: 100,
      text: 'Get weather for Monroe'
    };
    first.inputSpan = {
      entryId: entry.id,
      messageId: entry.messageId,
      start: 0,
      text: entry.text,
      prefixHash: createHash('sha256').update('').digest('hex'),
      endMs: 100
    };
    applyRequestProposal(first, [], { action: 'clarify', clarification: 'Which state?' }, captureRequestEvidence(first,
      {
        id: entry.messageId,
        conversationId: 'conversation',
        role: 'user',
        content: [{ type: 'text', text: entry.text }]
      }, entry.text, entry.text.length, 1));
    const tail = Array.from({ length: 20 }, (_, i) => ({
      ...entry,
      id: `story${i}`,
      text: 'Unrelated story',
      index: i + 2
    }));

    assert.equal(requestModelContext([first], [entry, ...tail])[0].evidence[0].text, entry.text);

    entry.text = 'Get weather for Toledo';

    assert.equal(requestModelContext([first], [entry, ...tail])[0].evidence[0].replaced, true);
    assert.equal(first.requestContext!.evidence[0].text, 'Get weather for Monroe');
  });

  it('retains original media identities when a later answer resolves the request', () => {
    const first = record('first');
    const original = { ...evidence('first', 'Compare this'), mediaIds: ['image-one'] };
    applyRequestProposal(first, [], { action: 'clarify', clarification: 'Compare it with what?' }, original);
    const next = record('next');
    const result = applyRequestProposal(next, [first], {
      action: 'new',
      requestTarget: { requestId: first.id, expectedRevision: 1 },
      resolvedInstruction: 'Compare the two supplied images',
      supportingEvidenceIds: ['first', 'next']
    },
      { ...evidence('next', 'With this image'), mediaIds: ['image-two'] })!;

    assert.deepEqual(result.requestContext!.mediaIds, ['image-one', 'image-two']);
    assert.equal(result.triggerMessageId, original.messageId);
  });

  it('cannot use a stale proposal or turn an addressed clarification into approval', () => {
    const first = record('first');
    applyRequestProposal(first, [], { action: 'clarify', clarification: 'Which state?' }, evidence('first', 'Weather for Monroe'));

    assert.throws(() => applyRequestProposal(record('next'), [first], {
      action: 'new',
      requestTarget: { requestId: 'first', expectedRevision: 9 },
      resolvedInstruction: 'Weather for Monroe Michigan'
    }, evidence('next', 'Michigan')));
    assert.throws(() => applyRequestProposal(record('next'), [first], { action: 'approve', requestTarget: { requestId: 'first', expectedRevision: 1 } }, evidence('next', 'Yes')));
  });
});
