import { DefaultToolInvocationService } from '../../../../infrastructure/services/tools/DefaultToolInvocationService.js';
import type { ToolInvocationContentItem } from '../../../../domain/models/messages/Message.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTaskResultDelivery } from './VoiceTaskResultDelivery.js';
import type { VoiceDelegationSession } from './VoiceDelegationSession.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MessageRepositoryImpl } from '../../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { OpenAILiveTextPolicy } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextPolicy.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import { VoiceTaskApprovalTargets, type VoiceChildPendingApproval } from './VoiceTaskApprovalTargets.js';

describe('Voice task result delivery ordering', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const text = sandbox.createStubInstance(OpenAILiveTextPolicy);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const invocations = sandbox.createStubInstance(DefaultToolInvocationService);
    const session: VoiceDelegationSession = {
      identity: { sessionId: 'session', userId: 'owner', conversationId: 'conversation', epoch: 2, generation: 2 },
      contextRevision: 3,
      entries: () => [],
      context: sandbox.stub(),
      emit: sandbox.stub()
    };
    const record: VoiceDelegationRecord = {
      id: 'task',
      taskId: 'task',
      sessionId: 'session',
      epoch: 2,
      providerDelegationId: 'provider',
      offsetMs: 0,
      contextRevision: 3,
      runId: 'run',
      status: 'dispatched',
      resultDelivered: false
    };

    repository.delegations.resolves([record]);
    repository.find.resolves({
      ...session.identity,
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      ownerId: 'api',
      contextRevision: 3,
      status: 'active',
      recordingStatus: 'off',
      usageComplete: false,
      startedAt: 1,
      updatedAt: 2,
      leaseExpiresAt: 999999
    });
    repository.updateDelegation.resolves();
    runs.getRun.resolves({
      id: 'run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'completed',
      engineType: 'native',
      resultMessageId: 'result',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    messages.getMessage.resolves({
      id: 'result',
      conversationId: 'conversation',
      role: 'assistant',
      content: [{ type: 'text', text: '108' }]
    });
    text.truncate.callsFake(value => value);
    text.count.callsFake(value => OpenAILiveTextPolicy.prototype.count(value));
    const actions = { captureTerminalReview: sandbox.stub().resolves(), currentTaskRecords: () => [record] };

    return {
      service: new VoiceTaskResultDelivery(repository, runs, messages, text, logger, undefined, invocations),
      invocations,
      repository,
      runs,
      messages,
      record,
      session,
      actions
    };
  }

  it('sends the exact committed total and modifier as a single speakable receipt for the originating delegation', async () => {
    const f = fixture();
    const item: ToolInvocationContentItem = {
      type: 'tool_invocation', toolInvocationId: 'one', toolId: 'cart', functionName: 'edit', status: 'completed'
    };
    const confirmation = '5 tacos, 1 without cheese.';
    f.invocations.readVoiceReceipt.returns({ resourceId: 'cart', revision: 1, confirmation });
    f.messages.getMessage.resolves({ role: 'assistant', content: [item, { type: 'text', text: confirmation }] });

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const context = f.session.context as sinon.SinonStub;
    sinon.assert.calledOnce(context);
    const [kind, payload, ...target] = context.firstCall.args;
    assert.deepEqual([kind, ...target], ['receipt', 'provider', 'result:task:2', 'task_result', { task: 'task', speech: confirmation }]);
    assert.deepEqual(JSON.parse(payload), { resourceId: 'cart', revision: 1, confirmation });
  });

  it('only includes complete supporting facts that fit alongside the spoken answer', async () => {
    for (const count of [1, 2, 800]) {
      const f = fixture();
      const item: ToolInvocationContentItem = {
        type: 'tool_invocation', toolInvocationId: 'one', toolId: 'test', functionName: 'status', status: 'completed'
      };
      f.invocations.readVoiceEvidence.returns('published '.repeat(count));
      const calls = count === 2 ? [item, item] : [item];
      f.messages.getMessage.resolves({ role: 'assistant', content: [...calls, { type: 'text', text: 'Two goals' }] });
      await f.service.deliver(f.session, f.record.id, false, f.actions);
      const payload = (f.session.context as sinon.SinonStub).lastCall.args[1] as string;
      assert.match(payload, /Two goals/);
      assert.equal(payload.includes('published'), count === 1);
    }
  });

  async function checkConsentDelivery(prefix: 'responses' | 'function') {
    const f = fixture();
    f.record.epoch = 1;
    f.record.providerDelegationId = `${prefix}:proposal`;
    f.record.approvalOffer = {
      requestId: 'corrected', fingerprint: '17-times-23', epoch: 2, contextRevision: 2,
      commandId: 'approval:task:2:corrected', accepted: true, voiceEligible: true
    };
    const consent: VoiceDelegationRecord = {
      ...f.record, id: 'consent', epoch: 2, providerDelegationId: `${prefix}:consent`, runId: 'review',
      approvalDecision: {
        requestId: 'corrected', fingerprint: '17-times-23', runId: 'run', epoch: 2, state: 'confirmed',
        action: 'approve', messageId: 'spoken-yes', contextRevision: 3
      }
    };
    const unrelated = { ...consent, providerDelegationId: `${prefix}:other`,
      approvalDecision: { ...consent.approvalDecision!, requestId: 'old' } };
    const stale = { ...consent, epoch: 1, providerDelegationId: `${prefix}:prior-connection` };
    const uncertain = { ...consent, providerDelegationId: `${prefix}:uncertain`,
      approvalDecision: { ...consent.approvalDecision!, state: 'uncertain' as const } };
    f.repository.delegations.resolves([f.record, unrelated, stale, uncertain, consent]);

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const spoken = (f.session.context as sinon.SinonStub).getCalls().filter(call => call.args[0] === 'commentary');
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0].args[2], `${prefix}:consent`);
    assert.match(spoken[0].args[1], /Never infer expiry/);
    assert.match(spoken[0].args[1], /Verified result: 108/);
  }

  for (const prefix of ['responses', 'function'] as const) {
    it(`returns an approved result to the ${prefix} consent call on the replacement connection`, async () => {
      await checkConsentDelivery(prefix);
    });
  }

  it('speaks the full single-tool receipt and retains the requested explanation in an ordinary result', async () => {
    const f = fixture();
    const item: ToolInvocationContentItem = { type: 'tool_invocation', toolInvocationId: 'edit-2', toolId: 'cart',
      functionName: 'edit', status: 'completed' };
    const confirmation = '5 tacos, 1 without cheese.';
    const prose = 'The cart now has five tacos, one without cheese. The original three still have cheese.';
    f.invocations.readVoiceReceipt.returns({ resourceId: 'cart', revision: 2, confirmation });
    f.messages.getMessage.resolves({ role: 'assistant', content: [item, { type: 'text', text: prose }] });

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const spoken = (f.session.context as sinon.SinonStub).getCalls().filter(call => call.args[0] === 'commentary');
    assert.equal(spoken.length, 1);
    assert.match(spoken[0].args[1], /entire saved receipt aloud first/);
    assert(spoken[0].args[1].includes(JSON.stringify(confirmation)));
    assert(spoken[0].args[1].includes(prose));
  });

  it('keeps a multi-tool result contextual when only one tool returned a receipt', async () => {
    const f = fixture();
    const edit: ToolInvocationContentItem = { type: 'tool_invocation', toolInvocationId: 'edit-1', toolId: 'cart',
      functionName: 'edit', status: 'completed' };
    const checkout = { ...edit, toolInvocationId: 'checkout-1', functionName: 'checkout' };
    f.invocations.readVoiceReceipt.withArgs(edit).returns({ resourceId: 'cart', revision: 1, confirmation: 'Two tacos.' });
    f.messages.getMessage.resolves({ role: 'assistant', content: [edit, checkout, { type: 'text', text: 'Pickup is at 3 PM.' }] });

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const spoken = (f.session.context as sinon.SinonStub).getCalls().find(call => call.args[0] === 'commentary');
    assert(spoken);
    assert.match(spoken.args[1], /Pickup is at 3 PM/);
    assert.doesNotMatch(spoken.args[1], /entire saved receipt|Two tacos/);
  });

  it('keeps the lack of access audible when the answer includes a source link', async () => {
    const f = fixture();
    const text = 'I have **no access** to weather. Check [the forecast](https://example.test/forecast).';
    f.messages.getMessage.resolves({ role: 'assistant', content: [{ type: 'text', text }] });
    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const update = (f.session.context as sinon.SinonStub).firstCall.args[5];
    assert.equal(update.speech, 'I have no access to weather. Check the forecast.');
  });

  it('keeps internal task identifiers out of the spoken summary of an ordinary Run', async () => {
    const f = fixture();
    f.record.taskId = 'internal-task-94';
    f.record.taskRevision = 38;
    f.messages.getMessage.resolves({ role: 'assistant', content: [{ type: 'text', text: 'Your cart is empty.' }] });

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    const context = f.session.context as sinon.SinonStub;
    sinon.assert.calledOnce(context);
    const [channel, spoken] = context.firstCall.args;
    assert.equal(channel, 'commentary');
    assert.match(spoken, /Verified result: Your cart is empty\./);
    assert.doesNotMatch(spoken, /internal-task-94|revision 38/);
  });

  for (const mode of ['direct', 'ordinary']) {
    it(`suppresses a superseded ${mode} receipt after claiming delivery`, async () => {
        const f = fixture();
        const item: ToolInvocationContentItem = { type: 'tool_invocation', toolInvocationId: 'one', toolId: 'cart',
          functionName: 'edit', status: 'completed' };
        const older = { resourceId: 'cart', revision: 1, confirmation: 'Two tacos.' };
        const newer = { resourceId: 'cart', revision: 2, confirmation: 'One taco.' };
        f.invocations.readVoiceReceipt.callsFake(invocation => invocation.toolInvocationId === 'one' ? older : newer);
        const text = mode === 'direct' ? older.confirmation : 'Your cart now contains two tacos.';
        f.messages.getMessage.resolves({ role: 'assistant', content: [item, { type: 'text', text }] });
        f.repository.updateDelegation.onFirstCall().callsFake(async () => {
          f.service.committed(f.session, { id: 'evt', runId: 'next', sequence: 2, createdAt: new Date(),
            type: 'message.tool_invocation.updated', payload: { toolInvocation: { ...item, toolInvocationId: 'two' } } });
        });
        await f.service.deliver(f.session, f.record.id, false, f.actions);
        sinon.assert.notCalled(f.session.context as sinon.SinonStub);
        assert.equal(f.record.delivery?.state, 'superseded');
        assert.equal(f.record.resultDelivered, true);
    });
  }

  it('overlaps result and session reads but fences disconnect before claiming speech', async () => {
    const f = fixture();
    const result = await f.messages.getMessage('result');

    f.messages.getMessage.resetHistory();
    let resolveResult!: (value: typeof result) => void;

    f.messages.getMessage.returns(new Promise(resolve => {
      resolveResult = resolve;
    }));
    const delivery = f.service.deliver(f.session, f.record.id, false, f.actions);

    await new Promise<void>(resolve => setImmediate(resolve));

    sinon.assert.calledOnce(f.messages.getMessage);
    sinon.assert.calledOnce(f.repository.find);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);

    f.repository.updateDelegation.rejects(new VoiceStateConflictError('task_revision'));
    resolveResult(result);
    await delivery;

    sinon.assert.calledOnce(f.actions.captureTerminalReview);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
  });

  it('does not claim or speak when the parallel result read fails', async () => {
    const f = fixture();

    f.messages.getMessage.rejects(new Error('result unavailable'));
    await assert.rejects(f.service.deliver(f.session, f.record.id, false, f.actions), /result unavailable/);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
  });

  it('captures terminal evidence before status persistence and claims delivery before speech', async () => {
    const f = fixture();
    const steps: string[] = [];

    f.actions.captureTerminalReview.callsFake(async () => {
      assert.equal(f.record.status, 'dispatched');
      steps.push('terminal-evidence');
    });
    f.repository.updateDelegation.callsFake(async (_identity, record) => {
      assert.equal(record.status, 'completed');
      steps.push(record.delivery ? 'delivery-claim' : 'terminal-status');
    });
    (f.session.context as sinon.SinonStub).callsFake(() => steps.push('speech'));

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    assert.deepEqual(steps, ['terminal-evidence', 'delivery-claim', 'speech']);
  });

  it('submits no speech after a failed durable delivery claim', async () => {
    const f = fixture();

    f.repository.updateDelegation.onFirstCall().rejects(new Error('storage unavailable'));

    await assert.rejects(f.service.deliver(f.session, f.record.id, false, f.actions), /storage unavailable/);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
  });

  it('retains uncertain prior-epoch speech without announcing it again', async () => {
    const f = fixture();

    f.record.delivery = { state: 'sent', epoch: 1, commandId: 'old-delivery' };

    await f.service.deliver(f.session, f.record.id, false, f.actions);
    await f.service.deliver(f.session, f.record.id, false, f.actions);

    assert.equal(f.record.delivery.state, 'uncertain');
    const submissions = f.session.context as sinon.SinonStub;

    sinon.assert.calledOnce(submissions);
    assert.equal(submissions.firstCall.args[0], 'thinking');
    sinon.assert.notCalled(f.actions.captureTerminalReview);
  });

  it('persists terminal status without a delivery claim for a closed session', async () => {
    const f = fixture();
    const saved = await f.repository.find('session', 'owner');

    f.repository.find.resolves({ ...saved!, status: 'closed' });

    await f.service.deliver(f.session, f.record.id, true, f.actions);

    sinon.assert.calledOnce(f.repository.updateDelegation);
    assert.equal(f.repository.updateDelegation.firstCall.args[1].status, 'completed');
    assert.equal(f.repository.updateDelegation.firstCall.args[1].delivery, undefined);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
    sinon.assert.notCalled(f.actions.captureTerminalReview);
  });

  it('submits no result when current-task ownership rejects the combined claim', async () => {
    const f = fixture();

    f.repository.updateDelegation.rejects(new VoiceStateConflictError('task_revision'));

    await f.service.deliver(f.session, f.record.id, false, f.actions);

    sinon.assert.calledOnce(f.repository.updateDelegation);
    assert.deepEqual(f.repository.updateDelegation.firstCall.args[2], { requireCurrentTask: true });
    sinon.assert.calledOnce(f.actions.captureTerminalReview);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
  });

  it('discovers a newly waiting child during result polling without a new user input', async () => {
    const f = fixture();
    const child: VoiceChildPendingApproval = {
      target: {
        runId: 'child',
        parentRunId: 'run',
        rootRunId: 'run',
        subagentId: 'worker',
        conversationId: 'child-conversation',
        admissionSequence: 1
      },
      workerName: 'Calculator',
      approval: {
        approvalRequestId: 'request',
        checkpointId: 'checkpoint',
        status: 'pending',
        createdAt: '',
        summary: 'Multiply',
        gatedToolCalls: [
          {
            providerCallId: 'call',
            toolName: 'calculator',
            toolArgumentsHash: 'hash',
            summary: 'Multiply',
            requestedPayloadPreview: { x: 37, y: 64 }
          }
        ]
      }
    };

    f.runs.getRun.resolves({
      id: 'run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    sandbox.stub(VoiceTaskApprovalTargets.prototype, 'children').resolves({ approvals: [child], omitted: false });
    sandbox.stub(VoiceTaskApprovalTargets.prototype, 'currentParent').resolves(true);
    f.repository.claimChildApprovalOffer.resolves(true);
    await f.service.deliver(f.session, f.record.id, false, f.actions);
    sinon.assert.calledOnce(f.repository.claimChildApprovalOffer);
    assert.match((f.session.context as sinon.SinonStub).firstCall.args[3], /^approval-child:/);
    sinon.assert.notCalled(f.repository.updateDelegation);
    sinon.assert.notCalled(f.actions.captureTerminalReview);
  });

  it('does not offer or decide child requests during background recovery', async () => {
    const f = fixture();

    f.runs.getRun.resolves({
      id: 'run',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    const children = sandbox.stub(VoiceTaskApprovalTargets.prototype, 'children');

    await f.service.deliver(f.session, f.record.id, true, f.actions);
    sinon.assert.notCalled(children);
    sinon.assert.notCalled(f.repository.claimChildApprovalOffer);
    sinon.assert.notCalled(f.runs.approveRunApproval);
    sinon.assert.notCalled(f.session.context as sinon.SinonStub);
  });

});
