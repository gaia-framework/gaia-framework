import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTaskApprovalService } from './VoiceTaskApprovalService.js';
import { VoiceTaskApprovalTargets, type VoiceChildPendingApproval } from './VoiceTaskApprovalTargets.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import type { VoiceDelegationRecord, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { PendingRunApproval } from '../../../../domain/models/runs/RunApproval.js';

describe('Explicit voice approval authority', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  async function fixture(proposal: Partial<VoiceDelegationRecord> = {}) {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);

    text.truncate.callsFake(value => value);
    const identity: VoiceSessionRecord = {
      sessionId: 'session',
      conversationId: 'conversation',
      userId: 'owner',
      epoch: 1,
      generation: 1,
      ownerId: 'api',
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      status: 'active',
      contextRevision: 4,
      recordingStatus: 'off',
      usageComplete: false,
      startedAt: 1,
      updatedAt: 2,
      leaseExpiresAt: 99
    };
    const session = {
      identity,
      get contextRevision() {
        return identity.contextRevision;
      },
      entries: () => [],
      context: sandbox.spy(),
      emit() { }
    };
    const target: VoiceDelegationRecord = {
      id: 'task',
      taskId: 'task',
      sessionId: 'session',
      epoch: 1,
      providerDelegationId: 'provider',
      offsetMs: 0,
      contextRevision: 4,
      runId: 'run',
      status: 'dispatched',
      resultDelivered: false,
      ...proposal
    };
    const decision: VoiceDelegationRecord = {
      ...target,
      id: 'decision',
      taskId: 'decision',
      runId: 'reserved',
      runAdmitted: false,
      status: 'awaiting_context',
      resolvedInput: { messageId: 'fresh-user-message', contextRevision: 5 }
    };
    const approval: PendingRunApproval = {
      approvalRequestId: 'approval',
      checkpointId: 'checkpoint',
      status: 'pending',
      createdAt: new Date().toISOString(),
      summary: 'Multiply 37 by 64',
      gatedToolCalls: [
        {
          toolName: 'calculator',
          providerCallId: 'tool-call',
          toolArgumentsHash: 'immutable-hash',
          summary: 'Multiply 37 by 64',
          requestedPayloadPreview: { left: 37, right: 64 }
        }
      ]
    };
    let records = [target, decision];

    repository.find.callsFake(async () => identity);
    repository.delegations.callsFake(async () => structuredClone(records));
    repository.updateDelegation.callsFake(async (_identity, record) => {
      record.revision = (record.revision ?? 0) + 1;
      records = records.map(item => item.id === record.id ? structuredClone(record) : item);
    });
    repository.claimApprovalOffer.callsFake(async (_identity, record, offer) => {
      const current = records.find(item => item.id === record.id)!;

      if (current.approvalOffer?.fingerprint === offer.fingerprint && current.approvalOffer.epoch === offer.epoch)
        return false;

      current.approvalOffer = structuredClone(offer);

      return true;
    });
    runs.getPendingRunApproval.callsFake(async () => structuredClone(approval));
    const service = new VoiceTaskApprovalService(repository, runs, text);

    await service.offer(session, target);

    Object.assign(target, structuredClone(records.find(item => item.id === target.id)));
    target.approvalOffer!.accepted = true;

    await repository.updateDelegation(identity, target);

    identity.contextRevision = 5;

    return {
      repository,
      runs,
      text,
      identity,
      session,
      target,
      decision,
      approval,
      service,
      records: () => records
    };
  }

  it('uses an Activity reminder for redactions and never reads the original payload', async () => {
    const s = await fixture();
    s.approval.approvalRequestId = 'changed';
    s.approval.gatedToolCalls[0].displayArguments = {
      value: { left: 37 }, collapsed: [], redactions: [{ path: 'right', reason: 'secret_field' }]
    };
    await s.service.offer(s.session, s.target, s.approval);
    const speech = s.session.context.lastCall.args[5].speech;
    assert.match(speech, /Activity/);
    assert.doesNotMatch(speech, /37|64/);
  });

  for (const toolName of ['gmail_send', 'outlook_send', 'schedule_mail_briefing', 'track_mail_reply', 'cancel_mail_tracking']) {
    it(`requires the screen for ${toolName} even with a short preview or a prior voice offer`, async () => {
      const s = await fixture();
      s.approval.approvalRequestId = 'new-mail-request';
      s.approval.gatedToolCalls[0].toolName = toolName;
      await s.service.offer(s.session, s.target, s.approval);
      assert.match(s.session.context.lastCall.args[1], /UI review/);
      assert.match(s.session.context.lastCall.args[5].speech, /Activity/);
      await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');
      sinon.assert.notCalled(s.runs.approveRunApproval);
      assert.equal(s.records()[1].approvalReview?.reason, 'ui_review_required');
    });
  }

  it('announces exact pending arguments once and records explicit consent through normal approval audit', async () => {
    const s = await fixture();

    assert(s.session.context.firstCall.args[1].includes('37'));
    assert(s.session.context.firstCall.args[1].includes('64'));
    assert.equal(s.session.context.firstCall.args[2], null);
    assert.equal(s.session.context.firstCall.args[5].speech, 'Do you approve running calculator with left 37, right 64?');

    assert.match(s.session.context.firstCall.args[1], /no action has executed/);

    await s.service.offer(s.session, s.target);

    sinon.assert.calledOnce(s.session.context);

    const reply = await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

    assert.equal(reply.presentation, 'thinking');
    assert.match(reply.text, /approval was recorded/);
    sinon.assert.calledOnceWithExactly(s.runs.approveRunApproval, 'run', 'approval', 'owner', { source: 'realtime', clientClass: 'gpt-live-voice' });
    assert.equal(s.records()[1].approvalDecision?.state, 'confirmed');
    assert.equal(s.records()[1].approvalDecision?.messageId, 'fresh-user-message');
    assert.equal(s.records()[1].approvalReview?.reason, 'decision_recorded');
    assert.equal(s.records()[1].approvalReview?.outcome, 'confirmed');

    await s.service.decide(s.session, { ...s.decision, id: 'another' }, s.target, s.approval, 'approve');

    sinon.assert.calledOnce(s.runs.approveRunApproval);
  });

  for (const id of ['function:proposal', 'responses:proposal']) {
    it(`returns the exact approval to ${id} and audits a subsequent spoken decision`, async () => {
      const s = await fixture({ providerDelegationId: id });
      const [, text, recipient, commandId] = s.session.context.firstCall.args;

      assert.match(text, /Approval required.*37.*64/);
      assert.equal(recipient, id);
      assert.equal(commandId, s.target.approvalOffer?.commandId);
      sinon.assert.notCalled(s.runs.approveRunApproval);

      s.decision.providerDelegationId = 'gaia-context:spoken';
      await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

      sinon.assert.calledOnceWithExactly(s.runs.approveRunApproval, 'run', 'approval', 'owner', {
        source: 'realtime',
        clientClass: id === 'function:proposal' ? 'live-voice' : 'gpt-live-voice'
      });
    });
  }

  it('uses the original function for a continuation but never sends an approval to an earlier epoch', async () => {
    const s = await fixture({
      providerDelegationId: 'gaia-context:continuation',
      sourceProviderDelegationId: 'function:original'
    });

    assert.equal(s.session.context.firstCall.args[2], 'function:original');
    s.identity.epoch++;
    await s.service.offer(s.session, s.target);
    assert.equal(s.session.context.lastCall.args[2], null);
  });

  for (const variant of ['current', 'ambiguous', 'old caption', 'previous connection', 'already dispatched'] as const)
    it('binds only the consent function for an approval already under transcript review: ' + variant, async () => {
      const s = await fixture();
      s.decision.providerDelegationId = 'gaia-context:4';
      s.decision.reviewScope = 'existing_work';
      const handoff: VoiceDelegationRecord = {
        ...s.decision,
        id: 'handoff',
        providerDelegationId: 'function:response',
        reviewScope: 'delegated_request',
        contextRevision: variant === 'old caption' ? 4 : 5,
        epoch: variant === 'previous connection' ? 0 : 1,
        status: variant === 'already dispatched' ? 'dispatched' : 'awaiting_context',
        resolvedInput: undefined
      };
      s.records().push(handoff);
      if (variant === 'ambiguous')
        s.records().push({ ...handoff, id: 'other', providerDelegationId: 'function:other' });

      await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

      sinon.assert.calledOnce(s.runs.approveRunApproval);
      assert.equal(s.decision.sourceProviderDelegationId, variant === 'current' ? 'function:response' : undefined);
    });

  it('reports an independent clarification hold after recording approval without clearing it', async () => {
    const s = await fixture();

    const hold = { id: 'correction', evidenceId: 'changed-input', question: 'Which destination?' };

    s.repository.taskControl.resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 1,
      revision: 1,
      state: 'active',
      runId: 'run',
      hold,
      holds: [hold],
      reconcilesRunIds: []
    });
    const reply = await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

    assert.match(reply.text, /approval was recorded/);
    assert.equal(reply.presentation, 'commentary');
    assert.match(reply.text, /execution remains paused/);
    assert.match(reply.text, /Which destination/);
    sinon.assert.notCalled(s.repository.setTaskHold);
    sinon.assert.calledOnce(s.runs.approveRunApproval);
  });

  it('does not reuse retained consent evidence from before the current approval offer', async () => {
    const s = await fixture();

    s.decision.requestSourceResolution = {
      requestId: 'fragment',
      expectedRevision: 1,
      earliestContextRevision: 4,
      supportingEvidenceIds: ['prefix', 'decision'],
      evidence: {
        id: 'decision',
        messageId: 'fresh-user-message',
        contextRevision: 5,
        text: 'the request',
        mediaIds: []
      }
    };

    await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

    sinon.assert.notCalled(s.runs.approveRunApproval);
    assert.equal(s.decision.approvalReview?.reason, 'decision_predates_offer');
  });

  it('uses normal rejection without approving or cancelling the task', async () => {
    const s = await fixture();

    await s.service.decide(s.session, s.decision, s.target, s.approval, 'reject');

    sinon.assert.calledOnce(s.runs.rejectRunApproval);
    sinon.assert.notCalled(s.runs.approveRunApproval);
    sinon.assert.notCalled(s.runs.cancelRun);
  });

  it('keeps the original approval authority after a continuation is associated with the task', async () => {
    const s = await fixture();
    const continuation = {
      ...s.target,
      id: 'continuation',
      status: 'completed' as const,
      approvalOffer: undefined
    };

    await s.service.decide(s.session, s.decision, continuation, s.approval, 'approve');

    sinon.assert.calledOnce(s.runs.approveRunApproval);
  });

  for (const change of [
    'old-input',
    'unacknowledged',
    'new-epoch',
    'closed',
    'new-context',
    'superseded',
    'changed-arguments',
    'ui-decided',
    'too-detailed'
  ] as const) {
    it(`does not execute for ${change}`, async () => {
      const s = await fixture();
      const original = structuredClone(s.approval);

      if (change === 'old-input')
        s.decision.resolvedInput!.contextRevision = 4;

      if (change === 'unacknowledged')
        s.target.approvalOffer!.accepted = false;

      if (change === 'new-epoch')
        s.identity.epoch++;

      if (change === 'closed')
        s.identity.status = 'closed';

      if (change === 'new-context')
        s.identity.contextRevision++;

      if (change === 'superseded')
        s.target.status = 'superseded';

      if (change === 'changed-arguments')
        s.approval.gatedToolCalls[0].toolArgumentsHash = 'changed';

      if (change === 'ui-decided')
        s.approval.status = 'approved';

      if (change === 'too-detailed')
        s.target.approvalOffer!.voiceEligible = false;

      await s.repository.updateDelegation(s.identity, s.target);
      await s.service.decide(s.session, s.decision, s.target, original, 'approve');

      sinon.assert.notCalled(s.runs.approveRunApproval);

      const reasons = {
        'old-input': 'decision_predates_offer',
        unacknowledged: 'offer_not_acknowledged',
        'new-epoch': 'offer_from_previous_call',
        closed: 'session_not_current',
        'new-context': 'context_changed',
        superseded: 'missing_current_offer',
        'changed-arguments': 'request_changed',
        'ui-decided': 'request_no_longer_pending',
        'too-detailed': 'ui_review_required'
      };

      assert.equal(s.records()[1].approvalReview?.outcome, 'not_submitted');
      assert.equal(s.records()[1].approvalReview?.reason, reasons[change]);
      assert.equal(s.records()[1].approvalReview?.requestId, 'approval');
      assert.equal(s.records()[1].approvalDecision, undefined);
    });
  }

  it('persists an uncertain decision before sending and never automatically repeats it', async () => {
    const s = await fixture();

    s.runs.approveRunApproval.callsFake(async () => {
      assert.equal(s.records()[1].approvalDecision?.state, 'sent');

      throw new Error('Response lost');
    });

    assert.match((await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve')).text, /could not confirm/);
    assert.equal(s.records()[1].approvalDecision?.state, 'uncertain');
    assert.equal(s.records()[1].approvalReview?.reason, 'submission_unconfirmed');

    await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

    sinon.assert.calledOnce(s.runs.approveRunApproval);
  });

  it('does not acknowledge approval before the shared Run authority returns', async () => {
    const s = await fixture();
    let accept!: () => void;

    s.runs.approveRunApproval.returns(new Promise<void>(resolve => {
      accept = resolve;
    }));
    let reply: string | undefined;
    const decision = s.service.decide(s.session, s.decision, s.target, s.approval, 'approve').then(value => {
      reply = value.text;
    });

    await new Promise(resolve => setImmediate(resolve));

    assert.equal(reply, undefined);
    assert.equal(s.records()[1].approvalDecision?.state, 'sent');

    accept();

    await decision;

    assert.match(reply!, /approval was recorded/);
  });

  it('preserves an uncertain outcome when a racing UI decision changes the authority during submission', async () => {
    const s = await fixture();

    s.runs.approveRunApproval.callsFake(async () => {
      s.approval.status = 'rejected';

      throw new Error('Approval request no longer pending');
    });

    assert.match((await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve')).text, /could not confirm/);

    await s.service.decide(s.session, s.decision, s.target, s.approval, 'approve');

    sinon.assert.calledOnce(s.runs.approveRunApproval);
    assert.equal(s.records()[1].approvalDecision?.state, 'uncertain');
  });

  async function childFixture(proposal: Partial<VoiceDelegationRecord> = {}) {
    const s = await fixture(proposal);
    const targets = new VoiceTaskApprovalTargets(s.repository, s.runs);
    const child: VoiceChildPendingApproval = {
      target: {
        runId: 'child',
        parentRunId: 'run',
        rootRunId: 'run',
        subagentId: 'worker',
        conversationId: 'child-conversation',
        admissionSequence: 3
      },
      workerName: 'Calculator',
      approval: { ...s.approval, approvalRequestId: 'child-approval', checkpointId: 'child-checkpoint' }
    };
    const refresh = sandbox.stub(targets, 'refresh').callsFake(async () => structuredClone(child));
    const currentParent = sandbox.stub(targets, 'currentParent').resolves(true);

    s.repository.claimChildApprovalOffer.callsFake(async (_identity, parent, offer) => {
      const stored = s.records().find(item => item.id === parent.id)!;
      const previous = stored.childApprovalOffers?.[offer.requestId];

      if (previous?.fingerprint === offer.fingerprint && previous.epoch === offer.epoch && previous.generation === offer.generation) return false;

      stored.childApprovalOffers = { ...stored.childApprovalOffers, [offer.requestId]: structuredClone(offer) };

      return true;
    });
    s.repository.claimChildApprovalDecision.callsFake(async (identity, _parent, record) => {
      await s.repository.updateDelegation(identity, record);

      return true;
    });
    const service = new VoiceTaskApprovalService(s.repository, s.runs, s.text, undefined, targets);

    await service.offerChild(s.session, s.target, child);
    s.records().find(item => item.id === s.target.id)!.childApprovalOffers![child.approval.approvalRequestId].accepted = true;
    s.identity.contextRevision = 6;
    s.decision.resolvedInput = { messageId: 'fresh-user-message', contextRevision: 6 };

    return { ...s, service, child, targets, refresh, currentParent };
  }

  it('correlates child approval with the parent function and retains the exact child authority', async () => {
    const s = await childFixture({ providerDelegationId: 'function:parent' });
    const [, text, recipient, commandId] = s.session.context.lastCall.args;

    assert.match(text, /Child approval required.*Calculator/);
    assert.equal(recipient, 'function:parent');
    assert.equal(commandId, s.records()[0].childApprovalOffers?.['child-approval'].commandId);
    assert(typeof commandId === 'string' && commandId.length <= 128);
    await s.service.decideChild(s.session, s.decision, s.target, s.child, 'reject');

    const audit = s.runs.rejectRunApproval.firstCall.args[3];
    assert.equal(audit?.clientClass, 'live-voice');
    assert.equal(audit?.voiceChildAuthority?.childRunId, 'child');
    sinon.assert.notCalled(s.runs.approveRunApproval);
  });

  for (const action of ['approve', 'reject'] as const)
    it(`records exact child ${action} authority without altering the parent's own offer`, async () => {
      const s = await childFixture(), ownOffer = structuredClone(s.records()[0].approvalOffer);
      const reply = await s.service.decideChild(s.session, s.decision, s.target, s.child, action);

      assert.match(reply.text, /child request was recorded/);
      const method = action === 'approve' ? s.runs.approveRunApproval : s.runs.rejectRunApproval;

      sinon.assert.calledOnce(method);
      assert.deepEqual(method.firstCall.args.slice(0, 3), ['child', 'child-approval', 'owner']);
      assert.equal(method.firstCall.args[3]?.source, 'realtime');
      assert.equal(method.firstCall.args[3]?.voiceChildAuthority?.parentRunId, 'run');
      assert.equal(method.firstCall.args[3]?.voiceChildAuthority?.childRunId, 'child');
      sinon.assert.callOrder(s.repository.claimChildApprovalDecision, method);
      assert.deepEqual(s.records()[0].approvalOffer, ownOffer);
      assert.equal(s.records()[1].approvalDecision?.state, 'confirmed');
      assert.equal(s.records()[1].approvalReview?.runId, 'child');
    });

  for (const failure of ['unacknowledged', 'epoch', 'generation', 'old-input', 'changed-arguments', 'reassigned', 'parent-hold', 'claim-race'] as const)
    it(`declines child decisions when authority changes (${failure})`, async () => {
      const s = await childFixture(), offer = s.records()[0].childApprovalOffers!['child-approval'];

      if (failure === 'unacknowledged') offer.accepted = false;

      if (failure === 'epoch') offer.epoch--;

      if (failure === 'generation') offer.generation--;

      if (failure === 'old-input') s.decision.resolvedInput!.contextRevision = offer.contextRevision;

      if (failure === 'changed-arguments') s.refresh.resolves({
        ...s.child,
        approval: {
          ...s.child.approval,
          gatedToolCalls: [{ ...s.child.approval.gatedToolCalls[0], toolArgumentsHash: 'changed' }]
        }
      });

      if (failure === 'reassigned') s.refresh.resolves(undefined);

      if (failure === 'parent-hold') s.currentParent.callsFake(async (_session, _parent, withoutHolds) => !withoutHolds);

      if (failure === 'claim-race') s.repository.claimChildApprovalDecision.resolves(false);

      const reply = await s.service.decideChild(s.session, s.decision, s.target, s.child, 'approve');

      assert.match(reply.text, /[Nn]o .*decision was submitted|[Nn]o decision was submitted|not submitted another decision/);
      sinon.assert.notCalled(s.runs.approveRunApproval);
      sinon.assert.notCalled(s.runs.rejectRunApproval);
      assert.equal(s.records()[1].approvalDecision, undefined);
    });

  it('retains uncertain child results and never automatically repeats the decision', async () => {
    const s = await childFixture();

    s.runs.approveRunApproval.rejects(new Error('Lost internal result'));
    assert.match((await s.service.decideChild(s.session, s.decision, s.target, s.child, 'approve')).text, /could not confirm/);
    assert.equal(s.records()[1].approvalDecision?.state, 'uncertain');
    await s.service.decideChild(s.session, s.decision, s.target, s.child, 'approve');
    sinon.assert.calledOnce(s.runs.approveRunApproval);
  });

  it('never submits after a parent hold arrives between claim and final lookup', async () => {
    const s = await childFixture();

    s.repository.claimChildApprovalDecision.callsFake(async (identity, _parent, record) => {
      await s.repository.updateDelegation(identity, record);
      s.currentParent.resolves(false);

      return true;
    });
    assert.match((await s.service.decideChild(s.session, s.decision, s.target, s.child, 'reject')).text, /could not confirm/);
    sinon.assert.notCalled(s.runs.rejectRunApproval);
    assert.equal(s.records()[1].approvalDecision?.state, 'uncertain');
  });

  it('requires a fresh readback ACK after reconnect and does not reuse the previous epoch', async () => {
    const s = await childFixture();

    s.identity.epoch++;
    s.identity.generation++;
    await s.service.offerChild(s.session, s.target, s.child);
    const offer = s.records()[0].childApprovalOffers!['child-approval'];

    assert.equal(offer.epoch, s.identity.epoch);
    assert.equal(offer.accepted, false);
    assert.match(offer.commandId, /^approval-child:/);
    sinon.assert.notCalled(s.runs.approveRunApproval);
  });

  it('uses an explicit Activity fallback when a new readback cannot be safely claimed', async () => {
    const s = await childFixture();

    s.repository.claimChildApprovalOffer.resolves(false);
    const other = { ...s.child, approval: { ...s.child.approval, approvalRequestId: 'another-child-request' } };

    await s.service.offerChild(s.session, s.target, other);
    assert.match(s.session.context.lastCall.args[1], /cannot be reviewed safely.*Activity/);
  });
});
