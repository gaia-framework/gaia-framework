import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTaskDispatchService } from './VoiceTaskDispatchService.js';
import { KnexVoiceTaskDispatchRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceTaskDispatchRepository.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import type { VoiceTaskDispatchLease } from '../../../../domain/ports/repositories/voice/VoiceTaskDispatchRepository.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

describe('Durable voice Run dispatch', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(attempts = 1) {
    const repository = sandbox.createStubInstance(KnexVoiceTaskDispatchRepository);
    const admission = sandbox.createStubInstance(RunAppServiceImpl);
    const lease: VoiceTaskDispatchLease = {
      token: 'lease',
      attempts,
      identity: {
        sessionId: 'session',
        userId: 'owner',
        conversationId: 'conversation',
        epoch: 2,
        generation: 2
      },
      delegation: {
        id: 'delegation',
        taskId: 'task',
        sessionId: 'session',
        epoch: 1,
        providerDelegationId: 'provider',
        offsetMs: 0,
        contextRevision: 3,
        taskRevision: 2,
        reconcilesRunIds: ['prior-run'],
        status: 'claimed',
        runId: 'reserved-run',
        triggerMessageId: 'existing-input',
        resultDelivered: false
      }
    };
    repository.claim.resolves(lease);
    repository.renew.resolves(true);
    repository.fail.resolves();
    repository.complete.callsFake(async (_lease, status) => ({ ...lease.delegation, status }));
    admission.createVoiceRun.resolves({
      runId: 'reserved-run',
      conversationId: 'conversation',
      triggerMessageId: 'existing-input',
      status: 'running'
    });

    return {
      repository,
      admission,
      lease,
      service: new VoiceTaskDispatchService(repository, admission)
    };
  }

  it('admits the reserved Run using the durable input and revision rather than saving synthetic input', async () => {
    const s = fixture();
    const result = await s.service.dispatch(s.lease.identity, 'delegation');

    assert.equal(result?.status, 'dispatched');
    sinon.assert.calledOnceWithExactly(s.admission.createVoiceRun, {
      runId: 'reserved-run',
      userId: 'owner',
      supportsSubagents: false,
      supportsAgentTeams: false,
      acceptedInput: undefined,
      requestMediaIds: undefined,
      conversationId: 'conversation',
      triggerMessageId: 'existing-input',
      sessionId: 'session',
      taskId: 'task',
      contextRevision: 3,
      taskRevision: 2,
      reconcilesRunIds: ['prior-run'],
      tools: undefined
    });
    sinon.assert.calledOnceWithExactly(s.repository.complete, s.lease, 'dispatched');
  });

  it('forwards only the selected words when intake paraphrases an order', async () => {
    const s = fixture();
    const record = s.lease.delegation;
    record.acceptedInput = 'Replace the order with two.';
    const selected = { id: 'current', messageId: 'existing-input', contextRevision: 3,
      text: 'Two tacos\nOne without cheese', mediaIds: [] };
    record.requestContext = { id: record.id, revision: 1, state: 'accepted_for_dispatch', summary: '',
      lastReviewedInputRevision: 3, instruction: record.acceptedInput, supportingEvidenceIds: ['current'],
      evidence: [{ ...selected, id: 'superseded', text: 'Check out.' }, selected] };

    await s.service.dispatch(s.lease.identity, record.id);
    assert.deepEqual(s.admission.createVoiceRun.lastCall.args[0].reviewedUtterances, [selected.text]);

    record.acceptedInput = record.requestContext.instruction = selected.text;
    await s.service.dispatch(s.lease.identity, record.id);
    assert.equal(s.admission.createVoiceRun.lastCall.args[0].reviewedUtterances, undefined);
  });

  it('uses the durable model instead of a caller-supplied identity', async () => {
    const s = fixture();
    s.lease.identity.backendModels = { intent: 'azure/gpt-6-astra', run: 'azure/gpt-6-sol', runReasoningEffort: 'none' };

    await s.service.dispatch({ ...s.lease.identity, backendModels: { run: 'openai/other', runReasoningEffort: 'high' } }, 'delegation');

    assert.equal(s.admission.createVoiceRun.firstCall.args[0].model, 'azure/gpt-6-sol');
    assert.equal(s.admission.createVoiceRun.firstCall.args[0].reasoningEffort, 'none');
  });

  it('uses the durable review capability rather than an upgraded caller identity', async () => {
    const s = fixture();
    await s.service.dispatch({ ...s.lease.identity, supportsSubagents: true }, 'delegation');
    assert.equal(s.admission.createVoiceRun.lastCall.args[0].supportsSubagents, false);
    s.lease.identity.supportsSubagents = true;
    await s.service.dispatch({ ...s.lease.identity, supportsSubagents: false }, 'delegation');
    assert.equal(s.admission.createVoiceRun.lastCall.args[0].supportsSubagents, true);
  });

  it('preserves the negotiated team capability during a recovered voice dispatch', async () => {
    const s = fixture();
    s.lease.identity.supportsSubagents = true;
    await s.service.dispatch({ ...s.lease.identity, supportsAgentTeams: true }, 'delegation');
    assert.equal(s.admission.createVoiceRun.lastCall.args[0].supportsAgentTeams, false);

    s.lease.identity.supportsAgentTeams = true;
    await s.service.dispatch({ ...s.lease.identity, supportsAgentTeams: false }, 'delegation');
    assert.equal(s.admission.createVoiceRun.lastCall.args[0].supportsAgentTeams, true);
  });

  it('does no work when another dispatcher owns the durable claim', async () => {
    const s = fixture();
    s.repository.claim.resolves(undefined);

    assert.equal(await s.service.dispatch(s.lease.identity, 'delegation'), undefined);
    sinon.assert.notCalled(s.admission.createVoiceRun);
  });

  it('carries the stored call selection through a recovered dispatch including an empty selection', async () => {
    for (const tools of [[], [{ name: 'memory' }]]) {
      const s = fixture();
      s.lease.tools = tools;

      await s.service.dispatch(s.lease.identity, 'delegation');

      assert.deepEqual(s.admission.createVoiceRun.firstCall.args[0].tools, tools);
    }
  });

  it('returns a changed first-tool caption to review even on the last dispatch attempt', async () => {
    const s = fixture(5);
    s.lease.delegation.firstToolProposal = { runId: 'run', messageId: 'input', contextRevision: 3,
      name: 'lookup', arguments: '{}', sourceHash: 'old', contextHash: 'context', schemaHash: 'schema' };
    s.admission.createVoiceRun.rejects(new AppError(409, 'Changed caption', { code: 'voice_input_changed' }));
    await s.service.dispatch(s.lease.identity, 'delegation');
    sinon.assert.calledOnceWithExactly(s.repository.withdrawChangedCaption, s.lease);
    sinon.assert.notCalled(s.repository.fail);
  });

  it('backs off transient admission failures but ends invalid and exhausted admissions', async () => {
    for (const [attempt, status, terminal] of [[1, 429, false], [1, 404, true], [5, 503, true]] as const) {
      const s = fixture(attempt);
      s.admission.createVoiceRun.rejects(new AppError(status, 'fixture failure', { code: 'voice_fixture' }));

      await assert.rejects(s.service.dispatch(s.lease.identity, 'delegation'));

      const args = s.repository.fail.firstCall.args;

      assert.equal(args[3], terminal);

      assert(args[2] > Date.now());

      sinon.assert.notCalled(s.repository.complete);
    }
  });

  it('does not report completion after losing its lease during admission', async () => {
    const clock = sandbox.useFakeTimers();
    const s = fixture();
    s.repository.renew.resolves(false);
    let finish!: () => void;
    s.admission.createVoiceRun.callsFake(() => new Promise(resolve => {
      finish = () => resolve({
        runId: 'reserved-run',
        conversationId: 'conversation',
        triggerMessageId: 'existing-input',
        status: 'running'
      });
    }));
    const work = s.service.dispatch(s.lease.identity, 'delegation');

    await clock.tickAsync(15_000);

    finish();

    assert.equal(await work, undefined);
    sinon.assert.notCalled(s.repository.complete);
  });

  it('preserves an already terminal Run result while reconciling dispatch acknowledgment', async () => {
    const s = fixture();
    s.admission.createVoiceRun.resolves({
      runId: 'reserved-run',
      conversationId: 'conversation',
      triggerMessageId: 'existing-input',
      status: 'completed'
    });

    assert.equal((await s.service.dispatch(s.lease.identity, 'delegation'))?.status, 'completed');
  });
});
