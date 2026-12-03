import { expect } from 'chai';
import sinon from 'sinon';
import { SubagentAppService, projectSubagent } from './SubagentAppService.js';
import { KnexSubagentRepository } from '../../../infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunRepositoryImpl.js';
import type { Subagent } from '../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import { InMemoryRunEventSequenceGenerator } from '../../../infrastructure/events/run-events/InMemoryRunEventSequenceGenerator.js';
import type { RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';

describe('Subagent parent Conversation retention', () => {
  const now = new Date();
  const parent: Run = {
    id: 'parent',
    userId: 'owner',
    conversationId: 'conversation',
    triggerMessageId: 'trigger',
    status: 'running',
    engineType: 'native',
    createdAt: now,
    updatedAt: now
  };
  const child: Subagent = {
    id: 'child',
    name: 'Authentication reviewer',
    userId: 'owner',
    parentRunId: 'parent',
    rootRunId: 'parent',
    conversationId: 'child-conversation',
    configuration: { model: 'model', tools: [], instructions: 'Help.' },
    lifecycle: 'open',
    revision: 1,
    createdAt: now,
    updatedAt: now
  };

  it('projects task and execution activity from owner-scoped canonical records', async () => {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => ({ items: (await workers.listAdmissions(input.userId, input.subagentId!)).slice(0, input.limit) }));
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'child')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    workers.get.resolves({ ...child, currentRunId: 'current', latestRunId: 'current' });
    workers.listAdmissions.resolves([{
      runId: 'initial',
      subagentId: child.id,
      userId: 'owner',
      sequence: 1,
      content: [{ type: 'text', text: 'Inspect   refresh-token\nhandling' }],
      idempotencyKey: 'initial',
      requestHash: 'hash',
      state: 'settled',
      createdAt: now,
      updatedAt: now,
    }]);
    runs.getById.resolves({ ...parent, id: 'current', statusDetail: 'waiting_for_approval' });
    const service = new SubagentAppService(workers, runs, null!, null!, null!, null!, null!, null!, null!, null!, null!);

    const result = await service.get('owner', child.id);

    expect(result.task).to.equal('Inspect refresh-token handling');
    expect(result.currentRunStatusDetail).to.equal('waiting_for_approval');
    expect(result.lastActivityAt).to.equal(now);
    sinon.assert.calledOnceWithExactly(workers.listAdmissionPage, { userId: 'owner', subagentId: child.id, limit: 1 });
  });

  it('restores the parent event allocator before a replacement child publishes its state', async () => {
    const events = { list: sinon.stub().resolves([{ sequence: 20 }]), append: sinon.stub().resolves() };
    const bus = { publish: sinon.stub().resolves() };
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => ({ items: (await workers.listAdmissions(input.userId, input.subagentId!)).slice(0, input.limit) }));
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'child')).find(item => item.runId === runId));
    workers.listAdmissions.resolves([]);
    const service = new SubagentAppService(workers, null!, null!, null!, null!, null!,
      events as unknown as RunEventRepository, new InMemoryRunEventSequenceGenerator(), bus as unknown as RunEventBus, null!, null!);

    await service.publishState(child);
    await service.publishState(child);
    expect(events.append.getCalls().map(call => call.args[0].sequence)).to.deep.equal([21, 22]);
  });

  it('revokes accepting parent authority before closing descendants and permits deletion only after settlement', async () => {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => ({ items: (await workers.listAdmissions(input.userId, input.subagentId!)).slice(0, input.limit) }));
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'child')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.listByConversation.resolves([parent]);
    runs.getById.resolves({ ...parent, status: 'cancelled' });
    workers.list.resolves({ items: [child] });
    workers.get.resolves({ ...child, lifecycle: 'closed' });
    const admission = {
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub(),
      cancel: sinon.stub().resolves()
    };
    const service = new SubagentAppService(workers, runs, null!, null!, admission, null!, null!, null!, null!, null!, null!);
    const close = sinon.stub(service, 'close').resolves(projectSubagent({ ...child, lifecycle: 'closed' }));

    expect(await service.closeForConversation('owner', 'conversation')).to.deep.equal(['child-conversation']);
    sinon.assert.calledOnceWithExactly(admission.cancel, 'parent', 'owner');
    sinon.assert.callOrder(admission.cancel, workers.list, close, workers.get);
    sinon.assert.calledOnceWithExactly(runs.listByConversation, 'conversation');
  });

  it('retains canonical records when child cancellation has not settled', async () => {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => ({ items: (await workers.listAdmissions(input.userId, input.subagentId!)).slice(0, input.limit) }));
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'child')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.listByConversation.resolves([{ ...parent, status: 'cancelled' }]);
    workers.list.resolves({ items: [child] });
    workers.get.resolves({ ...child, lifecycle: 'closing' });
    const admission = {
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub(),
      cancel: sinon.stub().resolves()
    };
    const service = new SubagentAppService(workers, runs, null!, null!, admission, null!, null!, null!, null!, null!, null!);

    sinon.stub(service, 'close').resolves(projectSubagent({ ...child, lifecycle: 'closing' }));
    let caught: unknown;

    try {
      await service.closeForConversation('owner', 'conversation');
    } catch (error) {
      caught = error;
    }

    expect(caught).to.have.property('statusCode', 409);
    expect(caught).to.have.property('code', 'subagent_cleanup_pending');
    sinon.assert.notCalled(admission.cancel);
  });

  it('closes every conversation-scoped retained worker across pages and deduplicates workers participating in several parents', async () => {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => ({ items: (await workers.listAdmissions(input.userId, input.subagentId!)).slice(0, input.limit) }));
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'child')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.listByConversation.resolves([{ ...parent, status: 'completed' }, { ...parent, id: 'later-parent', status: 'completed' }]);
    runs.getById.resolves({ ...parent, status: 'completed' });
    const additional = { ...child, id: 'additional', conversationId: 'additional-conversation' };
    const last = { ...child, id: 'last', conversationId: 'last-conversation' };

    workers.list.callsFake(async input => {
      if (input.parentRunId) return { items: [child] };

      return input.cursor ? { items: [last] } : { items: [child, additional], nextCursor: 'next-page' };
    });
    workers.get.callsFake(async (_owner, id) => ({ ...child, id, lifecycle: 'closed' }));
    const service = new SubagentAppService(workers, runs, null!, null!, null!, null!, null!, null!, null!, null!, null!);
    const close = sinon.stub(service, 'close').resolves(projectSubagent({ ...child, lifecycle: 'closed' }));

    expect(await service.closeForConversation('owner', 'conversation')).to.deep.equal(['child-conversation', 'additional-conversation', 'last-conversation']);
    expect(close.getCalls().map(call => call.args[1])).to.deep.equal(['child', 'additional', 'last']);
    expect(workers.list.lastCall.args[0]).to.include({ parentConversationId: 'conversation', cursor: 'next-page' });
    expect(workers.clearWait.callCount).to.equal(2);
  });

});
