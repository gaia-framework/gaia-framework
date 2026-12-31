import { VoiceReviewDecisionService } from '../review/VoiceReviewDecisionService.js';
import { VoiceTaskResultDelivery } from './VoiceTaskResultDelivery.js';
import { VoiceReviewPreparation } from '../review/VoiceReviewPreparation.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceDelegationCoordinator } from './VoiceDelegationCoordinator.js';
import { VoiceTaskDispatchService } from './VoiceTaskDispatchService.js';
import { VoiceTaskApprovalTargets } from './VoiceTaskApprovalTargets.js';
import { VoiceTaskIntentResolver, type VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MessageRepositoryImpl } from '../../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { InMemoryRunEventBus } from '../../../../infrastructure/events/run-events/InMemoryRunEventBus.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { VoiceSessionRecord, VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import { VoiceIntentValidationError } from '../../../../domain/errors/VoiceIntentValidationError.js';
import { captureAdmissionEvidence, consumeReviewSpan, nextReviewSpan } from '../review/VoiceReviewInput.js';

describe('Voice task recovery after audio teardown', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(status: VoiceDelegationRecord['status'] = 'claimed') {
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);

    sessions.leaseReview.resolves(true);
    sessions.renewReview.resolves(true);
    sessions.releaseReview.resolves();
    const dispatches = sandbox.createStubInstance(VoiceTaskDispatchService);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    // Both read APIs observe the same approval state in this recovery fixture.
    runs.getPendingRunApproval.callsFake(async (runId, userId) =>
      (await runs.getRunRecovery(runId, userId))?.pendingApproval ?? null);
    const events = sandbox.createStubInstance(InMemoryRunEventBus);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);
    const intent = sandbox.createStubInstance(VoiceTaskIntentResolver);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const session: VoiceSessionRecord = {
      sessionId: 'session',
      conversationId: 'conversation',
      userId: 'owner',
      epoch: 2,
      generation: 2,
      ownerId: 'replacement',
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      status: 'closed',
      contextRevision: 3,
      recordingStatus: 'off',
      usageComplete: false,
      startedAt: 1,
      updatedAt: 2,
      leaseExpiresAt: 0
    };
    let records: VoiceDelegationRecord[] = [
      {
        id: 'delegation',
        taskId: 'task',
        sessionId: 'session',
        epoch: 1,
        providerDelegationId: 'provider',
        offsetMs: 0,
        contextRevision: 3,
        reviewedContextRevision: 3,
        triggerMessageId: 'input',
        runId: 'reserved-run',
        status,
        resultDelivered: false
      }
    ];
    const run: Run = {
      id: 'reserved-run',
      conversationId: 'conversation',
      userId: 'owner',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_approval',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    sessions.find.resolves(session);
    sessions.entries.resolves([]);
    sessions.delegations.callsFake(async () => structuredClone(records));
    sessions.updateDelegation.callsFake(async (_identity, record) => {
      record.revision = (record.revision ?? 0) + 1;
      records = records.map(value => value.id === record.id ? structuredClone(record) : value);
    });
    sessions.applyRequestReview.callsFake(async (identity, review, request) => {
      await sessions.updateDelegation(identity, request);

      if (review.id !== request.id)
        await sessions.updateDelegation(identity, review);
    });
    sessions.applyRequestReviewAndAdvance.callsFake(async (identity, review, request, revision) => {
      await sessions.applyRequestReview(identity, review, request);
      await sessions.advanceDelegationReview(identity, revision);
    });
    sessions.acknowledgeDelegation.callsFake(async (identity, commandId) => {
      for (const record of records) {
        if (record.approvalOffer?.commandId === commandId && record.approvalOffer.epoch === identity.epoch)
          record.approvalOffer.accepted = true;

        if (record.delivery?.commandId === commandId && record.delivery.epoch === identity.epoch
          && record.delivery.state === 'sent') {
          record.delivery.state = 'accepted';
          record.resultDelivered = true;
        }
      }
    });
    sessions.advanceDelegationReview.callsFake(async (_identity, revision) => {
      for (const record of records.filter(value => value.status === 'dispatched'))
        record.reviewedContextRevision = Math.max(record.reviewedContextRevision ?? -1, revision);
    });
    sessions.claimApprovalOffer.callsFake(async (_identity, record, offer) => {
      const current = records.find(value => value.id === record.id)!;

      if (current.approvalOffer?.fingerprint === offer.fingerprint && current.approvalOffer.epoch === offer.epoch)
        return false;

      current.approvalOffer = structuredClone(offer);

      return true;
    });
    sessions.claimDelegation.callsFake(async (_identity, record) => {
      records.push(structuredClone(record));

      return true;
    });
    sessions.claimImageReceipt.callsFake(async (_identity, id, receipt) => {
      if (records.some(value => value.imageReceipt?.messageId === receipt.messageId))
        return false;

      records.find(value => value.id === id)!.imageReceipt = structuredClone(receipt);

      return true;
    });
    dispatches.dispatch.callsFake(async (_identity, id) => {
      const record = records.find(value => value.id === id)!;

      record.status = 'dispatched';

      return structuredClone(record);
    });
    events.subscribe.resolves(() => { });
    text.truncate.callsFake(value => value);
    intent.resolve.resolves({ action: 'none', spokenReply: "You're welcome!" });
    runs.getRun.resolves(run);
    messages.getMessage.callsFake(async id => ({
      id,
      conversationId: 'conversation',
      role: id === 'input' ? 'user' : 'assistant',
      content: [{ type: 'text', text: id === 'input' ? 'Check the task status' : 'The harmless task completed.' }]
    }));

    return {
      sessions,
      dispatches,
      runs,
      events,
      messages,
      intent,
      session,
      run,
      logger,
      records: () => records,
      coordinator: new VoiceDelegationCoordinator(sessions, dispatches, runs, events, messages, text, intent, logger,
        new VoiceReviewDecisionService(sessions, runs, text, logger),
        new VoiceTaskResultDelivery(sessions, runs, messages, text, logger),
        new VoiceReviewPreparation(sessions, runs, messages, text, logger))
    };
  }

  function persistTranscript(s: ReturnType<typeof fixture>, entry: { messageId: string; text: string }): void {
    s.messages.getMessage.withArgs(entry.messageId).callsFake(async () => ({
      id: entry.messageId,
      conversationId: 'conversation',
      role: 'user',
      content: [{ type: 'text', text: entry.text }]
    }));
  }

  async function reviewActive(s: ReturnType<typeof fixture>): Promise<void> {
    const clock = sandbox.useFakeTimers();

    s.session.status = 'active';
    s.session.epoch = s.records()[0].epoch;
    const session = {
      identity: s.session,
      contextRevision: s.session.contextRevision,
      entries: () => [],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(400);
    s.coordinator.detach(session);
    await clock.tickAsync(1);
  }

  for (const outcome of ['success', 'invalid_again', 'schema_without_approval', 'lease_lost', 'input_changed', 'changed_during_renewal', 'disconnected', 'deadline'] as const)
    it('bounds interpretation recovery when ' + outcome, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      Object.assign(s.session, { status: 'active', epoch: 1 });
      Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
      const entries = [{
        id: 'speech',
        sessionId: 'session',
        epoch: 1,
        messageId: 'input',
        speaker: 'user' as const,
        text: 'What is the task status?',
        startMs: 0,
        endMs: 1000,
        revision: 1,
        index: 0,
        partial: false
      }];

      persistTranscript(s, entries[0]);
      const deadline = new AbortController();

      if (outcome === 'deadline') sandbox.stub(AbortSignal, 'timeout').returns(deadline.signal);

      const error = new VoiceIntentValidationError(outcome === 'schema_without_approval'
        ? 'voice_intent_invalid_schema' : 'voice_evidence_consumption_empty');

      s.intent.resolve.onFirstCall().callsFake(async () => {
        if (outcome === 'input_changed') s.session.contextRevision++;

        if (outcome === 'disconnected') s.coordinator.detach(session);

        if (outcome === 'deadline') deadline.abort(new Error('test deadline'));

        throw error;
      });

      if (outcome === 'invalid_again') s.intent.resolve.onSecondCall().rejects(error);

      if (outcome === 'lease_lost') s.sessions.renewReview.resolves(false);

      if (outcome === 'changed_during_renewal') s.sessions.renewReview.callsFake(async () => {
        s.session.contextRevision++;

        return true;
      });

      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context() { },
        emit() { }
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(400);
      s.coordinator.detach(session);
      await clock.tickAsync(1);
      assert.equal(s.intent.resolve.callCount, outcome === 'success' || outcome === 'invalid_again' ? 2 : 1);
      sinon.assert.notCalled(s.dispatches.dispatch);
      sinon.assert.notCalled(s.runs.resumeVoiceTask);
      const retries = s.logger.info.getCalls().filter(call => call.args[0] === 'Voice interpretation retry');

      assert.equal(retries.length, outcome === 'success' || outcome === 'invalid_again' ? 1 : 0);
    });

  it('drains an in-flight review renewal before releasing ownership and admitting the next review', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture();

    let finishWork!: () => void;
    let finishRenewal!: (owned: boolean) => void;
    const work = new Promise<void>(resolve => {
      finishWork = resolve;
    });
    const renewal = new Promise<boolean>(resolve => {
      finishRenewal = resolve;
    });

    s.dispatches.dispatch.callsFake(async () => {
      await work;

      return { ...s.records()[0], status: 'dispatched' };
    });
    s.sessions.renewReview.returns(renewal);
    const recovery = s.coordinator.recover(s.session);

    try {
      await clock.tickAsync(7500);

      finishWork();

      await clock.tickAsync(1);

      sinon.assert.notCalled(s.sessions.releaseReview);

      await clock.tickAsync(7500);

      sinon.assert.calledOnce(s.sessions.renewReview);
      sinon.assert.calledOnce(s.sessions.leaseReview);

      finishRenewal(true);

      await recovery;

      sinon.assert.calledOnce(s.sessions.releaseReview);

      await s.coordinator.recover(s.session);

      assert.equal(s.sessions.releaseReview.callCount, 2, 'following review releases its own lease');
    } finally {
      finishWork();
      finishRenewal(true);

      await recovery;
    }
  });

  for (const renewalOutcome of ['lost', 'failed'] as const)
    it(
      `aborts the captured semantic review when lease renewal is ${renewalOutcome} and releases ownership`, async () => {
        const clock = sandbox.useFakeTimers();
        const s = fixture('awaiting_context');

        if (renewalOutcome === 'lost')
          s.sessions.renewReview.resolves(false);
        else
          s.sessions.renewReview.rejects(new Error('renewal unavailable'));

        let signal: AbortSignal | undefined;

        s.intent.resolve.callsFake(async (_session, _tasks, _input, _visual, _typed, cancellation) => {
          signal = cancellation;

          return new Promise((_resolve, reject) => cancellation!.addEventListener('abort', () => reject(new Error('review cancelled')), { once: true }));
        });
        s.session.status = 'active';
        s.session.epoch = 1;
        const session = { identity: s.session, contextRevision: 3, entries: () => [], context() { }, emit() { } };

        await s.coordinator.attach(session);
        await clock.tickAsync(400);

        await clock.tickAsync(7500);
        await clock.tickAsync(1);
        s.coordinator.detach(session);

        assert.equal(signal?.aborted, true);
        sinon.assert.calledOnce(s.sessions.renewReview);
        sinon.assert.calledOnce(s.sessions.releaseReview);
        sinon.assert.notCalled(s.dispatches.dispatch);
        sinon.assert.notCalled(s.runs.approveRunApproval);
      });

  it('watches a receipt-only Run without prompting another spoken acknowledgment', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture();
    s.session.status = 'active';
    s.session.epoch = 1;
    const record = s.records()[0];
    record.firstToolProposal = {
      runId: record.runId, messageId: 'input', contextRevision: 3, sourceHash: 'source',
      contextHash: 'context', schemaHash: 'schema', name: 'edit_cart', arguments: '{}', receiptAnswersRequest: true
    };
    const session = { identity: s.session, contextRevision: 3, entries: () => [], emit: sandbox.spy(), context: sandbox.spy() };

    try {
      await s.coordinator.attach(session);
      await clock.tickAsync(400);

      sinon.assert.calledOnceWithExactly(s.dispatches.dispatch, s.session, record.id);
      assert(session.emit.calledWith('voice.task.associated'));
      assert(s.events.subscribe.calledWith(record.runId));
      assert(!session.context.getCalls().some(call => call.args[2] === record.providerDelegationId && call.args[3] === record.id));
      sinon.assert.notCalled(s.runs.approveRunApproval);
    } finally {
      s.coordinator.detach(session);
    }
  });

  it('admits a durable claimed task after End Call without saving duplicate messages or deciding approvals', async () => {
    const s = fixture();

    await s.coordinator.recover(s.session);

    sinon.assert.calledOnceWithExactly(s.dispatches.dispatch, s.session, 'delegation');
    assert.equal(s.records()[0].status, 'dispatched');
    sinon.assert.notCalled(s.messages.save);
    sinon.assert.notCalled(s.runs.approveRunApproval);
    sinon.assert.notCalled(s.runs.cancelRun);
  });

  it('preserves durable dispatch acceptance after End Call even before its Run exists', async () => {
    const s = fixture();

    s.records()[0].runAdmitted = false;
    s.records()[0].acceptedInput = 'Get weather for Monroe, Michigan';
    s.records()[0].requestContext = {
      id: 'delegation',
      revision: 2,
      state: 'accepted_for_dispatch',
      instruction: s.records()[0].acceptedInput,
      summary: 'Weather for Monroe',
      evidence: [],
      lastReviewedInputRevision: 3
    };
    s.runs.getRun.resolves(null);

    await s.coordinator.recover(s.session);

    sinon.assert.calledOnceWithExactly(s.dispatches.dispatch, s.session, 'delegation');
    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.runs.cancelRun);
  });

  it('recovers an explicitly addressed existing task hold after End Call', async () => {
    const s = fixture('dispatched');

    s.records()[0].runAdmitted = true;
    s.run.statusDetail = 'waiting_for_voice_context';
    s.records().push({
      ...s.records()[0],
      id: 'answer',
      taskId: 'answer-task',
      runId: 'unused',
      status: 'awaiting_context',
      providerDelegationId: 'gaia-text:answer',

      requestReviewPending: true,
      clarificationTarget: { taskId: 'task', holdId: 'hold' }
    });
    s.intent.resolve.resolves({
      action: 'continue',
      taskId: 'task',
      baseTaskRevision: 1,
      resolvesHoldId: 'hold'
    });

    await s.coordinator.recover(s.session);

    sinon.assert.calledOnce(s.intent.resolve);
    sinon.assert.calledOnceWithExactly(s.runs.resumeVoiceTask, 'reserved-run', 'owner');
    assert.equal(s.records().find(record => record.id === 'answer')!.requestReviewPending, false);
    assert.equal(s.records().find(record => record.id === 'answer')!.requestContext, undefined);
  });

  it('retains the original task hold when its addressed answer fails validation, without creating another request', async () => {
    const s = fixture('dispatched');

    s.records()[0].runAdmitted = true;
    s.run.statusDetail = 'waiting_for_voice_context';
    s.records().push({
      ...s.records()[0],
      id: 'answer',
      taskId: 'answer-task',
      runId: 'unused',
      status: 'awaiting_context',
      providerDelegationId: 'gaia-text:answer',

      requestReviewPending: true,
      clarificationTarget: { taskId: 'task', holdId: 'hold' }
    });
    s.intent.resolve.rejects(new VoiceIntentValidationError('Invalid request supporting evidence'));

    await s.coordinator.recover(s.session);

    const answer = s.records().find(record => record.id === 'answer')!;

    assert.equal(answer.status, 'superseded');
    assert.equal(answer.requestContext, undefined);
    assert.equal(answer.intakeReview?.reason, 'Invalid request supporting evidence');
    assert.equal(answer.requestReviewPending, false);
    sinon.assert.notCalled(s.sessions.setTaskHold);
    sinon.assert.notCalled(s.runs.resumeVoiceTask);
    sinon.assert.notCalled(s.dispatches.dispatch);

    await s.coordinator.recover(s.session);

    sinon.assert.calledOnce(s.intent.resolve);
  });

  it('keeps an unresolved request dormant during closed-call recovery', async () => {
    const s = fixture('completed');

    s.records()[0].requestContext = {
      id: 'delegation',
      revision: 1,
      state: 'awaiting_clarification',
      summary: 'Weather for Monroe',
      question: { id: 'question', text: 'Which state?' },
      evidence: [],
      lastReviewedInputRevision: 3
    };
    s.records()[0].runAdmitted = false;

    await s.coordinator.recover(s.session);

    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  it('projects a terminal Run after its audio connection is gone without fabricating spoken output', async () => {
    const s = fixture('dispatched');

    s.run.status = 'completed';
    s.run.resultMessageId = 'result';

    await s.coordinator.recover(s.session);

    assert.equal(s.records()[0].status, 'completed');
    assert.equal(s.records()[0].delivery, undefined);
    assert.equal(s.records()[0].resultDelivered, false);
    sinon.assert.notCalled(s.messages.save);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  it('confirms image receipt before analysis without claiming visual findings or another upload', async () => {
    const s = fixture();

    s.session.status = 'active';
    const context = sandbox.spy();
    const emit = sandbox.spy();
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit
    };

    await s.coordinator.typedInput(session, {
      id: 'image-input',
      conversationId: 'conversation',
      role: 'user',
      content: [{ type: 'image', mediaId: 'owned-image' }]
    }, 'image-command');

    assert.equal(emit.firstCall.args[0], 'message.persisted');

    const receipt = JSON.parse(context.firstCall.args[1]);

    assert.equal(receipt.userMessageId, 'image-input');

    assert(!Object.hasOwn(receipt, 'userTypedInput'));

    assert.match(receipt.visualContext, /received successfully/);
    assert.match(receipt.visualContext, /findings are pending/);
    assert.match(receipt.visualContext, /Do not ask the user to resend/);
    assert.equal(context.firstCall.args[0], 'thinking');
    assert.deepEqual(context.secondCall.args, [
      'commentary',
      'Your image has been received.',
      null,
      'image-receipt:image-input'
    ]);
    sinon.assert.notCalled(s.dispatches.dispatch);
    assert.equal(s.records().filter(record => record.triggerMessageId === 'image-input').length, 1);
  });

  for (const image of [true, false])
    it(`keeps typed task admission quiet and preserves image receipt (image=${image})`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');

      s.records().splice(0);
      Object.assign(s.session, {
        status: 'active',
        epoch: 1,

      });
      s.runs.getRun.resolves(null);
      s.intent.resolve.resolves({
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Describe image',
        resolvedInstruction: 'Describe image',
        spokenReply: "Got it, I'm on it."
      });
      const session = {
        identity: s.session,
        contextRevision: 3,
        entries: () => [],
        context: sandbox.spy(),
        emit: sandbox.spy()
      };

      await s.coordinator.attach(session);

      const input = {
        id: 'new-input',
        conversationId: 'conversation',
        role: 'user' as const,
        content: image ? [{ type: 'image' as const, mediaId: 'owned-image' }] : [{ type: 'text' as const, text: 'Describe image' }]
      };

      s.messages.getMessage.withArgs('new-input').resolves(input);

      await s.coordinator.typedInput(session, input, 'input-command');
      await clock.tickAsync(1500);

      const spoken = session.context.getCalls().filter(call => call.args[0] === 'commentary');

      assert.equal(spoken.length, image ? 1 : 0);

      if (image)
        assert.equal(spoken[0].args[1], 'Your image has been received.');

      assert(session.emit.getCalls().some(call => call.args[0] === 'voice.task.associated'));
      assert(!session.context.getCalls().some(call => call.args[0] === 'thinking'
        && call.args[1].includes('accepted')));

      sinon.assert.calledOnce(s.intent.resolve);
      sinon.assert.calledOnce(s.dispatches.dispatch);

      const task = s.records().find(record => record.triggerMessageId === 'new-input')!;

      s.runs.getRun.resolves({
        ...s.run,
        id: task.runId,
        status: 'completed',
        statusDetail: undefined,
        resultMessageId: 'result'
      });
      s.coordinator.detach(session);

      await s.coordinator.attach(session);

      assert.equal(
        session.context.getCalls().filter(call => call.args[0] === 'commentary'
          && call.args[1].includes('Verified result:')).length,
        1
      );

      s.coordinator.detach(session);
    });

  it('does not repeat an image receipt after a duplicate input or replacement connection', async () => {
    const s = fixture();

    s.session.status = 'active';
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit: sandbox.spy()
    };
    const input = {
      id: 'image-input',
      conversationId: 'conversation',
      role: 'user' as const,
      content: [{ type: 'image' as const, mediaId: 'owned-image' }]
    };

    await s.coordinator.typedInput(session, input, 'image-command');
    await s.coordinator.typedInput(session, input, 'image-command');

    s.session.epoch++;

    await s.coordinator.typedInput(session, input, 'retry-command');

    assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);
  });

  it('persists successive typed inputs without prompting Live before review', async () => {
    const s = fixture();

    s.session.status = 'active';
    const context = sandbox.spy();
    const emit = sandbox.spy();

    await s.coordinator.typedInput({
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit
    },
      {
        id: 'text-input',
        conversationId: 'conversation',
        role: 'user',
        content: [{ type: 'text', text: 'Continue the task' }]
      }, 'text-command');

    sinon.assert.notCalled(s.sessions.claimImageReceipt);

    sinon.assert.notCalled(context);
    sinon.assert.calledWithExactly(emit, 'message.persisted', {
      messageId: 'text-input',
      role: 'user',
      content: [{ type: 'text', text: 'Continue the task' }],
      provenance: 'typed'
    });
    assert.equal(s.records().at(-1)?.triggerMessageId, 'text-input');

    await s.coordinator.typedInput({
      identity: s.session,
      contextRevision: 4,
      entries: () => [],
      context,
      emit
    }, {
      id: 'next-text-input',
      conversationId: 'conversation',
      role: 'user',
      content: [{ type: 'text', text: 'Calculate 19 multiplied by 7' }]
    }, 'next-text-command');

    sinon.assert.notCalled(context);
    assert.equal(emit.callCount, 2);
    assert.equal(s.records().at(-1)?.triggerMessageId, 'next-text-input');

  });

  it('restores active task provenance and announces a completed result once on the replacement epoch', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    s.session.status = 'active';
    s.run.status = 'completed';
    s.run.resultMessageId = 'result';
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);

    assert.equal(context.firstCall.args[0], 'thinking');

    assert(context.firstCall.args[1].includes('restoredGaiaTasks'));
    const spoken = context.getCalls().filter(call => call.args[0] === 'commentary');

    assert.equal(spoken.length, 1);

    assert(spoken[0].args[1].includes('GAIA task outcome: completed'));
    assert(spoken[0].args[1].includes('Verified result: The harmless task completed.'));

    assert.equal(spoken[0].args[2], null, 'Obsolete provider delegation IDs are never reused');

    await s.coordinator.acknowledged(session, spoken[0].args[3]);
    await clock.tickAsync(400);

    s.coordinator.detach(session);

    await s.coordinator.attach(session);

    assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);

    await clock.tickAsync(400);

    s.coordinator.detach(session);
  });

  it('supplies current sibling task state before a result containing an obsolete approval reference', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, { status: 'active', epoch: 1 });
    s.records()[0].resultDelivered = true;
    s.records()[0].acceptedInput = 'Read the first acceptance code';
    s.run.status = 'completed';
    s.run.statusDetail = undefined;
    s.records().push({
      ...s.records()[0],
      id: 'second',
      taskId: 'second-task',
      runId: 'second-run',
      providerDelegationId: 'second-handoff',
      status: 'dispatched',
      acceptedInput: 'Read a separate second code',
      resultDelivered: false
    });
    const second = { ...s.run, id: 'second-run', resultMessageId: 'second-result' };

    s.runs.getRun.callsFake(async id => id === s.run.id ? s.run : id === second.id ? second : null);
    s.messages.getMessage.callsFake(async id => ({
      id,
      conversationId: 'conversation',
      role: id === 'input' ? 'user' : 'assistant',
      content: [
        {
          type: 'text',
          text: id === 'second-result' ? 'The second request was rejected. The first approval remains pending.' : 'Read a separate second code'
        }
      ]
    }));
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit: sandbox.spy()
    };

    try {
      await s.coordinator.attach(session);

      const status = context.getCalls().find(call => call.args[3].startsWith('task-status:'));

      assert(status, 'Current task status must accompany the result');
      const snapshot = JSON.parse(status.args[1]);
      const first = snapshot.currentGaiaTasks.find((task: { runId: string }) => task.runId === s.run.id);

      assert.equal(first.status, 'completed');
      assert.equal(first.awaitingApproval, false);
      assert.match(snapshot.instruction, /historical/i);

      const result = context.getCalls().find(call => call.args[1].includes('Verified result:'))!;

      assert(status.calledBefore(result));

      assert.equal(result.args[4], 'task_result');
      assert.match(result.args[1], /Report only this task/);
      assert.match(result.args[1], /No accepted task is awaiting approval/);
      assert.doesNotMatch(
        result.args[1],
        /User request \(reference\)/,
        'Do not reintroduce historical instructions as current spoken context'
      );
      assert.match(result.args[1], /Other-task references.*historical/);
      assert.match(
        result.args[1],
        /The second request was rejected\. The first approval remains pending\./,
        'Keep original result evidence; scope its authority rather than silently rewriting it'
      );
      sinon.assert.notCalled(s.intent.resolve);
      sinon.assert.notCalled(s.dispatches.dispatch);
    } finally {
      s.coordinator.detach(session);

      await clock.tickAsync(0);
    }
  });

  for (const late of ['before_review', 'after_completion', 'after_reconnect', 'readback_correction', 'growing_correction', 'handoff_during_preparation'] as const)
    it(`admits the bounded follow-up once (${late})`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');

      Object.assign(s.session, {
        status: 'active',
        epoch: 1,

      });
      const prefix = 'Find my connected devices.';
      const growing = late === 'growing_correction';
      const handoffDuringPreparation = late === 'handoff_during_preparation';
      const readback = late === 'readback_correction' || growing || handoffDuringPreparation;
      const suffix = handoffDuringPreparation ? 'Get the weather in Toledo.' : readback ? 'Actually, list only the desk lamps.' : ' Then turn on the desk lamp using its exact device ID.';
      const entry = {
        id: 'source',
        messageId: 'input',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        speaker: 'user' as const,
        text: prefix,
        startMs: 0,
        endMs: 200,
        revision: 1,
        partial: true
      };
      const root = s.records()[0];

      Object.assign(root, {
        epoch: 1,

        taskRevision: 1,

        runAdmitted: true,
        reviewScope: 'delegated_request',
        acceptedInput: prefix,
        resultDelivered: true,
        inputSpan: nextReviewSpan([entry], []),
        admissionEvidence: captureAdmissionEvidence([entry])
      });
      const entries = [entry];
      if (readback) root.delivery = { epoch: 1, state: 'accepted', commandId: 'result:root:1', readbackAnchor: captureAdmissionEvidence([entry])[0] };
      consumeReviewSpan(root, [entry], prefix.length);
      s.run.status = 'completed';
      s.run.statusDetail = undefined;
      s.run.resultMessageId = 'discovery-result';
      s.runs.getRun.callsFake(async id => id === s.run.id ? s.run : {
        ...s.run,
        id,
        status: 'running',
        resultMessageId: undefined
      });
      s.dispatches.dispatch.callsFake(async (_identity, id) => {
        const record = s.records().find(item => item.id === id)!;

        record.status = 'dispatched';
        record.runAdmitted = true;

        return structuredClone(record);
      });
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context: sandbox.spy(),
        emit: sandbox.spy()
      };

      let handedOff = false;
      s.messages.getMessage.callsFake(async id => {
        if (handoffDuringPreparation && id === 'correction' && !handedOff) {
          handedOff = true;
          await s.coordinator.created(session, 'provider-during-preparation', 700);
        }

        return {
          id,
          conversationId: 'conversation',
          role: id === 'input' || id === 'correction' ? 'user' : 'assistant',
          content: [{ type: 'text', text: id === 'correction' ? entries.at(-1)!.text : id === 'input' ? entry.text : 'Desk lamp: device-test-123.' }]
        };
      });

      s.intent.resolve.callsFake(async (_captured, tasks, input, _visual, _typed, _signal, evidence) => {
        if (handoffDuringPreparation) {
          assert.equal(evidence?.reviewScope, 'delegated_request');
          assert.equal(input, suffix);
          return { action: 'new', interpretation: 'identified_request', requestGoal: suffix,
            resolvedInstruction: suffix, consumedCharacters: input.length };
        }
        assert.equal(!!evidence?.readbackCorrection, readback);
        if (growing && input === 'Actually,') return { action: 'none', consumedCharacters: input.length };
        assert.equal(input, suffix);
        assert.equal(evidence?.reviewScope, 'delegated_continuation');
        assert.deepEqual(evidence.continuationTaskIds, ['task']);
        assert.equal(tasks.find(task => task.taskId === 'task')?.result, 'Desk lamp: device-test-123.');

        return {
          action: 'new',
          followUpTaskId: 'task',
          consumedCharacters: input.length,
          interpretation: 'identified_request',
          requestGoal: readback ? 'Correct the device list' : 'Turn on discovered lamp',
          resolvedInstruction: readback ? suffix : 'Turn on desk lamp device-test-123.'
        };
      });

      if (late === 'before_review') {
        entry.text += suffix;
        entry.revision++;
      }

      await s.coordinator.attach(session);

      if (late !== 'before_review') {
        await clock.tickAsync(500);

        if (late === 'after_reconnect') {
          s.coordinator.detach(session);
          s.session.epoch++;
          s.session.generation++;

          await s.coordinator.attach(session);
        }

        if (readback)
          entries.push({ ...entry, id: 'second', messageId: 'correction', index: 1, text: growing ? 'Actually,' : suffix });
        else {
          entry.text += suffix;
          entry.revision++;
        }
        s.session.contextRevision++;

        await s.coordinator.contextChanged(session);
      }

      if (growing) {
        await clock.tickAsync(2500);
        sinon.assert.calledOnce(s.intent.resolve);
        sinon.assert.notCalled(s.dispatches.dispatch);
        entries.at(-1)!.text = suffix;
        entries.at(-1)!.revision++;
        s.session.contextRevision++;
        await s.coordinator.contextChanged(session);
      }
      await clock.tickAsync(1600);

      sinon.assert.calledOnce(s.dispatches.dispatch);
      assert.equal(s.intent.resolve.callCount, growing ? 2 : 1);

      // A late provider handoff consumes no already-handled continuation and cannot repeat the action.
      await s.coordinator.created(session, 'late-provider-handoff', 700);
      await clock.tickAsync(2500);

      s.coordinator.detach(session);

      sinon.assert.calledOnce(s.dispatches.dispatch);
      assert.equal(s.intent.resolve.callCount, growing ? 2 : 1);

      const accepted = s.records().find(record => record.runAdmitted && record.id !== root.id);

      assert.equal(accepted?.requestContext?.followUpTaskId, handoffDuringPreparation ? undefined : 'task');
      assert.equal(accepted?.acceptedInput, readback ? suffix : 'Turn on desk lamp device-test-123.');
    });

  for (const handoff of [true, false]) {
    it('coalesces a growing readback correction ' + (handoff ? 'until a real handoff interrupts' : 'until speech settles'), async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');
      Object.assign(s.session, { status: 'active', epoch: 1 });
      Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
      const original: VoiceTranscriptEntry = {
        id: 'original', messageId: 'input', sessionId: 'session', epoch: 1, index: 0,
        speaker: 'user', text: 'Find my devices.', startMs: 0, endMs: 800, revision: 1, partial: false
      };
      const entries = [original];
      const root = s.records()[0];
      Object.assign(root, {
        runAdmitted: true, taskRevision: 1, resultDelivered: true, reviewScope: 'delegated_request',
        inputSpan: nextReviewSpan(entries, []), admissionEvidence: captureAdmissionEvidence(entries),
        delivery: { epoch: 1, state: 'accepted', commandId: 'result:root:1', readbackAnchor: captureAdmissionEvidence(entries)[0] }
      });
      consumeReviewSpan(root, entries, original.text.length);
      const session = {
        identity: s.session,
        get contextRevision() { return s.session.contextRevision; },
        entries: () => entries,
        context: sandbox.spy(),
        emit: sandbox.spy()
      };
      const correction = { ...original, id: 'interrupt', messageId: 'correction', index: 1, text: '', partial: true };
      persistTranscript(s, correction);
      const append = async (fragment: string) => {
        correction.text += fragment;
        correction.revision++;
        s.session.contextRevision++;
        await s.coordinator.contextChanged(session, {
          revision: session.contextRevision, receivedAtMonotonic: performance.now()
        });
      };
      s.intent.resolve.onFirstCall().callsFake((_session, _tasks, _text, _visual, _typed, signal) =>
        new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })));
      s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input) => {
        assert(input);

        return {
          action: 'new', interpretation: 'identified_request', requestGoal: input, resolvedInstruction: input,
          consumedCharacters: input.length, followUpTaskId: handoff ? undefined : 'task'
        };
      });

      await s.coordinator.attach(session);
      await clock.tickAsync(500);
      entries.push(correction);
      if (handoff) Object.assign(session, { pendingHandoffUntil: performance.now() + 2500 });
      await append('Actually,');
      if (handoff) {
        await clock.tickAsync(1900);
        sinon.assert.notCalled(s.intent.resolve);
      }
      await clock.tickAsync(1100);
      sinon.assert.calledOnce(s.intent.resolve);
      assert(s.intent.resolve.firstCall.args[6]?.readbackCorrection);

      for (const fragment of [' list', ' only', ' the desk lamps.']) {
        await append(fragment);
        await clock.tickAsync(550);
        sinon.assert.calledOnce(s.intent.resolve);
        sinon.assert.notCalled(s.dispatches.dispatch);
      }
      assert(s.intent.resolve.firstCall.args[5]?.aborted);

      if (handoff) {
        await s.coordinator.created(session, 'provider-handoff', 3000);
        await clock.tickAsync(1);
      } else {
        await clock.tickAsync(449);
        sinon.assert.calledOnce(s.intent.resolve);
        await clock.tickAsync(1);
      }

      sinon.assert.calledTwice(s.intent.resolve);
      assert.equal(s.intent.resolve.secondCall.args[2], correction.text);
      assert.equal(s.intent.resolve.secondCall.args[6]?.reviewScope, handoff ? 'delegated_request' : 'delegated_continuation');
      await clock.tickAsync(2500);
      sinon.assert.calledOnce(s.dispatches.dispatch);
      s.coordinator.detach(session);
    });
  }

  it('does not re-review a pending bounded continuation when an unrelated caption arrives', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    const prefix = 'Find my devices.';
    const entry = {
      id: 'speech',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: prefix,
      startMs: 0,
      endMs: 500,
      revision: 1,
      partial: true
    };
    const root = s.records()[0];

    Object.assign(root, {
      epoch: 1,
      runAdmitted: true,

      reviewScope: 'delegated_request',
      resultDelivered: true,
      acceptedInput: prefix,
      inputSpan: nextReviewSpan([entry], []),
      admissionEvidence: captureAdmissionEvidence([entry])
    });
    consumeReviewSpan(root, [entry], prefix.length);
    s.run.status = 'completed';
    s.run.statusDetail = undefined;
    const entries = [entry];

    entry.text += ' Then turn on the';
    entry.revision++;
    s.messages.getMessage.callsFake(async id => ({
      id,
      role: 'user',
      conversationId: 'conversation',
      content: [{ type: 'text', text: entry.text }]
    }));
    s.intent.resolve.resolves({ action: 'pending', interpretation: 'insufficient_evidence', consumedCharacters: 0 });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context() { },
      emit() { }
    };

    try {
      await s.coordinator.attach(session);
      await clock.tickAsync(1200);

      sinon.assert.calledOnce(s.intent.resolve);

      entries.push({
        ...entry,
        id: 'unrelated',
        messageId: 'other',
        text: 'My story continues.',
        revision: 1
      });
      s.session.contextRevision++;

      await s.coordinator.contextChanged(session);
      await clock.tickAsync(4000);

      sinon.assert.calledOnce(s.intent.resolve);
      sinon.assert.notCalled(s.dispatches.dispatch);
    } finally {
      s.coordinator.detach(session);
    }
  });

  it('allows a real handoff to admit an independent request previously rejected by continuation scope', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    const prefix = 'Find my devices.';
    const suffix = ' Also get weather in Toledo.';
    const entry = {
      id: 'speech',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: prefix,
      startMs: 0,
      endMs: 500,
      revision: 1,
      partial: true
    };
    const root = s.records()[0];

    Object.assign(root, {
      epoch: 1,
      runAdmitted: true,

      reviewScope: 'delegated_request',
      resultDelivered: true,
      acceptedInput: prefix,
      inputSpan: nextReviewSpan([entry], []),
      admissionEvidence: captureAdmissionEvidence([entry])
    });
    consumeReviewSpan(root, [entry], prefix.length);
    entry.text += suffix;
    entry.revision++;
    s.run.status = 'completed';
    s.run.statusDetail = undefined;
    s.messages.getMessage.callsFake(async id => ({
      id,
      role: 'user',
      conversationId: 'conversation',
      content: [{ type: 'text', text: entry.text }]
    }));
    s.intent.resolve.onFirstCall().callsFake(async (_session, _tasks, input, _visual, _typed, _signal, evidence) => {
      assert.equal(evidence?.reviewScope, 'delegated_continuation');
      assert.equal(input, suffix);

      return { action: 'none', interpretation: 'conversation', consumedCharacters: suffix.length };
    });
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input, _visual, _typed, _signal, evidence) => {
      assert.equal(evidence?.reviewScope, 'delegated_request');
      assert.equal(input, suffix);

      return {
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Toledo weather',
        resolvedInstruction: 'Get weather in Toledo.',
        consumedCharacters: suffix.length
      };
    });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    try {
      await s.coordinator.attach(session);
      await clock.tickAsync(1200);

      sinon.assert.calledOnce(s.intent.resolve);
      sinon.assert.notCalled(s.dispatches.dispatch);

      await s.coordinator.created(session, 'independent-provider-handoff', 500);
      await clock.tickAsync(1600);

      sinon.assert.calledTwice(s.intent.resolve);
      sinon.assert.calledOnce(s.dispatches.dispatch);
    } finally {
      s.coordinator.detach(session);
    }
  });

  it('captures later action speech arriving while the first discovery decision is in flight', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    const prefix = 'Find my connected devices.';
    const suffix = ' Then turn on the discovered desk lamp.';
    const entry = {
      id: 'speech',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: prefix,
      startMs: 0,
      endMs: 500,
      revision: 1,
      partial: true
    };

    Object.assign(s.records()[0], { epoch: 1, runAdmitted: false });
    s.run.status = 'completed';
    s.run.statusDetail = undefined;
    s.run.resultMessageId = 'discovery';
    s.runs.getRun.callsFake(async id => id === s.run.id ? s.run : {
      ...s.run,
      id,
      status: 'running',
      resultMessageId: undefined
    });
    s.messages.getMessage.callsFake(async id => ({
      id,
      conversationId: 'conversation',
      role: id === 'input' ? 'user' : 'assistant',
      content: [{ type: 'text', text: id === 'input' ? entry.text : 'Device: desk-lamp-123.' }]
    }));
    s.dispatches.dispatch.callsFake(async (_identity, id) => {
      const record = s.records().find(value => value.id === id)!;

      record.status = id === 'delegation' ? 'completed' : 'dispatched';
      record.runAdmitted = true;

      return structuredClone(record);
    });
    let release!: () => void;
    const decision = new Promise<void>(resolve => {
      release = resolve;
    });

    s.intent.resolve.onFirstCall().callsFake(async (_captured, _tasks, input) => {
      assert.equal(input, prefix);

      await decision;

      return {
        action: 'new',
        consumedCharacters: prefix.length,
        interpretation: 'identified_request',
        requestGoal: 'Discover devices',
        resolvedInstruction: prefix
      };
    });
    s.intent.resolve.onSecondCall().callsFake(async (_captured, _tasks, input, _visual, _typed, _signal, evidence) => {
      assert.equal(input, suffix);
      assert.equal(evidence?.reviewScope, 'delegated_continuation');

      return {
        action: 'new',
        followUpTaskId: 'task',
        consumedCharacters: suffix.length,
        interpretation: 'identified_request',
        requestGoal: 'Turn on desk lamp',
        resolvedInstruction: 'Turn on desk-lamp-123.'
      };
    });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    try {
      await s.coordinator.attach(session);
      await clock.tickAsync(401);

      sinon.assert.calledOnce(s.intent.resolve);

      entry.text += suffix;
      entry.revision++;
      s.session.contextRevision++;

      await s.coordinator.contextChanged(session);

      release();

      await clock.tickAsync(3000);

      sinon.assert.calledTwice(s.intent.resolve);
      sinon.assert.calledTwice(s.dispatches.dispatch);
      assert.equal(s.records().filter(record => record.continuation && record.runAdmitted).length, 1);
    } finally {
      release();
      s.coordinator.detach(session);
    }
  });

  it('does not run an intent model for idle kite narration under delegation-led intake', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, {
      status: 'active',

    });
    s.records().splice(0);
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'story',
      messageId: 'input',
      sessionId: 'session',
      epoch: 2,
      index: 0,
      speaker: 'user' as const,
      text: 'And the kite there, kite everywhere, and you know, do this and do that.',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: true
    };
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    sinon.assert.notCalled(s.intent.resolve);
    assert.equal(s.records().length, 0);
  });

  it('keeps an ended clarification out of restored task status after reconnect', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, {
      status: 'active',
      epoch: 2,

    });
    Object.assign(s.records()[0], {

      runAdmitted: false,
      intakeClarification: { text: 'Which state?' },
      delivery: { state: 'sent', epoch: 1, commandId: 'clarification' }
    });
    s.runs.getRun.resolves(null);
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    sinon.assert.notCalled(session.context);
    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
    assert.equal(s.records()[0].intakeClarification?.text, 'Which state?');
  });

  for (const outcome of ['clarify', 'pending', 'failure'] as const)
    it(`ends conversational ${outcome} intake without a dormant request or caption-driven retry`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('awaiting_context');

      Object.assign(s.session, {
        status: 'active',
        epoch: 1,

      });
      s.runs.getRun.resolves(null);
      const entry = {
        id: 'request',
        messageId: 'input',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        speaker: 'user' as const,
        text: 'Get weather in Monroe',
        startMs: 0,
        endMs: 200,
        revision: 1,
        partial: true
      };

      if (outcome === 'failure')
        s.intent.resolve.rejects(new VoiceIntentValidationError('Invalid request supporting evidence'));
      else
        s.intent.resolve.resolves({
          action: outcome,
          consumedCharacters: entry.text.length,
          interpretation: outcome === 'clarify' ? 'identified_request' : 'insufficient_evidence',
          requestGoal: 'Weather',
          clarification: 'Which state?'
        });

      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => [entry],
        context: sandbox.spy(),
        emit: sandbox.spy()
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(1000);

      assert.equal(s.records()[0].status, 'completed');
      assert.equal(s.records()[0].requestContext, undefined);

      entry.text += ' And the kite there, kite everywhere, you know, do this and do that.';
      s.session.contextRevision++;

      await s.coordinator.contextChanged(session);
      await clock.tickAsync(3000);

      s.coordinator.detach(session);

      sinon.assert.calledOnce(s.intent.resolve);
      sinon.assert.notCalled(s.dispatches.dispatch);
      assert.equal(s.records().filter(record => record.requestContext).length, 0);
      assert.equal(session.emit.getCalls().filter(call => call.args[0] === 'voice.request.updated').length, 0);
      assert.equal(
        session.context.getCalls().filter(call => call.args[0] === 'commentary').length,
        outcome === 'pending' ? 0 : 1
      );
    });

  it('drains another captured conversational request after clarification without retaining the incomplete one', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const first = 'Get weather in Monroe.';
    const entry = {
      id: 'request',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: `${first} Also calculate 37 times 18.`,
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: false
    };

    s.intent.resolve.onFirstCall().resolves({
      action: 'clarify',
      consumedCharacters: first.length,
      interpretation: 'identified_request',
      requestGoal: 'Weather',
      clarification: 'Which state?'
    });
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input) => ({
      action: 'new',
      consumedCharacters: input!.length,
      interpretation: 'identified_request',
      requestGoal: 'Calculator',
      resolvedInstruction: 'Calculate 37 times 18'
    }));
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [entry],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records().filter(record => record.requestContext).length, 1);
    assert.equal(s.records().find(record => record.requestContext)?.acceptedInput, 'Calculate 37 times 18');
    assert.equal(session.context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);
  });

  it('does not create conversational control reviews during idle narration', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    s.records().splice(0);
    Object.assign(s.session, {
      status: 'active',

    });
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'story',
      messageId: 'input',
      sessionId: 'session',
      epoch: 2,
      index: 0,
      speaker: 'user' as const,
      text: 'And the kite there, kite everywhere, and you know, do this and do that.',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: true
    };
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [entry],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    sinon.assert.notCalled(s.intent.resolve);
    assert.equal(s.records().length, 0);
  });

  it('uses ordinary clarification history on a fresh handoff, without automatically executing the suffix', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const user = {
      id: 'request',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Get weather in Monroe',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: false
    };
    const entries = [
      user,
      {
        ...user,
        id: 'question',
        messageId: 'question',
        speaker: 'assistant' as 'assistant' | 'user',
        text: 'Which state?'
      }
    ];

    s.intent.resolve.onFirstCall().resolves({
      action: 'clarify',
      consumedCharacters: user.text.length,
      interpretation: 'identified_request',
      requestGoal: 'Weather',
      clarification: 'Which state?',
      questionMessageId: 'question'
    });
    s.intent.resolve.onSecondCall().callsFake(async (captured, _tasks, input, _visual, _typed, _signal, evidence) => {
      assert.equal(input, 'Michigan');
      assert.equal(evidence?.pendingRequests?.length, 0);
      assert.deepEqual(captured.entries().map(entry => entry.text), ['Get weather in Monroe', 'Which state?', 'Michigan']);

      return {
        action: 'new',
        consumedCharacters: input.length,
        interpretation: 'identified_request',
        requestGoal: 'Weather',
        resolvedInstruction: 'Get weather in Monroe, Michigan'
      };
    });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(1000);

    entries.push({ ...user, id: 'answer', text: 'Michigan' });
    s.session.contextRevision++;

    await s.coordinator.contextChanged(session);
    await clock.tickAsync(1000);

    sinon.assert.calledOnce(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);

    await s.coordinator.created(session, 'fresh-handoff', 300);
    await clock.tickAsync(1000);

    s.coordinator.detach(session);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records().find(record => record.requestContext)?.acceptedInput, 'Get weather in Monroe, Michigan');
    assert.equal(
      session.context.getCalls().filter(call => call.args[0] === 'commentary').length,
      0,
      'Reuse the question already spoken by Live'
    );
  });

  it('keeps an insufficient delegated fragment internal instead of announcing a phantom request', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'story',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'And the kite there, you know...',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: true
    };

    s.intent.resolve.resolves({
      action: 'pending',
      consumedCharacters: entry.text.length,
      interpretation: 'insufficient_evidence'
    });
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [entry],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    sinon.assert.calledOnce(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
    assert.equal(s.records().filter(record => record.requestContext).length, 0);
    assert.equal(session.emit.getCalls().filter(call => call.args[0] === 'voice.request.updated').length, 0);
    assert.equal(session.context.getCalls().filter(call => call.args[0] === 'commentary').length, 0);
  });

  it('keeps delegation pending when its transcript has not arrived', async () => {
    const s = fixture('awaiting_context');

    s.records()[0].triggerMessageId = undefined;

    await s.coordinator.recover(s.session);

    assert.equal(s.records()[0].status, 'awaiting_context');
    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  it(`reviews fresh answers to an outstanding task hold even if the original Run completed during review`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.records()[0].resultDelivered = true;
    s.records()[0].runAdmitted = true;
    s.run.status = 'completed';
    s.run.statusDetail = undefined;
    s.sessions.taskControl.resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 1,
      revision: 1,
      runId: s.run.id,
      state: 'active',
      reconcilesRunIds: [],
      holds: [{ id: 'question', question: 'Which location instead?', evidenceId: 'correction' }]
    });
    const entry = {
      id: 'answer',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Toledo, Ohio.',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: false
    };

    persistTranscript(s, entry);
    s.intent.resolve.callsFake(async (_session, tasks, _input, _visual, _typed, _signal, evidence) => {
      assert.equal(tasks[0].holds?.[0].id, 'question');
      assert.equal(evidence?.reviewScope, 'existing_work');

      return { action: 'none', interpretation: 'conversation', consumedCharacters: entry.text.length };
    });
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [entry],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(1000);

    s.coordinator.detach(session);

    sinon.assert.calledOnce(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
    sinon.assert.notCalled(s.sessions.setTaskHold);
  });

  it('requires a fresh handoff after uncertain intake and admits the complete request without a caption review loop', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'prefix',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Get the',
      startMs: 0,
      endMs: 200,
      revision: 1,
      partial: true
    };
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    s.intent.resolve.onFirstCall().resolves({
      action: 'pending',
      interpretation: 'insufficient_evidence',
      consumedCharacters: entry.text.length
    });

    await s.coordinator.attach(session);
    await clock.tickAsync(3000);

    s.session.contextRevision++;

    await s.coordinator.contextChanged(session);
    await clock.tickAsync(3000);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.equal(s.records().filter(record => record.requestContext).length, 0);

    entry.text += ' weather in Monroe, Michigan.';
    entry.revision++;
    s.session.contextRevision++;
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input, _visual, _typed, _signal, evidence) => {
      assert.equal(input, entry.text.slice('Get the'.length));

      return {
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Monroe weather',
        resolvedInstruction: entry.text,
        consumedCharacters: input.length,
        supportingEvidenceIds: [evidence!.evidenceId]
      };
    });

    await s.coordinator.contextChanged(session);
    await s.coordinator.created(session, 'provider-complete', 800);
    await clock.tickAsync(1000);

    s.coordinator.detach(session);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records().find(record => record.status === 'dispatched')?.acceptedInput, entry.text);
  });

  it(`retains an incomplete control fragment without spinning or consuming its negation prefix`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.records()[0].runAdmitted = true;
    const entry = {
      id: 'decision',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'I do not',
      startMs: 100,
      endMs: 500,
      revision: 1,
      partial: true
    };

    persistTranscript(s, entry);
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    s.intent.resolve.onFirstCall().resolves({
      action: 'pending',
      interpretation: 'insufficient_evidence',
      consumedCharacters: entry.text.length
    });

    await s.coordinator.attach(session);
    await clock.tickAsync(4000);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.equal(s.records().filter(record => record.requestContext).length, 0);

    entry.text += ' want to cancel it.';
    entry.revision++;
    s.session.contextRevision++;
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input) => {
      assert.equal(input, 'I do not want to cancel it.');

      return { action: 'none', interpretation: 'conversation', consumedCharacters: input.length };
    });

    await s.coordinator.contextChanged(session);
    await clock.tickAsync(1000);

    s.coordinator.detach(session);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.notCalled(s.runs.cancelRun);
  });
  it(`completes both reported weather requests without retaining the surrounding kite and filler story`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    s.records().splice(0);
    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'speech',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Get weather in Monroe Michigan. And the kite there, kite everywhere, you know.',
      startMs: 0,
      endMs: 500,
      revision: 1,
      partial: true
    };
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    s.intent.resolve.callsFake(async (_session, _tasks, input, _images, _typed, _signal, evidence) => {
      const target = evidence?.pendingRequests?.[0];

      if (input?.startsWith('Get weather'))
        return {
          action: 'new',
          interpretation: 'identified_request',
          requestGoal: 'Monroe weather',
          consumedCharacters: 'Get weather in Monroe Michigan.'.length,
          supportingEvidenceIds: [evidence!.evidenceId],
          resolvedInstruction: 'Get weather in Monroe, Michigan.'
        };

      if (input?.includes('current weather in Elizabeth'))
        return {
          action: 'clarify',
          interpretation: 'identified_request',
          requestGoal: 'Elizabeth weather',
          consumedCharacters: input.length,
          supportingEvidenceIds: [evidence!.evidenceId],
          clarification: 'Which state?'
        };

      if (input?.startsWith(' New Jersey'))
        return {
          action: 'new',
          interpretation: 'identified_request',
          ...(target ? { requestTarget: { requestId: target.id, expectedRevision: target.revision } } : {}),
          supportingEvidenceIds: [...(target ? [target.evidence[0].id] : []), evidence!.evidenceId],
          consumedCharacters: ' New Jersey.'.length,
          resolvedInstruction: 'Get weather in Elizabeth, New Jersey.'
        };

      return {
        action: 'none',
        interpretation: 'conversation',
        consumedCharacters: input?.length,
        supportingEvidenceIds: [evidence!.evidenceId]
      };
    });

    await s.coordinator.attach(session);
    await s.coordinator.created(session, 'provider-first', 500);
    await clock.tickAsync(2000);

    entry.text += ' Okay, now get the current weather in Elizabeth';
    entry.revision++;
    s.session.contextRevision++;

    await s.coordinator.contextChanged(session);
    await s.coordinator.created(session, 'provider-second', 1200);
    await clock.tickAsync(1000);

    entry.text += ' New Jersey. Anyway, do this, do that, and you know, this and that.';
    entry.revision++;
    s.session.contextRevision++;

    await s.coordinator.contextChanged(session);

    await s.coordinator.created(session, 'provider-answer', 1600);

    await clock.tickAsync(3000);

    s.coordinator.detach(session);

    assert.equal(s.dispatches.dispatch.callCount, 2);
    assert.deepEqual(s.records().filter(record => record.status === 'dispatched').map(record => record.acceptedInput),
      ['Get weather in Monroe, Michigan.', 'Get weather in Elizabeth, New Jersey.']);
    assert.equal(
      s.records().filter(record => record.requestContext
        && ['collecting', 'awaiting_clarification', 'needs_attention'].includes(record.requestContext.state)).length,
      0
    );
  });

  it('does not postpone settled user intake while assistant captions keep arriving', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.session.epoch = 1;
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);

    // Assistant caption persistence notifies contextChanged too, without changing the user revision.
    for (let index = 0; index < 10; index++) {
      await clock.tickAsync(100);
      await s.coordinator.contextChanged(session);
    }

    sinon.assert.calledOnce(s.intent.resolve);

    s.coordinator.detach(session);
  });

  it('coalesces streaming caption retries without restarting on continuous assistant narration', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');
    s.records().splice(0);
    Object.assign(s.session, { status: 'active', epoch: 1 });
    const input: VoiceTranscriptEntry = {
      id: 'request', messageId: 'input', sessionId: 'session', epoch: 1, index: 0,
      speaker: 'user', text: 'Tell me the current', startMs: 0, endMs: 1000, revision: 1, partial: true
    };
    const narration: VoiceTranscriptEntry = {
      ...input, id: 'progress', messageId: 'progress', index: 1, speaker: 'assistant', text: 'Checking'
    };
    const session = {
      identity: s.session,
      get contextRevision() { return s.session.contextRevision; },
      entries: () => [input, narration],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };
    const changed = () => s.coordinator.contextChanged(session, {
      revision: session.contextRevision, receivedAtMonotonic: performance.now()
    });
    persistTranscript(s, input);
    s.intent.resolve.onFirstCall().callsFake((_session, _tasks, _text, _visual, _typed, signal) =>
      new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })));
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, text) => {
      assert(text);

      return {
        action: 'new', interpretation: 'identified_request', requestGoal: text, resolvedInstruction: text,
        consumedCharacters: text.length
      };
    });

    await s.coordinator.attach(session);
    await clock.tickAsync(401);
    await changed();
    await s.coordinator.created(session, 'function:weather', 850);
    await clock.tickAsync(1);
    await s.coordinator.created(session, 'function:weather-again', 950);
    await clock.tickAsync(400);
    sinon.assert.calledOnce(s.intent.resolve);

    // Gaps between final words can exceed the ordinary 400 ms handoff window.
    for (const [ms, text] of [[230, ' conditions'], [175, ' and the'], [578, ' temperature'], [235, ' in'], [586, ' Fahrenheit.']] as const) {
      await clock.tickAsync(ms);
      sinon.assert.calledOnce(s.intent.resolve);
      input.text += text;
      input.revision++;
      s.session.contextRevision++;
      await changed();
    }
    assert.equal(s.intent.resolve.firstCall.args[5]!.aborted, true);
    sinon.assert.notCalled(s.dispatches.dispatch);

    for (let i = 0; i < 16; i++) {
      await clock.tickAsync(100);
      narration.text += '…';
      narration.revision++;
      await s.coordinator.contextChanged(session);
    }
    sinon.assert.calledTwice(s.intent.resolve);
    assert.equal(s.intent.resolve.secondCall.args[2], input.text);
    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records()[0].acceptedInput, input.text);
    s.coordinator.detach(session);
  });

  it('uses the original Monroe context on a fresh clarification handoff and dispatches the complete instruction', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    s.runs.getRun.resolves(null);
    const entry = {
      id: 'entry',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Get the weather for Monroe',
      startMs: 0,
      endMs: 100,
      revision: 1,
      partial: true
    };
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context: sandbox.spy(),
      emit: sandbox.spy()
    };

    s.intent.resolve.onFirstCall().resolves({
      action: 'clarify',
      consumedCharacters: entry.text.length,
      clarification: 'Which state is Monroe in?'
    });

    await s.coordinator.attach(session);
    await clock.tickAsync(401);

    const pending = s.records()[0] as VoiceDelegationRecord & { requestContext?: { state: string } };

    assert.equal(pending.requestContext, undefined);
    assert.equal(pending.intakeClarification?.text, 'Which state is Monroe in?');
    sinon.assert.notCalled(s.dispatches.dispatch);

    await clock.tickAsync(10_000);

    sinon.assert.calledOnce(s.intent.resolve);

    entry.text += ', Michigan. Here is a story about my dog.';
    entry.revision++;
    s.session.contextRevision++;
    s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input, _images, _typed, _signal, evidence) => {
      assert.equal(_session.entries()[0].text, entry.text);
      assert.equal(input, ', Michigan. Here is a story about my dog.');

      return {
        action: 'new',
        consumedCharacters: ', Michigan.'.length,
        supportingEvidenceIds: [evidence!.evidenceId],
        resolvedInstruction: 'Get the current weather for Monroe, Michigan.'
      };
    });

    await s.coordinator.contextChanged(session);
    await s.coordinator.created(session, 'provider-answer', 600);
    await clock.tickAsync(401);

    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records().find(record => record.status === 'dispatched')?.acceptedInput, 'Get the current weather for Monroe, Michigan.');
    assert.equal(s.records().filter(record => record.status === 'dispatched').length, 1);

    s.coordinator.detach(session);
  });

  it('finishes a captured task review while forty seconds of new speech arrive', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.session.epoch = 1;
    Object.assign(s.session, {});
    let finish!: (value: { action: 'new'; resolvedInstruction: string }) => void;
    let signal!: AbortSignal;

    s.intent.resolve.onFirstCall().callsFake(async (_session, _tasks, _input, _image, _typed, currentSignal) => {
      signal = currentSignal!;

      return new Promise(resolve => {
        finish = resolve;
      });
    });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(400);

    for (let index = 0; index < 40; index++) {
      s.session.contextRevision++;

      await s.coordinator.contextChanged(session);

      if (index === 2)
        finish({ action: 'new', resolvedInstruction: 'Check the task status' });

      await clock.tickAsync(1_000);
    }

    assert.equal(signal.aborted, false, 'New speech must not cancel a captured review');
    sinon.assert.calledOnce(s.dispatches.dispatch);
    assert.equal(s.records()[0].status, 'dispatched');

    s.coordinator.detach(session);
  });

  it('starts task intake without waiting for continuous user speech to settle', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.session.epoch = 1;
    Object.assign(s.session, {});
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);

    for (let index = 0; index < 15; index++) {
      await clock.tickAsync(100);

      s.session.contextRevision++;

      await s.coordinator.contextChanged(session);
    }

    sinon.assert.called(s.intent.resolve);

    s.coordinator.detach(session);
  });

  it(`reviews speech received before terminal presentation even when the Run has already completed`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,
      contextRevision: 4,

    });
    Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
    Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
    const input = 'Cancel my weather task. Do not start any further weather lookups.';
    const entries = [
      {
        id: 'speech',
        sessionId: 'session',
        epoch: 1,
        messageId: 'input',
        speaker: 'user' as const,
        text: input,
        startMs: 0,
        endMs: 4000,
        revision: 1,
        index: 0,
        partial: false
      }
    ];

    persistTranscript(s, entries[0]);
    s.intent.resolve.resolves({
      action: 'cancel',
      taskId: 'task',
      baseTaskRevision: 1,
      consumedCharacters: input.length
    });
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context,
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(1000);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.equal(s.intent.resolve.firstCall.args[2], input);
    assert.equal(s.intent.resolve.firstCall.args[6]?.reviewScope, 'existing_work');
    assert.equal(s.intent.resolve.firstCall.args[1][0].run?.status, 'completed');

    const cancelled = s.records().find(record => record.transition?.action === 'cancel');

    assert(cancelled);

    assert.equal(
      cancelled.taskRevision,
      cancelled.transition?.taskRevision,
      'Cancellation projection matches committed task authority'
    );
    sinon.assert.notCalled(s.runs.cancelRun);
    sinon.assert.notCalled(s.dispatches.dispatch);

    assert(context.getCalls().some(call => call.args[1].includes('Actions already completed remain')));
    s.coordinator.detach(session);
  });

  for (const running of [false, true])
    it(`reports a failed control review using actual held work (running=${running})`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      Object.assign(s.session, {
        status: 'active',
        epoch: 1,

      });
      Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
      Object.assign(s.run, {
        status: running ? 'running' : 'completed',
        statusDetail: undefined,
        resultMessageId: running ? undefined : 'result'
      });
      const entries = [
        {
          id: 'speech',
          sessionId: 'session',
          epoch: 1,
          messageId: 'input',
          speaker: 'user' as const,
          text: 'Did you go ahead and get it?',
          startMs: 0,
          endMs: 1000,
          revision: 1,
          index: 0,
          partial: false
        }
      ];

      persistTranscript(s, entries[0]);
      s.intent.resolve.rejects(new VoiceIntentValidationError('Voice intent references an unknown task'));
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context,
        emit() { }
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(1000);

      sinon.assert.calledOnce(s.intent.resolve);

      const notice = context.getCalls().find(call => call.args[0] === 'commentary'
        && call.args[3]?.startsWith('intake-failed:'));

      assert(notice, 'Failure must remain visible rather than claiming success');

      if (running) {
        sinon.assert.calledOnce(s.sessions.setTaskHold);
        assert.match(notice.args[1], /remains paused/);
      }
      else {
        sinon.assert.notCalled(s.sessions.setTaskHold);
        assert.doesNotMatch(notice.args[1], /paused/);
      }

      sinon.assert.notCalled(s.dispatches.dispatch);

      s.coordinator.detach(session);
    });

  it(`retires a terminal review when an in-flight decision already consumed its evidence`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    Object.assign(s.records()[0], { runAdmitted: true });
    Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
    const entries = [
      {
        id: 'speech',
        sessionId: 'session',
        epoch: 1,
        messageId: 'input',
        speaker: 'user' as const,
        text: 'Cancel my weather task.',
        startMs: 0,
        endMs: 1000,
        revision: 1,
        index: 0,
        partial: false
      }
    ];
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);

    const terminal = s.records().find(record => record.terminalReview)!;

    assert(terminal);
    const consumed = {
      ...terminal,
      id: 'earlier-review',
      terminalReview: undefined,
      status: 'completed' as const,
      requestReviewPending: false,
      resultDelivered: true
    };

    consumeReviewSpan(consumed, entries, entries[0].text.length);
    s.records().push(consumed);

    await clock.tickAsync(2000);

    sinon.assert.notCalled(s.intent.resolve);
    assert.equal(s.records().find(record => record.id === terminal.id)?.requestReviewPending, false);
    assert.equal(s.records().find(record => record.id === terminal.id)?.status, 'completed');

    s.coordinator.detach(session);
  });

  it(`does not review fresh narration after a completed task with no outstanding speech`, async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    Object.assign(s.records()[0], { runAdmitted: true });
    Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
    const entries: ReturnType<import('./VoiceDelegationSession.js').VoiceDelegationSession['entries']>[number][] = [];
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(500);

    entries.push({
      id: 'story',
      sessionId: 'session',
      epoch: 1,
      messageId: 'input',
      speaker: 'user',
      text: 'The kite was bright red.',
      startMs: 0,
      endMs: 1000,
      revision: 1,
      index: 0,
      partial: false
    });
    s.session.contextRevision++;

    await s.coordinator.contextChanged(session);
    await clock.tickAsync(1000);

    sinon.assert.notCalled(s.intent.resolve);

    s.coordinator.detach(session);
  });

  it(`recovers a captured terminal control review without consuming later conversation or replaying a Run`, async () => {
    const s = fixture('completed');

    Object.assign(s.session, {});
    Object.assign(s.records()[0], {

      taskRevision: 1,
      runAdmitted: true,
      resultDelivered: true
    });
    Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
    const input = 'Cancel my weather task.';
    const entry = {
      id: 'speech',
      sessionId: 'session',
      epoch: 1,
      messageId: 'input',
      speaker: 'user' as const,
      text: input,
      startMs: 0,
      endMs: 4000,
      revision: 1,
      index: 0,
      partial: false
    };

    s.records().push({
      ...s.records()[0],
      id: 'terminal-review',
      taskId: 'review',
      runId: 'unused-run',
      triggerMessageId: undefined,
      providerDelegationId: 'gaia-context:terminal:reserved-run',
      status: 'awaiting_context',
      reviewScope: 'existing_work',

      terminalReview: { taskId: 'task', runId: 'reserved-run' },
      requestReviewPending: true,
      inputSpan: nextReviewSpan([entry], []),
      admissionEvidence: captureAdmissionEvidence([entry])
    });
    s.sessions.entries.resolves([{ ...entry, text: input + ' Now I have a story about a kite.' }]);
    persistTranscript(s, { ...entry, text: input + ' Now I have a story about a kite.' });
    s.intent.resolve.resolves({
      action: 'cancel',
      taskId: 'task',
      baseTaskRevision: 1,
      consumedCharacters: input.length
    });

    await s.coordinator.recover(s.session);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.equal(s.intent.resolve.firstCall.args[2], input);
    assert.equal(s.intent.resolve.firstCall.args[6]?.reviewScope, 'existing_work');
    assert.equal(s.records().find(record => record.id === 'terminal-review')?.requestReviewPending, false);
    sinon.assert.notCalled(s.runs.cancelRun);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  for (const blocked of [false, true])
    it(`speaks explicit blocked status without repeating ordinary continuations (blocked=${blocked})`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      Object.assign(s.session, {
        status: 'active',
        epoch: 1,

      });
      Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
      s.run.statusDetail = 'waiting_for_voice_context';
      s.records().push({
        ...s.records()[0],
        id: 'status',
        taskId: 'status',
        runId: 'unused',
        status: 'awaiting_context',
        triggerMessageId: undefined,
        reviewScope: 'delegated_request',
        providerDelegationId: 'provider-status'
      });
      const hold = { id: 'independent', evidenceId: 'other', question: 'Which destination?' };

      s.sessions.taskControl.resolves({
        sessionId: 'session',
        userId: 'owner',
        taskId: 'task',
        taskRevision: 1,
        revision: 1,
        runId: s.run.id,
        state: 'active',
        holds: blocked ? [hold] : [],
        hold: blocked ? hold : undefined,
        reconcilesRunIds: []
      });
      s.intent.resolve.resolves({ action: 'continue', taskId: 'task' });
      const entries = [
        {
          id: 'speech',
          sessionId: 'session',
          epoch: 1,
          messageId: 'input',
          speaker: 'user' as const,
          text: 'What happened?',
          startMs: 0,
          endMs: 1000,
          revision: 1,
          index: 0,
          partial: false
        }
      ];
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context,
        emit() { }
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(2000);

      const reply = context.getCalls().find(call => call.args[3] === 'task-status:status');

      assert.equal(reply?.args[0], blocked ? 'commentary' : 'thinking');

      if (blocked)
        assert.equal(JSON.parse(reply!.args[1]).holds[0].question, 'Which destination?');

      sinon.assert.notCalled(s.sessions.setTaskHold);
      sinon.assert.notCalled(s.dispatches.dispatch);

      s.coordinator.detach(session);
    });

  it('releases only its pending review hold when another review consumed the completed utterance', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, {
      status: 'active',
      epoch: 1,

    });
    Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
    const entries = [
      {
        id: 'speech',
        sessionId: 'session',
        epoch: 1,
        messageId: 'input',
        speaker: 'user' as const,
        text: "Yes, that's completely fine. You don't have to reiterate",
        startMs: 0,
        endMs: 1000,
        revision: 2,
        index: 0,
        partial: false
      }
    ];
    const pending = {
      ...s.records()[0],
      id: 'pending-review',
      taskId: 'pending-review',
      runId: 'unused',
      triggerMessageId: undefined,
      status: 'awaiting_context' as const,
      reviewScope: 'existing_work' as const,
      awaitingInputRevision: s.session.contextRevision - 1,
      inputSpan: nextReviewSpan(entries, [])
    };
    const resolved = { ...pending, id: 'resolved', status: 'completed' as const };

    consumeReviewSpan(resolved, entries, entries[0].text.length);
    s.records().push(pending, resolved);
    const holds = [
      {
        id: 'review:pending-review',
        evidenceId: 'pending-review',
        kind: 'review_pending' as const,
        question: 'Finish the change'
      },
      { id: 'independent', evidenceId: 'other', question: 'Confirm the changed destination' }
    ];

    s.sessions.taskControl.resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 1,
      revision: 1,
      runId: s.run.id,
      state: 'active',
      holds,
      hold: holds[0],
      reconcilesRunIds: []
    });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(2000);

    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.calledOnceWithExactly(s.sessions.setTaskHold, sinon.match.any, 'task', 1, null, 'review:pending-review');
    sinon.assert.calledOnceWithExactly(s.runs.resumeVoiceTask, s.run.id, 'owner');
    assert.equal(s.records().find(record => record.id === pending.id)?.status, 'completed');

    s.coordinator.detach(session);
  });

  it('delivers a completed result once after its clarification hold is resolved', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    Object.assign(s.session, { status: 'active', epoch: 1 });
    Object.assign(s.records()[0], { taskRevision: 1 });
    Object.assign(s.run, { status: 'completed', statusDetail: undefined, resultMessageId: 'result' });
    const hold = { id: 'hold', evidenceId: 'evidence', question: 'Continue unchanged?' };

    s.sessions.taskControl.resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 1,
      revision: 1,
      runId: s.run.id,
      state: 'active',
      holds: [hold],
      hold,
      reconcilesRunIds: []
    });
    s.sessions.updateDelegation.onFirstCall().rejects(new VoiceStateConflictError('task_revision'));
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context,
      emit() { }
    };

    await s.coordinator.attach(session);

    assert.equal(s.records()[0].delivery, undefined);

    assert(!context.getCalls().some(call => call.args[1].includes('Verified result:')));
    const input = {
      id: 'clarification',
      conversationId: 'conversation',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Continue unchanged.' }]
    };

    s.messages.getMessage.withArgs(input.id).resolves(input);
    s.session.contextRevision++;
    s.intent.resolve.resolves({ action: 'continue', taskId: 'task', resolvesHoldId: 'hold' });

    await s.coordinator.typedInput(session, input, 'clarification-command');
    await clock.tickAsync(800);

    sinon.assert.calledWith(s.sessions.setTaskHold, sinon.match.any, 'task', 1, null, 'hold');
    assert.equal(context.getCalls().filter(call => call.args[1].includes('Verified result:')).length, 1);
    assert.equal(s.records()[0].delivery?.state, 'sent');

    s.coordinator.detach(session);
  });

  it('acknowledges approval readback when a concurrent review has advanced the stored record', async () => {
    const s = fixture('dispatched');
    const stored = s.records()[0];

    stored.revision = 1;
    stored.approvalOffer = {
      requestId: 'approval',
      fingerprint: 'arguments',
      epoch: 2,
      contextRevision: 3,
      commandId: 'approval-readback',
      accepted: false,
      voiceEligible: true
    };
    const captured = structuredClone(s.records());

    stored.reviewedContextRevision = 97;
    stored.revision = 2;
    s.sessions.delegations.resolves(captured);
    s.sessions.updateDelegation.callsFake(async (_identity, record) => {
      if (record.revision !== stored.revision)
        throw new VoiceStateConflictError('task_revision');

      Object.assign(stored, structuredClone(record));
    });
    const session = {
      identity: s.session,
      contextRevision: 97,
      entries: () => [],
      context() { },
      emit() { }
    };

    await s.coordinator.acknowledged(session, 'approval-readback');

    assert.equal(stored.approvalOffer.accepted, true);
    assert.equal(stored.reviewedContextRevision, 97);
  });

  for (const retry of [undefined, 'voice_evidence_id_mismatch', 'voice_intent_invalid_schema', 'voice_decision_source_mismatch', 'invalid_twice'] as const)
    it('checks explicit consent before resuming the same Run' + (retry ? ` (${retry})` : ''), async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      s.session.status = 'active';
      s.runs.getRunRecovery.resolves({
        runId: s.run.id,
        conversationId: 'conversation',
        status: 'running',
        latestSequence: 1,
        partialMessage: null,
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending',
          createdAt: '',
          summary: 'Multiply 37 by 64',
          gatedToolCalls: [
            {
              providerCallId: 'call',
              toolName: 'calculator',
              toolArgumentsHash: 'hash',
              summary: 'Multiply 37 by 64',
              requestedPayloadPreview: { left: 37, right: 64 }
            }
          ]
        }
      });
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => [],
        context,
        emit: sandbox.spy()
      };

      await s.coordinator.attach(session);

      const offer = context.getCalls().find(call => call.args[0] === 'commentary')!;

      assert(offer.args[1].includes('37'));

      await s.coordinator.acknowledged(session, offer.args[3]);

      s.session.contextRevision = 4;
      const input = {
        id: 'consent',
        conversationId: 'conversation',
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'I approve' }]
      };

      s.messages.getMessage.withArgs('consent').resolves(input);
      s.intent.resolve.resolves({
        action: 'approve',
        taskId: 'task',
        approvalRequestId: 'approval',
        confirmation: 'I approve'
      });

      const initialCalls = s.intent.resolve.callCount;

      if (retry === 'invalid_twice')
        s.intent.resolve.rejects(new VoiceIntentValidationError('voice_intent_invalid_schema'));
      else if (retry)
        s.intent.resolve.onCall(initialCalls).rejects(new VoiceIntentValidationError(retry));

      await s.coordinator.typedInput(session, input, 'command');
      await clock.tickAsync(400);

      if (retry === 'invalid_twice') {
        assert.equal(s.intent.resolve.callCount - initialCalls, 2);
        sinon.assert.notCalled(s.runs.approveRunApproval);
        sinon.assert.notCalled(s.runs.rejectRunApproval);
        sinon.assert.notCalled(s.dispatches.dispatch);
        s.coordinator.detach(session);

        return;
      }

      sinon.assert.calledOnceWithExactly(s.runs.approveRunApproval, s.run.id, 'approval', 'owner', { source: 'realtime', clientClass: 'gpt-live-voice' });
      sinon.assert.notCalled(s.dispatches.dispatch);
      assert.equal(s.records()[0].reviewedContextRevision, 4);
      assert.equal(s.records().filter(record => record.approvalDecision?.state === 'confirmed').length, 1);

      await s.coordinator.created(session, 'duplicate-provider-delegation', 0);
      await clock.tickAsync(400);

      sinon.assert.calledOnce(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.dispatches.dispatch);

      s.coordinator.detach(session);
    });

  it('never authorizes a fresh decision during background recovery, even with stale active session state', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    s.session.status = 'active';
    s.runs.getRunRecovery.resolves({
      runId: s.run.id,
      conversationId: 'conversation',
      status: 'running',
      latestSequence: 1,
      partialMessage: null,
      pendingApproval: {
        approvalRequestId: 'approval',
        checkpointId: 'checkpoint',
        status: 'pending',
        createdAt: '',
        summary: 'Read code',
        gatedToolCalls: [
          {
            providerCallId: 'call',
            toolName: 'lookup',
            toolArgumentsHash: 'hash',
            summary: 'Read code'
          }
        ]
      }
    });
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context,
      emit() { }
    };

    await s.coordinator.attach(session);

    const offer = context.getCalls().find(call => call.args[0] === 'commentary')!;

    await s.coordinator.acknowledged(session, offer.args[3]);
    await clock.tickAsync(400);

    s.coordinator.detach(session);
    s.session.contextRevision = 4;
    s.messages.getMessage.withArgs('consent').resolves({
      id: 'consent',
      conversationId: 'conversation',
      role: 'user',
      content: [{ type: 'text', text: 'I approve' }]
    });
    s.records().push({
      ...s.records()[0],
      id: 'new-intake',
      taskId: 'new-intake',
      runId: 'reserved',
      runAdmitted: false,
      status: 'awaiting_context',
      triggerMessageId: 'consent',
      providerDelegationId: 'gaia-text:consent',
      approvalOffer: undefined
    });
    s.intent.resolve.resolves({
      action: 'approve',
      taskId: 'task',
      approvalRequestId: 'approval',
      confirmation: 'I approve'
    });

    await s.coordinator.recover(s.session);

    sinon.assert.notCalled(s.runs.approveRunApproval);
    sinon.assert.notCalled(s.runs.rejectRunApproval);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  for (const stale of [false, true])
    it(`fences no-consent selection clarification at the captured input revision (stale ${stale})`, async () => {
      const clock = sandbox.useFakeTimers();

      sandbox.stub(VoiceTaskApprovalTargets.prototype, 'selectionCurrent').resolves(true);
      const s = fixture('dispatched');

      s.session.status = 'active';
      s.records()[0].runAdmitted = true;
      s.runs.getRunRecovery.resolves({
        runId: s.run.id,
        conversationId: 'conversation',
        status: 'running',
        latestSequence: 1,
        partialMessage: null
      });
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => [],
        context,
        emit() { }
      };

      await s.coordinator.attach(session);
      s.session.contextRevision++;
      const input = {
        id: 'selection',
        conversationId: 'conversation',
        role: 'user' as const,
        content: [{
          type: 'text' as const,
          text: 'I am unsure which child I mean; ask Alpha or Beta without deciding.'
        }]
      };

      s.messages.getMessage.withArgs(input.id).resolves(input);
      s.intent.resolve.callsFake(async () => {
        if (stale) s.session.contextRevision++;

        return {
          action: 'clarify',
          taskId: 'task',
          baseTaskRevision: 1,
          clarificationKind: 'approval_selection',
          reason: 'ambiguous_approval_target',
          clarification: 'Which child action do you mean, Alpha or Beta?'
        };
      });
      await s.coordinator.typedInput(session, input, 'selection');
      await clock.tickAsync(400);
      sinon.assert.notCalled(s.sessions.setTaskHold);
      sinon.assert.notCalled(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.runs.rejectRunApproval);
      sinon.assert.notCalled(s.runs.resumeVoiceTask);
      sinon.assert.notCalled(s.dispatches.dispatch);
      assert.equal(s.records().some(record => record.intakeReview?.clarificationKind === 'approval_selection'), !stale);
      assert.equal(context.getCalls().some(call => call.args[1] === 'Which child action do you mean, Alpha or Beta?'), !stale);
      await s.coordinator.detach(session);
    });

  for (const policy of [undefined, 1] as const)
    it(`explains an incomplete readback, then accepts one identified decision without another Run (policy ${policy ?? 'legacy'})`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      s.session.status = 'active';

      if (policy) {

        s.records()[0].runAdmitted = true;
      }

      s.runs.getRunRecovery.resolves({
        runId: s.run.id,
        conversationId: 'conversation',
        status: 'running',
        latestSequence: 1,
        partialMessage: null,
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending',
          createdAt: '',
          summary: 'Multiply 37 by 84',
          gatedToolCalls: [
            {
              providerCallId: 'call',
              toolName: 'calculator',
              toolArgumentsHash: 'hash',
              summary: 'Multiply 37 by 84',
              requestedPayloadPreview: { left: 37, right: 84 }
            }
          ]
        }
      });
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => [],
        context,
        emit() { }
      };

      await s.coordinator.attach(session);
      await s.coordinator.acknowledged(session, context.getCalls().find(call => call.args[0] === 'commentary')!.args[3]);

      s.session.contextRevision++;
      const input = {
        id: 'consent',
        conversationId: 'conversation',
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'I approve' }]
      };

      s.messages.getMessage.withArgs(input.id).resolves(input);
      s.intent.resolve.resolves({
        action: 'clarify',
        reason: 'incomplete_approval_readback',
        clarification: 'Do you approve multiplying 37 by 84?',
        ...(policy ? {
          taskId: 'task',
          baseTaskRevision: 1,
          clarificationKind: 'approval_readback' as const,
          approvalRequestId: 'approval'
        } : {})
      });

      await s.coordinator.typedInput(session, input, 'first');
      await clock.tickAsync(400);

      sinon.assert.notCalled(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.sessions.setTaskHold);

      assert(context.getCalls().some(call => call.args[1] === 'Do you approve multiplying 37 by 84?'));
      assert(s.records().some(record => record.intakeReview?.reason === 'incomplete_approval_readback'));
      s.session.contextRevision++;
      s.intent.resolve.resolves({
        action: 'approve',
        taskId: 'task',
        approvalRequestId: 'approval',
        confirmation: 'I approve'
      });

      await s.coordinator.typedInput(session, input, 'second');
      await clock.tickAsync(400);

      sinon.assert.calledOnce(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.dispatches.dispatch);

      assert(context.getCalls().some(call => call.args[1].includes('approval was recorded')));
      assert(
        !context.getCalls().some(call => String(call.args[3]).startsWith('decision-review:')),
        'Semantic reviews do not interrupt the permission question with redundant progress updates'
      );
      s.coordinator.detach(session);
    });


  it('waits for delayed canonical approval persistence and recaptures the completed speech', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, { status: 'active', epoch: 1 });
    Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
    s.runs.getRunRecovery.resolves({
      runId: s.run.id,
      conversationId: 'conversation',
      status: 'running',
      latestSequence: 1,
      partialMessage: null,
      pendingApproval: {
        approvalRequestId: 'approval',
        checkpointId: 'checkpoint',
        status: 'pending',
        createdAt: '',
        summary: 'Multiply 17 by 8',
        gatedToolCalls: [{
          providerCallId: 'call',
          toolName: 'calculator',
          toolArgumentsHash: '17-times-8',
          summary: 'Multiply 17 by 8',
          requestedPayloadPreview: { left: 17, right: 8 }
        }]
      }
    });
    const entries: VoiceTranscriptEntry[] = [];
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => entries,
      context,
      emit() { }
    };

    await s.coordinator.attach(session);
    const offer = context.getCalls().find(call => call.args[0] === 'commentary')!;

    await s.coordinator.acknowledged(session, offer.args[3]);
    const entry: VoiceTranscriptEntry = {
      id: 'consent',
      messageId: 'consent',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user',
      text: 'I',
      startMs: 0,
      endMs: 100,
      revision: 1,
      partial: true
    };

    entries.push(entry);
    s.session.contextRevision++;
    let persistedText = 'I';

    s.messages.getMessage.withArgs('consent').callsFake(async () => {
      if (entry.text === 'I') {
        entry.text = 'I approve';
        entry.revision++;
        s.session.contextRevision++;
      }

      return {
        id: 'consent',
        conversationId: 'conversation',
        role: 'user',
        content: [{ type: 'text', text: persistedText }]
      };
    });
    s.intent.resolve.callsFake(async (_session, _tasks, input, _image, _typed, _signal, evidence) => {
      assert.equal(input, 'I approve');
      assert.equal(evidence?.currentDecisionText, input);

      return {
        action: 'approve',
        taskId: 'task',
        baseTaskRevision: 1,
        approvalRequestId: 'approval',
        confirmation: input!,
        consumedCharacters: input!.length
      };
    });
    await s.coordinator.contextChanged(session);
    await clock.tickAsync(1200);
    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.runs.approveRunApproval);
    persistedText = entry.text;
    await s.coordinator.contextChanged(session);
    await clock.tickAsync(800);
    sinon.assert.calledOnce(s.intent.resolve);
    sinon.assert.calledOnce(s.runs.approveRunApproval);
    sinon.assert.notCalled(s.dispatches.dispatch);
    s.coordinator.detach(session);
  });

  for (const action of ['none', 'correct', 'cancel'] as const)
    it('discards a superseded ' + action + ' reply before the persistence callback arrives', async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('awaiting_context');

      Object.assign(s.session, { status: 'active', epoch: 1 });
      s.records()[0].reviewScope = 'existing_work';
      const entry: VoiceTranscriptEntry = {
        id: 'consent',
        messageId: 'input',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        speaker: 'user',
        text: 'Actually, use 18',
        startMs: 0,
        endMs: 100,
        revision: 1,
        partial: true
      };

      persistTranscript(s, entry);
      s.intent.resolve.onFirstCall().callsFake(async () => {
        entry.text += ' instead of 17, and leave the other task alone';
        entry.revision++;
        s.session.contextRevision++;
        // Persistence has not called contextChanged yet.
        return {
          action,
          taskId: 'task',
          baseTaskRevision: 1,
          resolvedInstruction: 'Multiply 18 by 8',
          consumedCharacters: 16
        };
      });
      s.intent.resolve.onSecondCall().resolves({ action: 'none', reason: 'not_a_decision' });
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => [entry],
        context() { },
        emit() { }
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(800);
      const reviews = s.logger.info.getCalls().filter(call => call.args[0] === 'Voice intake review');

      assert.equal(reviews[0].args[1].outcome, 'stale_context');
      sinon.assert.calledTwice(s.intent.resolve);
      assert.equal(s.intent.resolve.secondCall.args[2], entry.text);
      sinon.assert.notCalled(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.runs.cancelRun);
      sinon.assert.notCalled(s.dispatches.dispatch);
      s.coordinator.detach(session);
    });

  for (const action of ['approve', 'reject', 'correct', 'changed-arguments'] as const)
    it('cancels a superseded control interpretation before applying ' + action, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      Object.assign(s.session, { status: 'active', epoch: 1 });
      Object.assign(s.records()[0], { taskRevision: 1, runAdmitted: true });
      s.runs.getRunRecovery.resolves({
        runId: s.run.id,
        conversationId: 'conversation',
        status: 'running',
        latestSequence: 1,
        partialMessage: null,
        pendingApproval: {
          approvalRequestId: 'approval',
          checkpointId: 'checkpoint',
          status: 'pending',
          createdAt: '',
          summary: 'Multiply 17 by 8',
          gatedToolCalls: [{
            providerCallId: 'call',
            toolName: 'calculator',
            toolArgumentsHash: '17-times-8',
            summary: 'Multiply 17 by 8',
            requestedPayloadPreview: { left: 17, right: 8 }
          }]
        }
      });
      const entries: VoiceTranscriptEntry[] = [];
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context,
        emit() { }
      };

      await s.coordinator.attach(session);
      const offer = context.getCalls().find(call => call.args[0] === 'commentary')!;

      await s.coordinator.acknowledged(session, offer.args[3]);
      const entry = {
        id: 'consent',
        messageId: 'consent',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        speaker: 'user' as const,
        text: 'I',
        startMs: 0,
        endMs: 100,
        revision: 1,
        partial: true
      };

      entries.push(entry);
      persistTranscript(s, entry);
      s.session.contextRevision++;
      let signal!: AbortSignal;

      s.intent.resolve.onFirstCall().callsFake(async (_session, _tasks, _input, _image, _typed, capturedSignal) => {
        signal = capturedSignal!;

        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Superseded')), { once: true }));
      });
      s.intent.resolve.onSecondCall().callsFake(async (_session, _tasks, input, _image, _typed, _signal, evidence) => {
        assert.equal(input, entry.text);
        assert.equal(evidence?.currentDecisionText, entry.text);

        if (action === 'changed-arguments') {
          const recovery = structuredClone(await s.runs.getRunRecovery(s.run.id, 'owner'));

          recovery!.pendingApproval!.gatedToolCalls[0].toolArgumentsHash = '18-times-8';
          s.runs.getRunRecovery.resolves(recovery);
        }

        return action === 'correct' ? { action: 'none', consumedCharacters: input!.length }
          : {
            action: action === 'changed-arguments' ? 'approve' : action,
            taskId: 'task',
            baseTaskRevision: 1,
            approvalRequestId: 'approval',
            confirmation: entry.text,
            consumedCharacters: input!.length
          };
      });
      await s.coordinator.contextChanged(session);
      await clock.tickAsync(400);
      sinon.assert.calledOnce(s.intent.resolve);
      await s.coordinator.contextChanged(session);
      assert.equal(signal.aborted, false, 'Assistant persistence at the same input revision must not cancel review');
      entry.text = action === 'correct' ? 'Actually, use 18 instead of 17'
        : action === 'changed-arguments' ? 'I approve' : 'I ' + action;
      entry.revision++;
      s.session.contextRevision++;
      await s.coordinator.contextChanged(session);
      assert.equal(signal.aborted, true);
      if (action === 'reject') {
        // Keep changing the prefix faster than the quiet interval. The review still
        // gets another attempt, and it must see the latest canonical message.
        for (let index = 0; index < 6; index++) {
          await clock.tickAsync(350);
          sinon.assert.calledOnce(s.intent.resolve);
          entry.text += ' please';
          entry.revision++;
          s.session.contextRevision++;
          await s.coordinator.contextChanged(session);
        }
        await clock.tickAsync(500);
      } else {
        await clock.tickAsync(800);
        sinon.assert.calledOnce(s.intent.resolve);
        await clock.tickAsync(800);
      }
      sinon.assert.calledTwice(s.intent.resolve);
      sinon.assert.notCalled(s.dispatches.dispatch);

      if (action === 'approve') sinon.assert.calledOnce(s.runs.approveRunApproval);
      else sinon.assert.notCalled(s.runs.approveRunApproval);

      if (action === 'reject') sinon.assert.calledOnce(s.runs.rejectRunApproval);
      else sinon.assert.notCalled(s.runs.rejectRunApproval);

      s.coordinator.detach(session);
    });

  it('rechecks an approval clarification when the spoken decision grows during interpretation', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.session.epoch = 1;
    const entry = {
      id: 'consent',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Yeah, go ahead',
      startMs: 0,
      endMs: 100,
      revision: 1,
      partial: false
    };

    s.intent.resolve.onFirstCall().callsFake(async () => {
      entry.text += ', I approve';
      entry.revision++;
      s.session.contextRevision++;

      return {
        action: 'clarify',
        clarificationKind: 'approval_readback',
        reason: 'incomplete_approval_readback',
        clarification: 'Please repeat your approval.'
      };
    });
    s.intent.resolve.onSecondCall().resolves({ action: 'none', reason: 'not_a_decision' });
    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context,
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(800);

    assert(!context.getCalls().some(call => call.args[1] === 'Please repeat your approval.'));
    sinon.assert.calledTwice(s.intent.resolve);
    assert.equal(s.intent.resolve.secondCall.args[2], 'Yeah, go ahead, I approve');
    sinon.assert.notCalled(s.runs.approveRunApproval);
    sinon.assert.notCalled(s.dispatches.dispatch);
    const reviews = s.logger.info.getCalls().filter(call => call.args[0] === 'Voice intake review').map(call => call.args[1]);

    assert.deepEqual(reviews.map(review => review.outcome), ['stale_context', 'resolved']);
    s.coordinator.detach(session);
  });

  it('records stale intake timing and rechecks revised input instead of dispatching the obsolete classification', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.session.epoch = 1;
    const entry = {
      id: 'captured',
      messageId: 'input',
      sessionId: 'session',
      epoch: 1,
      index: 0,
      speaker: 'user' as const,
      text: 'Check the task status',
      startMs: 0,
      endMs: 100,
      revision: 1,
      partial: false
    };

    s.intent.resolve.onFirstCall().callsFake(async () => {
      entry.text = 'Actually, leave the task alone';
      entry.revision++;
      s.session.contextRevision++;

      return { action: 'new' };
    });
    s.intent.resolve.onSecondCall().resolves({ action: 'none', reason: 'not_a_decision' });
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [entry],
      context() { },
      emit() { }
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(800);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);

    const reviews = s.logger.info.getCalls().filter(call => call.args[0] === 'Voice intake review').map(call => call.args[1]);

    assert.deepEqual(reviews.map(review => review.outcome), ['stale_context', 'resolved']);

    assert(reviews.every(review => typeof review.modelMs === 'number' && typeof review.preparationMs === 'number'
      && typeof review.queueMs === 'number' && review.queueMs >= 0));
    assert(!JSON.stringify(reviews).includes('Check the task status'));
    s.coordinator.detach(session);
  });

  it('pushes streaming deltas without repeated completion reads and preserves a racing terminal event', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    s.session.status = 'active';
    s.session.epoch = 1;
    const context = sandbox.spy();
    const emit = sandbox.spy();
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit
    };

    s.runs.resolveRunEventForDelivery.callsFake(async event => event);
    let release!: (run: Run) => void;

    s.runs.getRun.onFirstCall().returns(new Promise(resolve => {
      release = resolve;
    }));
    const attaching = s.coordinator.attach(session);

    await clock.tickAsync(0);

    const listener = s.events.subscribe.firstCall.args[1];

    const event = (type: string, sequence: number) => ({
      id: String(sequence),
      runId: s.run.id,
      type,
      sequence,
      payload: {},
      createdAt: new Date()
    });

    for (let index = 1; index <= 60; index++)
      listener(event('message.content.delta', index));

    await clock.tickAsync(0);

    assert.equal(emit.getCalls().filter(call => call.args[0] === 'voice.task.event').length, 60);
    sinon.assert.calledOnce(s.runs.getRun);

    const stale = { ...s.run };

    s.run.status = 'completed';
    s.run.resultMessageId = 'result';
    listener(event('run.completed', 61));

    await clock.tickAsync(0);

    release(stale);

    await attaching;

    assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);

    listener(event('run.completed', 61));

    await clock.tickAsync(0);

    assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);

    await clock.tickAsync(400);

    s.coordinator.detach(session);
  });

  it('does not repeat a result when the connection fails after its durable delivery claim', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('completed');

    s.session.status = 'active';
    s.run.status = 'completed';
    s.run.resultMessageId = 'result';
    const context = sandbox.stub().callsFake((kind: string) => {
      if (kind === 'commentary')
        throw new Error('uncertain provider write');
    });
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit: sandbox.spy()
    };

    await assert.rejects(s.coordinator.attach(session), /uncertain provider write/);

    const delivery = structuredClone(s.records()[0].delivery!);

    assert.equal(delivery.state, 'sent');
    assert.equal(s.records()[0].resultDelivered, false);

    const replacement = { ...session, identity: { ...s.session, epoch: 3, generation: 3 }, context: sandbox.spy() };

    s.session.epoch = 3;
    s.session.generation = 3;

    await s.coordinator.attach(replacement);

    assert.equal(s.records()[0].delivery?.state, 'uncertain');
    assert.equal(replacement.context.getCalls().filter(call => call.args[0] === 'commentary').length, 0);

    assert(replacement.context.getCalls().some(call => call.args[1].includes('priorSpokenDelivery')));

    await s.coordinator.acknowledged(replacement, delivery.commandId);

    assert.equal(s.records()[0].resultDelivered, false, 'An obsolete epoch acknowledgment cannot confirm current delivery');

    await clock.tickAsync(400);

    s.coordinator.detach(replacement);

    await s.coordinator.attach(replacement);

    assert.equal(replacement.context.getCalls().filter(call => call.args[0] === 'commentary').length, 0);
    sinon.assert.notCalled(s.dispatches.dispatch);
    sinon.assert.notCalled(s.messages.save);

    await clock.tickAsync(400);

    s.coordinator.detach(replacement);
  });

  it('does not project ordinary conversation or unresolved delegations as loading tasks', async () => {
    const s = fixture('completed');

    s.runs.getRun.resetBehavior();
    s.runs.getRun.resolves(null);
    const admitted = {
      ...s.records()[0],
      id: 'admitted',
      runId: 'actual-run',
      status: 'dispatched' as const
    };

    s.runs.getRun.withArgs('actual-run', 'owner').resolves({ ...s.run, id: 'actual-run', status: 'completed' });
    const result = await s.coordinator.readTasks([
      ...s.records(),
      admitted,
      { ...admitted, id: 'continuation', status: 'completed' }
    ], 'owner');

    assert.deepEqual(result, [
      {
        taskId: 'task',
        runId: 'actual-run',
        status: 'completed',
        contextRevision: 3
      }
    ]);
    assert.equal(s.runs.getRun.callCount, 2, 'Duplicate delegation references read the Run once');

    s.runs.getRun.resetHistory();

    assert.deepEqual(await s.coordinator.readTasks([{ ...s.records()[0], runAdmitted: false }], 'owner'), []);
    sinon.assert.notCalled(s.runs.getRun);
  });

  it('uses semantic interpretation for durable typed context and leaves ordinary conversation out of Runs', async () => {
    const s = fixture('awaiting_context');

    await reviewActive(s);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.equal(s.records()[0].status, 'completed');
    assert.equal(s.records()[0].resultDelivered, true);
    sinon.assert.notCalled(s.dispatches.dispatch);
    sinon.assert.notCalled(s.messages.save);
  });

  for (const [transport, modelId, expectedKind] of [
    ['websocket', 'openai:gpt-live-1.1', 'commentary'],
    ['websocket', 'openai:gpt-live-1.2', 'reply'],
    ['webrtc', 'openai:gpt-live-1.1', 'reply'],
    ['webrtc', 'openai:gpt-live-1.2', 'reply']
  ] as const) {
    it(`speaks one reviewed typed answer on ${modelId} over ${transport} without starting a Run or replaying on recovery`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('awaiting_context');

      s.session.status = 'active';
      s.session.clientTransport = transport;
      s.session.modelId = modelId;
      s.records()[0].epoch = 2;
      s.records()[0].providerDelegationId = 'gaia-text:typed-command';
      s.runs.getRun.resolves(null);
      const context = sandbox.spy();
      const session = {
        identity: s.session,
        contextRevision: 3,
        entries: () => [],
        context,
        emit: sandbox.spy()
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(400);

      const replies = context.getCalls().filter(call => ['commentary', 'reply'].includes(call.args[0]));

      assert.equal(replies.length, 1);
      assert.equal(replies[0].args[0], expectedKind);
      assert.equal(replies[0].args[1], "You're welcome!");

      assert(!replies[0].args[1].includes('Check the task status'), 'User words remain context data');

      assert.equal(replies[0].args[2], null);
      assert.equal(s.records()[0].delivery?.state, 'sent');
      assert.equal(s.records()[0].resultDelivered, false);

      await s.coordinator.acknowledged(session, replies[0].args[3]);

      assert.equal(s.records()[0].delivery?.state, 'accepted');

      s.coordinator.detach(session);

      await s.coordinator.attach(session);
      await clock.tickAsync(400);

      assert.equal(context.getCalls().filter(call => ['commentary', 'reply'].includes(call.args[0])).length, 1);

      s.coordinator.detach(session);

      sinon.assert.notCalled(s.dispatches.dispatch);
      sinon.assert.notCalled(s.messages.save);
      sinon.assert.notCalled(s.runs.approveRunApproval);
    });
  }

  for (const closed of [false, true])
    it(`does not elicit typed conversation for ${closed ? 'an ended call' : 'spoken backchannels'}`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('awaiting_context');

      s.session.status = closed ? 'closed' : 'active';
      s.records()[0].epoch = 2;

      if (closed)
        s.records()[0].providerDelegationId = 'gaia-text:typed-command';

      const context = sandbox.spy();
      const session = {
        identity: s.session,
        contextRevision: 3,
        entries: () => [],
        context,
        emit: sandbox.spy()
      };

      await s.coordinator.attach(session);
      await clock.tickAsync(400);

      s.coordinator.detach(session);

      assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 0);
      sinon.assert.notCalled(s.dispatches.dispatch);
    });

  it('does not repeat a typed reply after an uncertain commentary write', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('awaiting_context');

    s.session.status = 'active';
    s.records()[0].epoch = 2;
    s.records()[0].providerDelegationId = 'gaia-text:typed-command';
    s.runs.getRun.resolves(null);
    const context = sandbox.stub().callsFake((kind: string) => {
      if (kind === 'commentary')
        throw new Error('Uncertain write');
    });
    const session = {
      identity: s.session,
      contextRevision: 3,
      entries: () => [],
      context,
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await clock.tickAsync(5000);

    s.coordinator.detach(session);

    await s.coordinator.attach(session);
    await clock.tickAsync(400);

    s.coordinator.detach(session);

    assert.equal(context.getCalls().filter(call => call.args[0] === 'commentary').length, 1);
    assert.equal(s.records()[0].delivery?.state, 'sent');
    assert.equal(s.records()[0].resultDelivered, false);
    sinon.assert.notCalled(s.dispatches.dispatch);
  });

  it('associates repeated provider delegation with the already resolved correction instead of correcting it twice', async () => {
    const s = fixture('awaiting_context');

    s.records().push({
      ...s.records()[0],
      id: 'resolved',
      taskId: 'original-task',
      taskRevision: 2,
      runId: 'corrected-run',
      status: 'dispatched',
      resolvedInput: { messageId: 'input', contextRevision: 3 }
    });

    await reviewActive(s);

    sinon.assert.notCalled(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
    sinon.assert.notCalled(s.runs.cancelRun);
    assert.equal(s.records()[0].runId, 'corrected-run');
    assert.equal(s.records()[0].taskRevision, 2);
    assert.equal(s.records()[0].resultDelivered, true, 'The duplicate has no second announcement path');
  });

  it('reinterprets revised input instead of deduplicating different context revisions', async () => {
    const s = fixture('awaiting_context');

    s.records().push({
      ...s.records()[0],
      id: 'earlier-input',
      status: 'completed',
      resolvedInput: { messageId: 'input', contextRevision: 2 }
    });

    await reviewActive(s);

    sinon.assert.calledOnce(s.intent.resolve);
    assert.deepEqual(s.records()[0].resolvedInput, { messageId: 'input', contextRevision: 3 });
  });

  for (const action of ['cancel', 'correct'] as const)
    it(`recovers an accepted ${action} after stopping between supersession and cancellation`, async () => {
      const s = fixture('awaiting_context');

      s.records().push({
        ...s.records()[0],
        id: 'previous',
        taskId: 'original-task',
        taskRevision: 1,
        runId: 'prior-run',
        status: 'dispatched'
      });
      const priorRun = { ...s.run, id: 'prior-run' };

      s.runs.getRun.withArgs('prior-run', 'owner').resolves(priorRun);
      s.intent.resolve.resolves({ action, taskId: 'original-task' });
      s.runs.cancelRun.onFirstCall().rejects(new Error('Process stopped before cancel acknowledgment'));
      s.runs.cancelRun.onSecondCall().callsFake(async () => {
        priorRun.status = 'cancelled';

        return { runId: priorRun.id, status: 'cancelled' };
      });

      await reviewActive(s);
      assert(s.logger.error.called, 'The active review records the simulated process failure');
      s.session.status = 'closed';
      assert.equal(s.records()[0].transition?.action, action);
      assert.equal(s.records()[1].status, 'superseded');

      await s.coordinator.recover(s.session);

      sinon.assert.calledOnce(s.intent.resolve);
      assert.equal(s.records()[0].taskId, 'original-task');

      if (action === 'correct') {
        assert.equal(s.records()[0].taskRevision, 2);
        assert.deepEqual(s.records()[0].reconcilesRunIds, ['prior-run']);
        sinon.assert.calledOnce(s.dispatches.dispatch);
      } else {
        assert.equal(s.records()[0].status, 'completed');
        assert.equal(s.records()[0].runId, 'prior-run');
        sinon.assert.notCalled(s.dispatches.dispatch);
      }
    });

  for (const scenario of [
    { name: 'credits 300 ms of persistence', age: 300, stale: false, wait: 100 },
    {
      name: 'does not add another settling delay after slow persistence',
      age: 700,
      stale: false,
      wait: 0
    },
    { name: 'does not credit a superseded persisted revision', age: 700, stale: true, wait: 400 }
  ]) {
    it(scenario.name, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('dispatched');

      Object.assign(s.session, { status: 'active', epoch: 1 });
      const entry: VoiceTranscriptEntry = {
        id: 'entry',
        messageId: 'input',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        speaker: 'user',
        text: 'I approve',
        startMs: 0,
        endMs: 100,
        revision: 1,
        partial: true
      };
      let entries: VoiceTranscriptEntry[] = [];
      const session = {
        identity: s.session,
        get contextRevision() {
          return s.session.contextRevision;
        },
        entries: () => entries,
        context() { },
        emit() { }
      };

      persistTranscript(s, entry);
      await s.coordinator.attach(session);
      await clock.tickAsync(401);
      sinon.assert.notCalled(s.intent.resolve);
      entries = [entry];
      s.session.contextRevision++;
      persistTranscript(s, entry);
      const receivedAtMonotonic = performance.now();

      await clock.tickAsync(scenario.age);
      s.intent.resolve.resetHistory();

      await s.coordinator.contextChanged(session, {
        revision: s.session.contextRevision - (scenario.stale ? 1 : 0),
        receivedAtMonotonic
      });

      if (scenario.wait > 0) {
        await clock.tickAsync(scenario.wait - 1);
        sinon.assert.notCalled(s.intent.resolve);
      }

      await clock.tickAsync(1);
      sinon.assert.calledOnce(s.intent.resolve);
      s.coordinator.detach(session);
    });
  }

  for (const { scenario, mode, epoch, delayedNotification } of [
    { scenario: 'the combined client decision', mode: 'client', epoch: 1, delayedNotification: false },
    { scenario: 'the combined Responses decision', mode: 'responses', epoch: 1, delayedNotification: false },
    { scenario: 'ordinary Responses intake after reconnect', mode: 'responses', epoch: 2, delayedNotification: false },
    { scenario: 'ordinary Responses intake before the input notification', mode: 'responses', epoch: 2, delayedNotification: true }
  ] as const) {
    it(`refreshes ${scenario} when the caller adds a separate modifier caption`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');
      s.records().splice(0);
      Object.assign(s.session, { status: 'active', epoch, delegationMode: mode });
      const first: VoiceTranscriptEntry = { id: 'first', messageId: 'input', sessionId: 'session', epoch,
        index: 0, speaker: 'user', text: 'Two tacos.', startMs: 0, endMs: 300, revision: 1, partial: false };
      const entries = [first];
      const session = { identity: s.session, get contextRevision() { return s.session.contextRevision; },
        entries: () => entries, context() { }, emit() { } };
      persistTranscript(s, first);
      let finishReview!: () => void;
      s.intent.resolve.onFirstCall().callsFake((_session, _tasks, _text, _visual, _typed, signal) =>
        new Promise((resolve, reject) => {
          finishReview = () => resolve({ action: 'none' });
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }));
      s.intent.resolve.onSecondCall().resolves({ action: 'none' });
      await s.coordinator.attach(session);
      await clock.tickAsync(401);
      await s.coordinator.created(session, mode === 'responses' ? 'responses:order' : 'provider-order', 300);
      await clock.tickAsync(401);
      const call = s.intent.resolve.firstCall;
      assert.equal(!!call.args[6]?.firstHandoff, epoch === 1);
      const signal = call.args[5]!;
      entries.push({ ...first, id: 'ack', index: 1, speaker: 'assistant', text: 'One moment.' });
      s.session.contextRevision++;
      await s.coordinator.contextChanged(session);
      assert.equal(signal.aborted, false);

      const modifier = { ...first, id: 'modifier', messageId: 'modifier', index: 2, text: 'One without cheese.' };
      entries.push(modifier);
      persistTranscript(s, modifier);
      s.session.contextRevision++;
      if (delayedNotification) {
        finishReview();
      } else {
        await s.coordinator.contextChanged(session, {
          revision: session.contextRevision, receivedAtMonotonic: performance.now() - 300
        });
        assert.equal(signal.aborted, true);
        await clock.tickAsync(101);
        sinon.assert.calledTwice(s.intent.resolve);
      }
      await clock.tickAsync(2000);
      assert.equal(s.intent.resolve.secondCall.args[2], first.text + '\n' + modifier.text);
      sinon.assert.notCalled(s.dispatches.dispatch);
      s.coordinator.detach(session);
    });
  }

  for (const [mode, duplicate] of [['client', false], ['responses', false], ['client', true]] as const) {
    it(`retries the corrected caption on the same ${mode} task${duplicate ? ' with two overlapping handoffs' : ''}`, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');
      s.records().splice(0);
      Object.assign(s.session, { status: 'active', epoch: 1, delegationMode: mode });
      const entry: VoiceTranscriptEntry = { id: 'entry', messageId: 'input', sessionId: 'session', epoch: 1,
        index: 0, speaker: 'user', text: 'Look up Detroit', startMs: 0, endMs: 200, revision: 1, partial: true };
      const session = { identity: s.session, get contextRevision() { return s.session.contextRevision; },
        entries: () => [entry], context() { }, emit() { } };
      persistTranscript(s, entry);
      s.intent.resolve.onFirstCall().callsFake((_session, _tasks, _text, _visual, _typed, signal) =>
        new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })));
      s.intent.resolve.onSecondCall().resolves({ action: 'none' });
      await s.coordinator.attach(session);
      await clock.tickAsync(401);
      await s.coordinator.created(session, mode === 'responses' ? 'responses:lookup' : 'item-lookup', 150);
      if (duplicate) {
        await clock.tickAsync(1);
        await s.coordinator.created(session, 'second-handoff', 200);
        s.records().reverse(); // The repository does not promise insertion order.
      }
      await clock.tickAsync(401);
      sinon.assert.calledOnce(s.intent.resolve);
      const signal = s.intent.resolve.firstCall.args[5]!;
      s.session.contextRevision++;
      await s.coordinator.contextChanged(session);
      assert.equal(signal.aborted, false, 'Unchanged words still support the same decision');
      entry.text += ', actually Monroe.';
      entry.endMs += 120;
      entry.revision++;
      s.session.contextRevision++;
      persistTranscript(s, entry);
      await s.coordinator.contextChanged(session);
      assert.equal(signal.aborted, true);
      await clock.tickAsync(2000);
      const firstRun = s.intent.resolve.firstCall.args[6]?.firstHandoff?.runId;
      assert(firstRun);
      assert.equal(s.intent.resolve.secondCall.args[2], entry.text);
      assert.equal(s.intent.resolve.secondCall.args[6]?.firstHandoff?.runId, firstRun);
      assert.equal(s.records().length, duplicate ? 2 : 1);
      sinon.assert.notCalled(s.dispatches.dispatch);
      s.coordinator.detach(session);
    });
  }

  for (const scenario of [
    { name: 'reviews an already settled caption immediately at handoff', age: 900, changed: false, remaining: 0 },
    { name: 'waits out the remaining caption settle time at handoff', age: 300, changed: false, remaining: 100 },
    { name: 'waits the full interval when the handoff sees a changed revision', age: 900, changed: true, remaining: 400 }
  ]) {
    it(scenario.name, async () => {
      const clock = sandbox.useFakeTimers();
      const s = fixture('completed');
      s.records().splice(0);
      Object.assign(s.session, { status: 'active', epoch: 1 });
      const entry: VoiceTranscriptEntry = { id: 'entry', messageId: 'input', sessionId: 'session', epoch: 1,
        index: 0, speaker: 'user', text: 'Look up Detroit.', startMs: 0, endMs: 80, revision: 1, partial: true };
      const session = { identity: s.session, get contextRevision() { return s.session.contextRevision; },
        entries: () => [entry], context() { }, emit() { } };
      persistTranscript(s, entry);
      await s.coordinator.attach(session);
      await clock.tickAsync(401);
      await s.coordinator.contextChanged(session, { revision: session.contextRevision, receivedAtMonotonic: performance.now() });
      await clock.tickAsync(scenario.age);
      s.intent.resolve.resetHistory();

      if (scenario.changed) s.session.contextRevision++;
      await s.coordinator.created(session, 'real-handoff', scenario.age);
      if (scenario.remaining > 0) {
        await clock.tickAsync(scenario.remaining - 1);
        sinon.assert.notCalled(s.intent.resolve);
      }

      await clock.tickAsync(1);
      sinon.assert.calledOnce(s.intent.resolve);
      s.coordinator.detach(session);
    });
  }

  it('re-prepares a typed clarification after task completion without repeating execution or result delivery', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture('dispatched');

    Object.assign(s.session, { status: 'active', epoch: 1 });
    Object.assign(s.records()[0], { runAdmitted: true, taskRevision: 1 });
    s.run.statusDetail = undefined;
    s.runs.resolveRunEventForDelivery.callsFake(async event => event);
    s.runs.getRun.callsFake(async id => id === s.run.id ? structuredClone(s.run) : null);

    const input = {
      id: 'typed-followup',
      conversationId: 'conversation',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Read the exact result of the task already underway.' }]
    };

    s.messages.getMessage.withArgs(input.id).resolves(input);
    s.messages.getMessage.withArgs('result').resolves({
      id: 'result',
      conversationId: 'conversation',
      role: 'assistant',
      content: [{ type: 'text', text: 'The exact harmless result is LANTERN-926 and ORCHID-417.' }]
    });

    let finish!: (intent: VoiceTaskIntent) => void;

    s.intent.resolve.onFirstCall().callsFake(async (_session, tasks) => {
      assert.equal(tasks.find(task => task.run?.id === s.run.id)?.run?.status, 'running');

      return new Promise<VoiceTaskIntent>(resolve => {
        finish = resolve;
      });
    });
    s.intent.resolve.onSecondCall().callsFake(async (_session, tasks) => {
      const completed = tasks.find(task => task.run?.id === s.run.id)!;

      assert.equal(completed.run?.status, 'completed');
      assert.equal(completed.result, 'The exact harmless result is LANTERN-926 and ORCHID-417.');

      return { action: 'none', spokenReply: completed.result };
    });

    const context = sandbox.spy();
    const session = {
      identity: s.session,
      get contextRevision() {
        return s.session.contextRevision;
      },
      entries: () => [],
      context,
      emit: sandbox.spy()
    };

    await s.coordinator.attach(session);
    await s.coordinator.typedInput(session, input, 'typed-command');
    await clock.tickAsync(400);

    sinon.assert.calledOnce(s.intent.resolve);

    Object.assign(s.run, { status: 'completed', resultMessageId: 'result' });

    const listener = s.events.subscribe.firstCall.args[1];
    const completedEvent = {
      id: 'completed-event',
      runId: s.run.id,
      type: 'run.completed',
      sequence: 1,
      payload: {},
      createdAt: new Date()
    };

    listener(completedEvent);
    await clock.tickAsync(0);

    const resultNotice = context.getCalls().find(call => call.args[4] === 'task_result')!;

    assert(resultNotice);
    await s.coordinator.acknowledged(session, resultNotice.args[3]);
    finish({ action: 'clarify', clarification: 'I do not have those results. Please send them.' });
    await clock.tickAsync(1000);

    sinon.assert.calledTwice(s.intent.resolve);
    sinon.assert.notCalled(s.dispatches.dispatch);
    sinon.assert.notCalled(s.runs.resumeVoiceTask);
    assert.equal(context.getCalls().filter(call => call.args[4] === 'task_result').length, 1);

    assert(!context.getCalls().some(call => String(call.args[1]).includes('I do not have those results')));

    const followup = s.records().find(record => record.triggerMessageId === input.id)!;

    assert.equal(followup.status, 'completed');
    assert.equal(followup.intakeReview?.action, 'none');
    assert.equal(followup.intakeClarification, undefined);

    const refreshes = s.logger.info.getCalls().filter(call => call.args[0] === 'Voice clarification review refreshed');

    assert.equal(refreshes.length, 1);
    assert.deepEqual(refreshes[0].args[1], {
      sessionId: 'session',
      reviewId: followup.id,
      runId: s.run.id,
      capturedStatus: 'running',
      currentStatus: 'completed',
      resultAvailableChanged: true
    });
    assert.equal(s.records().filter(record => record.runAdmitted === true).length, 1);

    listener(completedEvent);
    await clock.tickAsync(0);

    assert.equal(context.getCalls().filter(call => call.args[4] === 'task_result').length, 1);

    s.coordinator.detach(session);
  });

});
