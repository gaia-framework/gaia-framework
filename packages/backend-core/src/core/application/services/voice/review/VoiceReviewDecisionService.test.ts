import assert from 'node:assert/strict';
import sinon from 'sinon';
import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { VoiceReviewDecisionService, type VoiceReviewDecisionActions, type VoiceReviewDecisionContext } from './VoiceReviewDecisionService.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import { VoiceTaskApprovalTargets, type VoiceChildPendingApproval } from '../tasks/VoiceTaskApprovalTargets.js';

describe('Voice review decision ordering', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const controller = new AbortController();
    const session: VoiceDelegationSession = {
      identity: {
        sessionId: 'session',
        userId: 'owner',
        conversationId: 'conversation',
        epoch: 1,
        generation: 1,
      },
      contextRevision: 3,
      entries: () => [],
      context: sandbox.stub(),
      emit: sandbox.stub()
    };
    const context: VoiceReviewDecisionContext = {
      review: {
        liveSession: session,
        session,
        revision: 3,
        capturedEntries: [],
        trigger: {
          id: 'input',
          conversationId: 'conversation',
          role: 'user',
          content: [{ type: 'text', text: 'Calculate 12 times 9' }]
        },
        records: [],
        taskRecords: [],
        tasks: [],
        input: 'Calculate 12 times 9',
        record: {
          id: 'review',
          sessionId: 'session',
          epoch: 1,
          providerDelegationId: 'provider',
          offsetMs: 0,
          contextRevision: 3,
          runId: 'reserved',
          status: 'awaiting_context',
          resultDelivered: false,
          reviewScope: 'delegated_request'
        }
      },
      intent: { action: 'new', resolvedInstruction: 'Calculate 12 times 9' },
      audit: {
        at: 1,
        messageId: 'input',
        contextRevision: 3,
        action: 'new',
        classifiedAction: 'new',
        reason: 'classified',
        preparationMs: 1,
        modelMs: 1,
        elapsedMs: 2
      },
      timing: { started: performance.now(), preparationMs: 1, modelStarted: performance.now() },
      recovering: false,
      reviewOnly: false,
      signal: controller.signal
    };
    const actions = {
      isCurrent: (): boolean => true,
      releaseReviewHolds: sandbox.stub().resolves(),
      present: sandbox.stub().resolves(),
      finishTransition: sandbox.stub().resolves(),
      dispatch: sandbox.stub().resolves()
    } satisfies VoiceReviewDecisionActions;

    repository.updateDelegation.resolves();
    repository.applyRequestReview.resolves();
    repository.advanceDelegationReview.resolves();
    text.truncate.callsFake(value => value);

    return {
      service: new VoiceReviewDecisionService(repository, runs, text, logger),
      repository,
      runs,
      context,
      actions,
      controller,
      logger
    };
  }

  for (const variant of ['exact', 'further work', 'prior multi-step', 'invalid arguments', 'partial task', 'multiple calls', 'second correction'] as const)
    it('stages the correction without authorizing its execution: ' + variant, async () => {
      const f = fixture();
      sandbox.stub(process, 'env').value({ ...process.env, GAIA_LATENCY_DIAGNOSTICS: 'true' });
      const review = f.context.review;
      review.record.reviewScope = 'existing_work';
      review.taskRecords = [{ ...review.record, id: 'prior', runId: 'prior-run', taskId: 'task', taskRevision: 1,
        firstToolProposal: variant === 'second correction' ? undefined : { runId: 'prior-run', name: 'calculator', schemaHash: 'schema',
          contextRevision: 1, sourceHash: 'source', messageId: 'old-message', contextHash: 'context', arguments: '{}',
          receiptAnswersRequest: variant === 'prior multi-step' ? undefined : true },
        correctedToolAnswer: variant === 'second correction' ? { runId: 'prior-run', name: 'calculator',
          schemaHash: 'schema', sourceHash: 'source', argumentsHash: 'prior-args' } : undefined }];
      const gatedCall = { toolArgumentsHash: 'prior-args', providerCallId: variant === 'second correction' ? 'provider-call' : 'call_prior-run', toolName: 'calculator', summary: 'Multiply' };
      review.tasks = [{ taskId: 'task', taskRevision: 1, run: null, input: variant === 'partial task' ? 'x'.repeat(501) : 'Multiply 12 by 9',
        pendingApproval: { approvalRequestId: 'old-offer', checkpointId: 'old-checkpoint', summary: 'Multiply', status: 'pending',
          createdAt: '', gatedToolCalls: variant === 'multiple calls' ? [gatedCall, gatedCall] : [gatedCall] } }];
      f.context.intent = { action: 'correct', taskId: 'task', baseTaskRevision: 1,
        resolvedInstruction: variant === 'further work' ? 'Multiply 12 by 8 and explain why.' : 'Multiply 12 by 8.',
        correctedReceiptArguments: variant === 'further work' ? undefined : variant === 'invalid arguments' ? '[]' : '{"left":12,"right":8}' };

      await f.service.apply(f.context, f.actions);

      flushLatencyDiagnostics();
      const reasons = {
        exact: 'eligible', 'second correction': 'eligible', 'further work': 'revised_arguments_absent',
        'prior multi-step': 'prior_receipt_ineligible', 'invalid arguments': 'invalid_revised_arguments',
        'partial task': 'incomplete_task_context', 'multiple calls': 'not_one_unexecuted_call'
      };
      sinon.assert.calledWithMatch(f.logger.info, 'Latency observation', {
        stage: 'voice.corrected_result.review', runId: review.record.runId, reason: reasons[variant]
      });
      assert.equal(review.record.transition?.action, 'correct');
      assert.equal(review.record.approvalDecision, undefined);
      assert.equal(review.record.firstToolProposal, undefined);
      assert.equal(review.record.correctedToolAnswer?.name, variant === 'exact' || variant === 'second correction' ? 'calculator' : undefined);
      sinon.assert.calledOnce(f.actions.finishTransition);
    });

  for (const status of ['completed', 'failed', 'cancelled', 'queued', 'running'] as const)
    it(`rechecks a captured running task before describing a failed review as paused (${status})`, async () => {
      const f = fixture();

      f.context.review.record.reviewScope = 'existing_work';
      const run = {
        id: 'run',
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'input',
        status: 'running' as const,
        engineType: 'native' as const,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      f.context.review.tasks = [{ taskId: 'task', taskRevision: 1, run, input: 'Calculate 37 times 84' }];
      f.runs.getRun.resolves({ ...run, status });
      f.repository.setTaskHold.resolves();

      await f.service.failed(f.context, new Error('review deadline'));

      sinon.assert.calledOnceWithExactly(f.runs.getRun, 'run', 'owner');
      const notice = (f.context.review.session.context as sinon.SinonStub).lastCall.args[1];

      if (status === 'running' || status === 'queued') {
        sinon.assert.calledOnce(f.repository.setTaskHold);
        assert.match(notice, /remains paused/);
      } else {
        sinon.assert.notCalled(f.repository.setTaskHold);
        assert.doesNotMatch(notice, /paused/);
      }

      sinon.assert.notCalled(f.actions.dispatch);
    });

  it('does not hold or announce work when ownership is lost while refreshing the Run', async () => {
    const f = fixture();

    f.context.review.record.reviewScope = 'existing_work';
    const run = {
      id: 'run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running' as const,
      engineType: 'native' as const,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    f.context.review.tasks = [{ taskId: 'task', taskRevision: 1, run, input: 'Calculate 37 times 84' }];
    f.runs.getRun.callsFake(async () => {
      f.controller.abort();

      return run;
    });

    await f.service.failed(f.context, new Error('review deadline'));

    sinon.assert.notCalled(f.repository.setTaskHold);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
  });

  it('returns review-again without applying an aborted decision', async () => {
    const f = fixture();

    f.controller.abort();

    assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
    sinon.assert.notCalled(f.repository.applyRequestReview);
    sinon.assert.notCalled(f.actions.dispatch);
    assert.equal(f.context.review.record.status, 'awaiting_context');
  });

  it('awaits the accepted request commit and review cursor before dispatching', async () => {
    const f = fixture();
    let commit!: () => void;

    f.repository.applyRequestReviewAndAdvance.callsFake(() => new Promise<void>(resolve => {
      commit = resolve;
    }));
    const applying = f.service.apply(f.context, f.actions);

    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(f.repository.applyRequestReviewAndAdvance);
    sinon.assert.notCalled(f.actions.dispatch);

    commit();
    await applying;

    sinon.assert.callOrder(f.repository.applyRequestReviewAndAdvance, f.actions.dispatch);
    assert.equal(f.repository.applyRequestReviewAndAdvance.firstCall.args[3], f.context.review.revision);
    sinon.assert.notCalled(f.repository.advanceDelegationReview);
    assert.equal(f.actions.dispatch.firstCall.args[0].status, 'claimed');
  });

  it('advances the reviewed revision before dispatch with an older voice repository', async () => {
    const f = fixture();
    Object.defineProperty(f.repository, 'applyRequestReviewAndAdvance', { value: undefined });

    await f.service.apply(f.context, f.actions);

    sinon.assert.callOrder(f.repository.applyRequestReview, f.repository.advanceDelegationReview, f.actions.dispatch);
    assert.equal(f.repository.advanceDelegationReview.firstCall.args[1], f.context.review.revision);
  });

  function selectionFixture() {
    const f = fixture();
    const parent = {
      ...f.context.review.record,
      id: 'parent',
      taskId: 'task',
      taskRevision: 2,
      runId: 'parent-run',
      status: 'dispatched' as const,
      runAdmitted: true
    };

    f.context.review.taskRecords = [parent];
    const holds = [{ id: 'independent-hold', evidenceId: 'earlier', question: 'Which inputs?' }];
    const children: VoiceChildPendingApproval[] = ['alpha', 'beta'].map(id => ({
      target: {
        runId: id,
        parentRunId: 'parent-run',
        rootRunId: 'parent-run',
        subagentId: id,
        conversationId: id,
        admissionSequence: 1
      },
      workerName: id,
      approval: {
        approvalRequestId: id,
        checkpointId: id,
        status: 'pending',
        summary: 'Multiply',
        createdAt: '',
        gatedToolCalls: [
          { providerCallId: id, toolName: 'calculator', toolArgumentsHash: id, summary: 'Multiply' }
        ]
      }
    }));

    f.context.review.tasks = [{
      taskId: 'task',
      taskRevision: 2,
      run: null,
      input: 'Delegate calculations',
      holds,
      childPendingApprovals: children
    }];
    f.context.intent = {
      action: 'clarify',
      taskId: 'task',
      baseTaskRevision: 2,
      clarificationKind: 'approval_selection',
      reason: 'ambiguous_approval_target',
      clarification: 'Which child action do you mean, Alpha or Beta?'
    };
    f.context.audit = {
      ...f.context.audit,
      action: 'clarify',
      classifiedAction: 'clarify',
      reason: 'ambiguous_approval_target',
      clarificationKind: 'approval_selection'
    };
    f.repository.delegations.callsFake(async () => [structuredClone(parent)]);
    f.runs.getPendingRunApproval.resolves(null);
    const currentParent = sandbox.stub(VoiceTaskApprovalTargets.prototype, 'currentParent').resolves(true);
    const freshChildren = structuredClone(children);
    const currentChildren = sandbox.stub(VoiceTaskApprovalTargets.prototype, 'children').resolves({ approvals: freshChildren, omitted: false });

    return { ...f, parent, holds, currentParent, currentChildren, freshChildren };
  }

  it('asks a selection question without holding, releasing, resuming or deciding any accepted work', async () => {
    const f = selectionFixture();

    assert.equal(await f.service.apply(f.context, f.actions), 'handled');
    assert.equal(f.context.review.record.status, 'completed');
    assert.equal(f.context.review.record.approvalDecision, undefined);
    assert.equal(f.context.review.record.runId, 'reserved');
    assert.deepEqual(f.context.review.tasks[0].holds, f.holds);
    sinon.assert.notCalled(f.repository.setTaskHold);
    sinon.assert.notCalled(f.actions.releaseReviewHolds);
    sinon.assert.notCalled(f.runs.resumeVoiceTask);
    sinon.assert.notCalled(f.runs.approveRunApproval);
    sinon.assert.notCalled(f.runs.rejectRunApproval);
    sinon.assert.notCalled(f.repository.claimChildApprovalDecision);
    sinon.assert.notCalled(f.actions.dispatch);
    sinon.assert.notCalled(f.actions.finishTransition);
    sinon.assert.calledOnce(f.context.review.session.context as sinon.SinonStub);
    assert.equal((f.context.review.session.context as sinon.SinonStub).firstCall.args[1], f.context.intent.clarification);
  });

  for (const change of ['parent', 'request', 'checkpoint', 'arguments', 'assignment', 'new-candidate', 'omitted'] as const)
    it(`rechecks selection authority changed while interpretation awaited (${change}) before any write or question`, async () => {
      const f = selectionFixture();

      if (change === 'parent') f.currentParent.resolves(false);

      if (change === 'request') f.freshChildren[0].approval.status = 'approved';

      if (change === 'checkpoint') f.freshChildren[0].approval.checkpointId = 'replacement';

      if (change === 'arguments') f.freshChildren[0].approval.gatedToolCalls[0].toolArgumentsHash = 'replacement';

      if (change === 'assignment') f.freshChildren[0].target.admissionSequence++;

      if (change === 'new-candidate') f.freshChildren.push({ ...f.freshChildren[0], approval: { ...f.freshChildren[0].approval, approvalRequestId: 'third' } });

      if (change === 'omitted') f.currentChildren.resolves({ approvals: f.freshChildren, omitted: true });

      assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
      assert.equal(f.context.review.record.intakeReview, undefined);
      sinon.assert.notCalled(f.repository.updateDelegation);
      sinon.assert.notCalled(f.repository.setTaskHold);
      sinon.assert.notCalled(f.actions.releaseReviewHolds);
      sinon.assert.notCalled(f.runs.approveRunApproval);
      sinon.assert.notCalled(f.runs.rejectRunApproval);
      sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
    });

  it('never dispatches or announces an accepted request when its durable commit fails', async () => {
    const f = fixture();

    f.repository.applyRequestReviewAndAdvance.rejects(new Error('storage unavailable'));

    await assert.rejects(f.service.apply(f.context, f.actions), /storage unavailable/);
    sinon.assert.notCalled(f.actions.dispatch);
    sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
  });

  function capturedRun(status: Run['status'] = 'running'): Run {
    return {
      id: 'run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'earlier-input',
      status,
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };
  }

  function clarificationFixture(run = capturedRun()) {
    const f = fixture();

    f.context.intent = { action: 'clarify', clarification: 'I do not have that result. Please supply it.' };
    f.context.review.tasks = [{
      taskId: 'task',
      taskRevision: 1,
      run,
      input: 'Earlier accepted task'
    }];

    return f;
  }

  for (const status of ['completed', 'failed', 'cancelled', 'running'] as const)
    it('retains unadmitted clarification evidence when a captured task gains an outcome (' + status + ')', async () => {
      const f = clarificationFixture();

      f.runs.getRun.resolves({
        ...capturedRun(),
        status,
        resultMessageId: 'fresh-result'
      });

      const original = structuredClone(f.context.review.record);

      assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
      assert.deepEqual(f.context.review.record, original);
      sinon.assert.calledOnceWithExactly(f.runs.getRun, 'run', 'owner');
      sinon.assert.calledOnceWithExactly(f.logger.info, 'Voice clarification review refreshed', {
        sessionId: 'session',
        reviewId: 'review',
        runId: 'run',
        capturedStatus: 'running',
        currentStatus: status,
        resultAvailableChanged: true
      });

      assert(!JSON.stringify(f.logger.info.args).includes('Please supply it'));

      sinon.assert.notCalled(f.repository.updateDelegation);
      sinon.assert.notCalled(f.repository.advanceDelegationReview);
      sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
      sinon.assert.notCalled(f.actions.dispatch);
    });

  it('refreshes terminal task status without claiming a result appeared', async () => {
    const f = clarificationFixture();

    f.runs.getRun.resolves({
      ...capturedRun(),
      status: 'failed'
    });

    assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
    sinon.assert.calledOnceWithExactly(f.logger.info, 'Voice clarification review refreshed', {
      sessionId: 'session',
      reviewId: 'review',
      runId: 'run',
      capturedStatus: 'running',
      currentStatus: 'failed',
      resultAvailableChanged: false
    });
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
  });

  for (const status of ['queued', 'running', 'completed'] as const)
    it('does not refresh unchanged tasks or tasks already terminal at capture (' + status + ')', async () => {
      const run = capturedRun(status);
      const f = clarificationFixture(run);

      f.context.review.tasks.push({
        taskId: 'same-run-alias',
        taskRevision: 1,
        run,
        input: 'Same captured Run'
      });
      f.runs.getRun.resolves(run);

      assert.equal(await f.service.apply(f.context, f.actions), 'handled');

      if (status === 'completed')
        sinon.assert.notCalled(f.runs.getRun);
      else sinon.assert.calledOnceWithExactly(f.runs.getRun, 'run', 'owner');

      sinon.assert.calledOnce(f.repository.updateDelegation);
      sinon.assert.calledOnce(f.context.review.session.context as sinon.SinonStub);
      sinon.assert.notCalled(f.actions.dispatch);
      sinon.assert.notCalled(f.logger.info);
    });

  for (const scope of ['new', 'none', 'approval_readback', 'admitted', 'hold', 'addressed', 'targeted', 'existing_work'] as const)
    it('leaves action and targeted clarification authorities unchanged (' + scope + ')', async () => {
      const f = clarificationFixture();

      if (scope === 'new' || scope === 'none')
        f.context.intent.action = scope;

      if (scope === 'approval_readback')
        f.context.intent.clarificationKind = 'approval_readback';

      if (scope === 'admitted')
        f.context.review.record.runAdmitted = true;

      if (scope === 'hold')
        f.context.review.record.clarificationTarget = { taskId: 'task', holdId: 'hold' };

      if (scope === 'addressed')
        f.context.review.record.requestAnswerTarget = {
          requestId: 'request',
          expectedRevision: 1,
          questionId: 'question'
        };

      if (scope === 'targeted')
        f.context.intent.taskId = 'task';

      if (scope === 'existing_work')
        f.context.review.record.reviewScope = 'existing_work';
      // The existing action-specific application paths own these decisions.
      sandbox.stub(f.service as any, 'applyIntake').resolves(true);

      assert.equal(await f.service.apply(f.context, f.actions), 'handled');
      sinon.assert.notCalled(f.runs.getRun);
    });

  for (const authority of ['missing', 'other_run', 'other_user', 'other_conversation'] as const)
    it('does not commit clarification when captured task authority is unavailable (' + authority + ')', async () => {
      const f = clarificationFixture();
      const run = capturedRun();

      f.runs.getRun.resolves(authority === 'missing' ? null : {
        ...run,
        ...(authority === 'other_run' ? { id: 'different' } : {}),
        ...(authority === 'other_user' ? { userId: 'different' } : {}),
        ...(authority === 'other_conversation' ? { conversationId: 'different' } : {})
      });

      assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
      assert.equal(f.context.review.record.intakeReview, undefined);
      sinon.assert.notCalled(f.repository.updateDelegation);
      sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
    });

  for (const change of ['aborted', 'disconnected', 'revision'] as const)
    it('does not consume or announce clarification when currentness changes during refresh (' + change + ')', async () => {
      const f = clarificationFixture();
      let connected = true;

      f.actions.isCurrent = () => connected;
      f.runs.getRun.callsFake(async () => {
        if (change === 'aborted')
          f.controller.abort();

        if (change === 'disconnected')
          connected = false;

        if (change === 'revision')
          Object.assign(f.context.review.liveSession, { contextRevision: 4 });

        return capturedRun();
      });

      assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
      assert.equal(f.context.review.record.intakeReview, undefined);
      sinon.assert.notCalled(f.repository.updateDelegation);
      sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
    });

  it('checks currentness immediately before committing unchanged-task clarification', async () => {
    const f = clarificationFixture();

    f.runs.getRun.resolves(capturedRun());

    let checks = 0;

    f.actions.isCurrent = () => ++checks < 3;

    assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
    sinon.assert.calledOnce(f.runs.getRun);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
  });

  it('retains a clarification when currentness is lost even without unsettled tasks', async () => {
    const f = clarificationFixture(capturedRun('completed'));

    f.actions.isCurrent = () => false;

    assert.equal(await f.service.apply(f.context, f.actions), 'review_again');
    sinon.assert.notCalled(f.runs.getRun);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.context.review.session.context as sinon.SinonStub);
  });

});
