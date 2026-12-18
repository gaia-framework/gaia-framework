import assert from 'node:assert/strict';
import sinon from 'sinon';
import { consumeReviewSpan, nextReviewSpan } from './VoiceReviewInput.js';
import { VoiceReviewPreparation } from './VoiceReviewPreparation.js';
import type { VoiceReviewPreparationActions } from './VoiceReviewContract.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MessageRepositoryImpl } from '../../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';

describe('Voice review preparation', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const entries: VoiceTranscriptEntry[] = [];
    const session = {
      identity: {
        sessionId: 'session', conversationId: 'conversation', userId: 'owner',
        epoch: 1, generation: 1,
      },
      contextRevision: 3,
      entries: () => entries,
      context: sandbox.stub(),
      emit: sandbox.stub()
    } satisfies VoiceDelegationSession;
    const record: VoiceDelegationRecord = {
      id: 'review', sessionId: 'session', epoch: 1,
      providerDelegationId: 'gaia-text:input', offsetMs: 0,
      contextRevision: 3, triggerMessageId: 'input', runId: 'reserved',
      status: 'awaiting_context', resultDelivered: false
    };
    const actions = {
      releaseReviewHolds: sandbox.stub().resolves(),
      associateResolvedInput: sandbox.stub().resolves(false),
      currentTaskRecords: sandbox.stub().returns([])
    } satisfies VoiceReviewPreparationActions;
    repository.delegations.resolves([]);
    repository.updateDelegation.resolves();
    messages.getMessage.resolves({
      id: 'input', conversationId: 'conversation', role: 'user',
      content: [{ type: 'text', text: 'Calculate 12 times 9' }]
    });

    return {
      service: new VoiceReviewPreparation(repository, runs, messages, text, logger),
      repository, messages, runs, session, record, actions, entries,
      context: { session, reviewLeaseOwner: 'review-owner', recovering: false }
    };
  }

  it('reviews the entire revised order after its modifier changed, once both canonical captions agree', async () => {
    const f = fixture();
    const first: VoiceTranscriptEntry = { id: 'entry', messageId: 'input', sessionId: 'session', epoch: 1,
      index: 0, speaker: 'user', text: 'two tacos', startMs: 0, endMs: 100, revision: 2, partial: false };
    const second = { ...first, id: 'modifier', messageId: 'second', index: 1, revision: 4, text: 'both without cheese' };
    f.entries.push(first, second);
    Object.assign(f.record, { providerDelegationId: 'provider-order', changedCaptionMessageId: first.messageId,
      changedCaptionGroup: [first.messageId, second.messageId] });
    const saved = (entry: VoiceTranscriptEntry) => ({ id: entry.messageId, conversationId: 'conversation',
      role: 'user' as const, content: [{ type: 'text' as const, text: entry.text }] });
    f.messages.getMessage.withArgs(first.messageId).resolves(saved(first));
    f.messages.getMessage.withArgs(second.messageId).resolves(saved({ ...second, text: 'one without cheese' }));
    assert.equal((await f.service.prepare(f.context, f.record, false, f.actions)).kind, 'not_ready');
    f.messages.getMessage.withArgs(second.messageId).resolves(saved(second));
    const result = await f.service.prepare(f.context, f.record, false, f.actions);
    assert(result.kind === 'ready');
    assert.equal(result.review.input, first.text + '\n' + second.text);
  });

  it('captures identity and canonical input before later connection or message mutations', async () => {
    const f = fixture();
    const message = await f.messages.getMessage('input');
    const result = await f.service.prepare(f.context, f.record, false, f.actions);

    assert.equal(result.kind, 'ready');

    if (result.kind !== 'ready')
      throw new Error('Expected prepared review');

    f.session.identity.epoch = 2;
    message!.content = [{ type: 'text', text: 'Later correction' }];

    assert.equal(result.review.session.identity.epoch, 1);
    assert.equal(result.review.session.identity.reviewLeaseOwner, 'review-owner');
    assert.equal(result.review.input, 'Calculate 12 times 9');
    assert.deepEqual(result.review.trigger.content, [{ type: 'text', text: 'Calculate 12 times 9' }]);
    assert.notEqual(result.review.capturedEntries, f.entries);
  });

  it('returns not-ready without completing a request whose message has not arrived', async () => {
    const f = fixture();
    f.messages.getMessage.resolves(null);

    assert.deepEqual(await f.service.prepare(f.context, f.record, false, f.actions), { kind: 'not_ready' });
    assert.equal(f.record.status, 'awaiting_context');
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.actions.associateResolvedInput);
  });


  for (const text of ['I approve', 'I reject', 'Actually, use 18 instead of 17'])
    it('waits for canonical persistence before reviewing ' + text, async () => {
      const f = fixture();
      f.record.reviewScope = 'existing_work';
      f.entries.push({ id: 'speech', messageId: 'input', sessionId: 'session', epoch: 1,
        index: 0, speaker: 'user', text, startMs: 0, endMs: 100, revision: 2, partial: true });
      const message = { id: 'input', conversationId: 'conversation', role: 'user' as const,
        content: [{ type: 'text' as const, text: 'I' }] };
      f.messages.getMessage.resolves(message);

      assert.deepEqual(await f.service.prepare(f.context, f.record, true, f.actions), { kind: 'not_ready' });
      assert.equal(f.record.status, 'awaiting_context');
      message.content[0].text = text;
      const result = await f.service.prepare(f.context, f.record, true, f.actions);
      assert.equal(result.kind, 'ready');
      if (result.kind !== 'ready') throw new Error('Expected coherent review');
      assert.equal(result.review.capturedEntries[0].text, text);
      assert.deepEqual(result.review.trigger.content, [{ type: 'text', text }]);
    });

  it('reviews the edited caption against its canonical message without consuming unrelated speech', async () => {
    const f = fixture();
    f.record.providerDelegationId = 'provider';
    f.record.changedCaptionMessageId = 'input';
    const entry = { id: 'original', messageId: 'input', sessionId: 'session', epoch: 1,
      index: 0, speaker: 'user' as const, text: 'Look up Boston', startMs: 0, endMs: 100, revision: 2, partial: false };
    f.entries.push(entry, { ...entry, id: 'later', messageId: 'other', text: 'Another request' });

    assert.equal((await f.service.prepare(f.context, f.record, false, f.actions)).kind, 'not_ready');
    f.messages.getMessage.resolves({ id: 'input', conversationId: 'conversation', role: 'user',
      content: [{ type: 'text', text: entry.text }] });
    const result = await f.service.prepare(f.context, f.record, false, f.actions);
    assert(result.kind === 'ready');
    assert.equal(result.review.input, entry.text);
    assert.deepEqual(f.record.admissionEvidence?.map(item => item.entryId), ['original']);
    sinon.assert.notCalled(f.actions.associateResolvedInput);
  });

  it('recaptures when the persisted message overtakes the captured transcript', async () => {
    const f = fixture();
    f.record.reviewScope = 'existing_work';
    f.record.providerDelegationId = 'gaia-review:spoken';
    const entry: VoiceTranscriptEntry = { id: 'speech', messageId: 'input', sessionId: 'session', epoch: 1,
      index: 0, speaker: 'user', text: 'I', startMs: 0, endMs: 100, revision: 1, partial: true };
    f.entries.push(entry);
    f.messages.getMessage.callsFake(async () => {
      entry.text = 'I approve';
      entry.revision = 2;
      f.session.contextRevision = 4;
      return { id: 'input', conversationId: 'conversation', role: 'user',
        content: [{ type: 'text', text: entry.text }] };
    });
    assert.deepEqual(await f.service.prepare(f.context, f.record, true, f.actions), { kind: 'not_ready' });
    assert.equal(f.record.inputSpan, undefined, 'Do not retain the obsolete prefix for the next preparation');
    const retry = await f.service.prepare(f.context, f.record, true, f.actions);
    assert.equal(retry.kind, 'ready');
    if (retry.kind !== 'ready') throw new Error('Expected coherent review');
    assert.equal(retry.review.input, 'I approve');
  });

  it('defers a control review if user input changes while tasks are loaded', async () => {
    const f = fixture();
    f.record.reviewScope = 'existing_work';
    f.actions.currentTaskRecords.callsFake(() => { f.session.contextRevision++; return []; });
    assert.deepEqual(await f.service.prepare(f.context, f.record, true, f.actions), { kind: 'not_ready' });
  });

  it('settles a late function on an already reviewed spoken decision without another approval', async () => {
    const f = fixture();
    f.record.providerDelegationId = 'function:late';
    f.record.reviewScope = 'delegated_request';
    f.entries.push({ id: 'user', messageId: 'input', sessionId: 'session', epoch: 1,
      index: 0, speaker: 'user', text: 'I approve', startMs: 0, endMs: 100, revision: 1, partial: false });
    const prior: VoiceDelegationRecord = {
      ...f.record, id: 'answered', providerDelegationId: 'gaia-context:source', reviewScope: 'existing_work',
      consumedForIntake: true, inputSpan: nextReviewSpan(f.entries, []),
    };
    consumeReviewSpan(prior, f.entries, f.entries[0].text.length);
    f.repository.delegations.resolves([prior]);

    assert.deepEqual(await f.service.prepare(f.context, f.record, false, f.actions), { kind: 'handled' });
    sinon.assert.calledOnceWithExactly(f.session.context, 'thinking', sinon.match.string, 'function:late', 'task-consumed:review');
    sinon.assert.notCalled(f.runs.approveRunApproval);
    assert.equal(f.record.status, 'completed');
  });

  it('waits for hold release before persisting a consumed terminal review', async () => {
    const f = fixture();
    f.record.terminalReview = { taskId: 'task', runId: 'run' };
    let release!: () => void;
    f.actions.releaseReviewHolds.callsFake(() => new Promise<void>(resolve => { release = resolve; }));
    const preparation = f.service.prepare(f.context, f.record, true, f.actions);

    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(f.actions.releaseReviewHolds);
    sinon.assert.notCalled(f.repository.updateDelegation);

    release();

    assert.deepEqual(await preparation, { kind: 'handled' });
    sinon.assert.calledOnce(f.repository.updateDelegation);
    assert.equal(f.record.status, 'completed');
    assert.equal(f.record.resultDelivered, true);
  });
});
