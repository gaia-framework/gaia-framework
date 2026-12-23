import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { MessageRepository } from '../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { SubagentAppService } from './SubagentAppService.js';
import { SubagentProgressService } from './SubagentProgressService.js';
import { subagentProgressGuidance } from '../../mappers/subagents/SubagentProgressObservation.js';
import { SubagentRunCoordinatorImpl } from './SubagentRunCoordinatorImpl.js';
import { OperationCancelledError } from '../../../domain/errors/OperationCancelledError.js';
import type { ModelService } from '../../../domain/services/models/ModelService.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { StartRunInput } from '../../../domain/services/runs/RunEngine.js';

use(chaiAsPromised);

describe('Subagent durable execution scope and result delivery', () => {
  afterEach(() => sinon.restore());

  it('attributes recovered progress by canonical worker name without trusting labels inside report text', async () => {
    const progress = sinon.createStubInstance(SubagentProgressService);
    const now = new Date();
    const reports = ['cedar', 'maple'].map(id => ({
      id: `report-${id}`,
      subagentId: id,
      childRunId: `child-${id}`,
      parentRunId: 'parent',
      sequence: 1,
      message: 'An unlabeled finding',
      createdAt: now
    }));

    progress.take.resolves(reports);
    const workers = { get: sinon.stub().callsFake(async (_owner, id) => ({ id, name: `${id} reviewer` })) };
    const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository,
      {} as RunRepository, {} as MessageRepository, sinon.createStubInstance(SubagentAppService),
      sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set() }), undefined, progress);
    const observation = await coordinator.getProgressObservation('parent', 'owner', ['child-cedar', 'child-maple'], 'receipt');

    expect(observation).to.contain(subagentProgressGuidance);
    const delivered = JSON.parse(observation.split('\n').at(-1)!);

    expect(delivered.map((report: { subagentName: string }) => report.subagentName)).to.deep.equal(['cedar reviewer', 'maple reviewer']);
    expect(delivered.map((report: { message: string }) => report.message)).to.deep.equal(reports.map(report => report.message));

    for (const call of workers.get.getCalls())
      expect(call.args[0]).to.equal('owner');

    progress.take.resolves([]);

    expect(await coordinator.getProgressObservation('parent', 'owner', [], 'next')).to.equal('');
    expect(workers.get.callCount).to.equal(2);
  });

  for (const status of ['completed', 'failed', 'cancelled'] as const)
    it(`keeps retained workers open after parent ${status} and cancels only failed or cancelled parent assignments`, async () => {
      const workers = { settleRun: sinon.stub().resolves(undefined), clearWait: sinon.stub().resolves() };
      const subagents = sinon.createStubInstance(SubagentAppService);
      const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository,
        { getById: sinon.stub().resolves({ id: 'parent', userId: 'owner', status }) } as unknown as RunRepository,
        {} as MessageRepository, subagents, sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
        () => ({ names: () => new Set() }));

      await coordinator.onRunTerminal('parent', 'owner');

      sinon.assert.notCalled(subagents.close);

      if (status === 'completed') sinon.assert.notCalled(subagents.cancelAssignments);
      else sinon.assert.calledOnceWithExactly(subagents.cancelAssignments, 'owner', 'parent');

      sinon.assert.calledOnceWithExactly(workers.clearWait, 'owner', 'parent');
    });

  it('joins an unobserved page while restricting explicit wait observations to requested Runs', async () => {
    const workers = {
      list: sinon.stub().resolves({ items: [{ id: 'worker' }] }),
      getObservedRunIds: sinon.stub().resolves(['earlier']),
      listAdmissionPage: sinon.stub().resolves({ items: [{ runId: 'later', parentRunId: 'parent', subagentId: 'worker' }] }),
      getAdmission: sinon.stub().callsFake(async (_user, id) => ({ runId: id, parentRunId: 'parent', subagentId: 'worker' })),
      get: sinon.stub().resolves({ id: 'worker', name: 'Worker' }),
    };
    const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => ({ id, userId: 'owner', status: 'completed', resultMessageId: id })) } as unknown as RunRepository,
      { getMessage: sinon.stub().callsFake(async id => ({ content: [{ type: 'text', text: `${id} result` }] })) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set() }));

    const restored = await coordinator.getJoinObservation('parent', 'owner');

    expect(restored).to.contain('later result').and.not.contain('earlier result');
    const explicit = await coordinator.getJoinObservation('parent', 'owner', ['later']);

    expect(explicit).to.contain('later result').and.not.contain('earlier result');
  });

  it('acknowledges only terminal results from the saved observation when another child completes during its read', async () => {
    const moving = { id: 'moving', userId: 'owner', status: 'running', resultMessageId: 'partial' } as Run;
    const finished = { id: 'finished', userId: 'owner', status: 'completed', resultMessageId: 'final' } as Run;
    const workers = {
      list: sinon.stub().resolves({ items: [{ id: 'worker' }] }),
      listAdmissionPage: sinon.stub().resolves({ items: [{ runId: moving.id, parentRunId: 'parent', subagentId: 'worker' }, { runId: finished.id, parentRunId: 'parent', subagentId: 'worker' }] }),
      getAdmission: sinon.stub().callsFake(async (_user, id) => ({ runId: id, parentRunId: 'parent', subagentId: 'worker' })),
      get: sinon.stub().resolves({ id: 'worker', name: 'Worker' }),
      markObservedRunIds: sinon.stub().resolves(),
    };
    const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => id === moving.id ? moving : finished) } as unknown as RunRepository,
      {
        getMessage: sinon.stub().callsFake(async id => {
          if (id === 'partial') {
            moving.status = 'completed';
            moving.resultMessageId = 'new-final';
          }

          return { content: [{ type: 'text', text: `${id} result` }] };
        })
      } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set() }));

    const snapshot = await coordinator.getJoinSnapshot('parent', 'owner');
    const entries = JSON.parse(snapshot.observation.slice(snapshot.observation.indexOf('\n') + 1));

    expect(entries[0]).to.include({ status: 'running', result: 'partial result' });
    expect(moving.status).to.equal('completed');
    expect(snapshot.completedChildRunIds).to.deep.equal([finished.id]);
    await coordinator.acknowledgeJoinResults('parent', 'owner', snapshot.completedChildRunIds);

    sinon.assert.calledOnceWithExactly(workers.markObservedRunIds, 'owner', 'parent', [finished.id]);

    const next = await coordinator.getJoinSnapshot('parent', 'owner', [moving.id]);

    expect(next.completedChildRunIds).to.deep.equal([moving.id]);
    expect(next.observation).to.contain('new-final result');
  });

  it('preserves team caps and the lead reserve alongside cached rates after replacement', async () => {
    const input = {
      runId: 'run', userId: 'owner', model: 'model', trimmedMessageHistory: [],
      teamRequestLimit: 3, teamLeadRequestReserve: 2,
    } as unknown as StartRunInput;
    const snapshot = { input };
    const snapshots = {
      getByRunId: sinon.stub().resolves(snapshot),
      save: sinon.stub().callsFake(async (_id, value) => {
        snapshot.input = value;
      }),
    };
    const workers = { reserveModelRequest: sinon.stub().resolves() };
    const config = sinon.createStubInstance(ConfigService);

    config.getOptional.withArgs('runs.subagents.maxReservedCostMicroUnits').returns(5000);
    config.getOptional.withArgs('runs.subagents.modelReservations').returns({
      model: {
        inputTokenCeiling: 100,
        inputMicroUnitsPerMillion: 1000000,
        outputMicroUnitsPerMillion: 2000000,
        tokenPricingCoversAllUsage: true,
      }
    });
    const models = { getModels: sinon.stub().rejects(new Error('Unexpected full catalog read')),
      getModelInfo: sinon.stub().resolves({ id: 'model', maxContextLength: 1000 }) };
    const create = () => new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository, {} as RunRepository,
      {} as MessageRepository, sinon.createStubInstance(SubagentAppService), config,
      snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }), () => models as unknown as ModelService);

    await create().reserveModelRequest('run', 'owner', 10);

    sinon.assert.callOrder(snapshots.save, workers.reserveModelRequest);
    config.getOptional.withArgs('runs.subagents.modelReservations').returns({ model: { inputTokenCeiling: 9000 } });
    await create().reserveModelRequest('run', 'owner', 10);

    sinon.assert.calledOnceWithExactly(models.getModelInfo, 'model');
    sinon.assert.notCalled(models.getModels);
    sinon.assert.calledOnce(snapshots.save);

    for (const call of workers.reserveModelRequest.getCalls())
      expect(call.args[2]).to.include({
        inputTokens: 1000, costMicroUnits: 1020, maxRunRequests: 3, teamLeadRequestReserve: 2,
      });
  });

  it('captures verifier pricing separately and rejects a model outside the saved web policy before admission', async () => {
    const input = { runId: 'run', userId: 'owner', model: 'main', trimmedMessageHistory: [],
      webRetrievalPolicy: { enabled: true, auditVerifier: { model: 'verifier' } },
      subagentBudgetReservation: { model: 'main', inputTokenCeiling: 100, inputMicroUnitsPerMillion: 1000000,
        outputMicroUnitsPerMillion: 1000000, tokenPricingCoversAllUsage: true },
    } as unknown as StartRunInput;
    const snapshot = { input };
    const snapshots = { getByRunId: sinon.stub().resolves(snapshot), save: sinon.stub().callsFake(async (_id, value) => { snapshot.input = value; }) };
    const workers = { reserveModelRequest: sinon.stub().resolves('reservation') };
    const config = sinon.createStubInstance(ConfigService);

    config.getOptional.withArgs('runs.subagents.maxReservedCostMicroUnits').returns(10000);
    config.getOptional.withArgs('runs.subagents.modelReservations').returns({ verifier: {
      inputTokenCeiling: 500, inputMicroUnitsPerMillion: 2000000,
      outputMicroUnitsPerMillion: 3000000, tokenPricingCoversAllUsage: true,
    } });
    const models = { getModels: sinon.stub().resolves([{ id: 'verifier', maxContextLength: 1000 }]) };
    const create = () => new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository, {} as RunRepository,
      {} as MessageRepository, sinon.createStubInstance(SubagentAppService), config,
      snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }), () => models as unknown as ModelService);

    await create().reserveModelRequest('run', 'owner', 10, 'audit-one', 'verifier');

    expect(workers.reserveModelRequest.firstCall.args[2]).to.include({ inputTokens: 1000, outputTokens: 10, costMicroUnits: 2030 });
    sinon.assert.callOrder(snapshots.save, workers.reserveModelRequest);
    expect(snapshot.input.subagentBudgetReservation).to.equal(input.subagentBudgetReservation);
    config.getOptional.withArgs('runs.subagents.modelReservations').returns({});
    await create().reserveModelRequest('run', 'owner', 10, 'audit-two', 'verifier');

    expect(workers.reserveModelRequest.secondCall.args[2].costMicroUnits).to.equal(2030);
    sinon.assert.calledOnce(models.getModels);
    await expect(create().reserveModelRequest('run', 'owner', 10, 'other', 'not-authorized')).to.be.rejectedWith('budget_capacity_unknown');
    sinon.assert.calledTwice(workers.reserveModelRequest);
    await create().reserveModelRequest('run', 'owner', 10, 'parent');

    expect(workers.reserveModelRequest.thirdCall.args[2].costMicroUnits).to.equal(110);
  });

  for (const maximum of [null, 3, undefined]) {
    it(`uses persisted durable rounds ${String(maximum)} for request admission while retaining legacy configuration behavior`, async () => {
      const input: StartRunInput = {
        runId: 'run',
        userId: 'owner',
        conversationId: 'chat',
        triggerMessageId: 'trigger',
        model: 'model',
        instructions: '',
        trimmedMessageHistory: [],
        subagentBudget: true,
        subagentBudgetReservation: { model: 'model', inputTokenCeiling: 100 },
        ...(maximum === undefined ? {} : { execution: { durable: true, maxToolCallRounds: maximum } }),
      };
      const before = JSON.stringify(input);
      const config = sinon.createStubInstance(ConfigService);

      config.getOptional.withArgs('ai.llm.options.maxToolCallIterations').returns(1);
      config.getOptional.withArgs('runs.subagents.maxModelRequests').returns(64);
      const workers = { reserveModelRequest: sinon.stub().resolves() };
      const snapshots = { getByRunId: sinon.stub().resolves({ input }), save: sinon.stub() };
      const create = () => new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository, {} as RunRepository,
        {} as MessageRepository, sinon.createStubInstance(SubagentAppService), config,
        snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }));

      await create().reserveModelRequest('run', 'owner', 10);

      expect(workers.reserveModelRequest.firstCall.args[2].maxRunRequests)
        .to.equal(maximum === undefined ? 2 : undefined);
      config.getOptional.withArgs('ai.llm.options.maxToolCallIterations').returns(99);
      await create().reserveModelRequest('run', 'owner', 10);

      expect(workers.reserveModelRequest.secondCall.args[2].maxRunRequests)
        .to.equal(maximum === undefined ? 100 : undefined);

      for (const call of workers.reserveModelRequest.getCalls())
        expect(call.args[2]).to.include({
          maxRequests: 64,
          inputTokens: 100,
          outputTokens: 10,
          maxAdmissions: null,
          maxTaskDurationMs: null,
          maxReservedOutputTokens: null,
          maxReservedInputTokens: null
        });

      expect(JSON.stringify(input)).to.equal(before);
      sinon.assert.notCalled(snapshots.save);
    });
  }

  for (const money of [false, true])
    it(`rejects unknown ${money ? 'pricing' : 'capacity'} before any provider charge`, async () => {
      const config = sinon.createStubInstance(ConfigService);

      if (money) config.getOptional.withArgs('runs.subagents.maxReservedCostMicroUnits').returns(1000);
      else config.getOptional.withArgs('runs.subagents.maxReservedInputTokens').returns(1000);

      const workers = { reserveModelRequest: sinon.stub() };
      const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository, {} as RunRepository,
        {} as MessageRepository, sinon.createStubInstance(SubagentAppService), config,
        {
          getByRunId: sinon.stub().resolves({ input: { model: 'model', userId: 'owner', trimmedMessageHistory: [] } }),
          save: sinon.stub()
        } as unknown as RunExecutionSnapshotRepository,
        () => ({ names: () => new Set() }),
        () => ({ getModels: sinon.stub().resolves(money ? [{ id: 'model', maxContextLength: 1000 }] : []) }) as unknown as ModelService);

      await expect(coordinator.reserveModelRequest('run', 'owner', 10)).to.be.rejectedWith(money ? 'budget_pricing_unknown' : 'budget_capacity_unknown');
      sinon.assert.notCalled(workers.reserveModelRequest);
    });

  for (const coverage of [undefined, false])
    it(`rejects finite monetary admission without complete token pricing coverage (${String(coverage)})`, async () => {
      const config = sinon.createStubInstance(ConfigService);

      config.getOptional.withArgs('runs.subagents.maxReservedCostMicroUnits').returns(1000);
      const workers = { initializeExecutionBudget: sinon.stub().resolves(), reserveModelRequest: sinon.stub() };
      const snapshots = {
        getByRunId: sinon.stub().resolves({
          input: {
            runId: 'run',
            userId: 'owner',
            model: 'model',
            trimmedMessageHistory: [],
            subagentBudgetReservation: {
              model: 'model',
              inputTokenCeiling: 100,
              inputMicroUnitsPerMillion: 1,
              outputMicroUnitsPerMillion: 1,
              tokenPricingCoversAllUsage: coverage
            }
          }
        })
      };
      const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository, null!, null!,
        sinon.createStubInstance(SubagentAppService), config, snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }));

      await expect(coordinator.reserveModelRequest('run', 'owner', 10)).to.be.rejectedWith('budget_pricing_unknown');
      sinon.assert.calledOnce(workers.initializeExecutionBudget);
      sinon.assert.notCalled(workers.reserveModelRequest);
    });

  it('checks current catalog functions against owned persisted selection, never the broader delegation allowance', async () => {
    const run = { id: 'child', userId: 'owner', subagentId: 'worker' };
    const input = {
      userId: 'owner',
      subagentBudget: true,
      tools: [{ name: 'read' }],
      delegationTools: [{ name: 'memory_write' }]
    };
    const allowed = new Set(['read']);
    const coordinator = new SubagentRunCoordinatorImpl(
      { assertExecutionBudgetActive: sinon.stub().resolves() } as unknown as SubagentRepository,
      { getById: sinon.stub().resolves(run) } as unknown as RunRepository,
      {} as MessageRepository, sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService),
      { getByRunId: sinon.stub().resolves({ input }) } as unknown as RunExecutionSnapshotRepository,
      () => ({
        names: () => allowed,
        resolveFunctions: names => new Set(names.filter(name => allowed.has(name)))
      }),
    );

    await coordinator.assertToolAllowed('child', 'owner', 'read');

    await expect(coordinator.assertToolAllowed('child', 'owner', 'memory_write')).to.be.rejectedWith('not authorized');
    await expect(coordinator.assertToolAllowed('child', 'other', 'read')).to.be.rejectedWith('not authorized');
    allowed.clear();

    await expect(coordinator.assertToolAllowed('child', 'owner', 'read')).to.be.rejectedWith('not authorized');
  });

  for (const role of ['parent', 'child'] as const) {
    it(`allows checkpoint result reads for a ${role} without granting other unselected tools`, async () => {
      const run = { id: 'run', userId: 'owner', status: 'running', ...(role === 'child' ? { subagentId: 'worker' } : {}) };
      const input = {
        userId: 'owner', subagentCoordination: role === 'parent', subagentBudget: true,
        execution: { durable: true }, tools: [],
      };
      const budget = sinon.stub().resolves();
      const catalog = new Set(['run_tool_result_list', 'run_tool_result_read', 'workspace_shell']);
      const coordinator = new SubagentRunCoordinatorImpl(
        { assertExecutionBudgetActive: budget } as unknown as SubagentRepository,
        { getById: sinon.stub().resolves(run) } as unknown as RunRepository,
        {} as MessageRepository, sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService),
        { getByRunId: sinon.stub().resolves({ input }) } as unknown as RunExecutionSnapshotRepository,
        () => ({ names: () => catalog, resolveFunctions: names => new Set(names.filter(name => catalog.has(name))) }),
      );

      for (const name of ['run_tool_result_list', 'run_tool_result_read']) {
        await coordinator.assertToolAllowed('run', 'owner', name);
        await expect(coordinator.assertToolAllowed('run', 'other', name)).to.be.rejectedWith('not authorized');
      }

      await expect(coordinator.assertToolAllowed('run', 'owner', 'workspace_shell')).to.be.rejectedWith('not authorized');

      input.execution.durable = false;

      await expect(coordinator.assertToolAllowed('run', 'owner', 'run_tool_result_read')).to.be.rejectedWith('not authorized');
      input.execution.durable = true;
      catalog.delete('run_tool_result_read');

      await expect(coordinator.assertToolAllowed('run', 'owner', 'run_tool_result_read')).to.be.rejectedWith('not authorized');
      catalog.add('run_tool_result_read');
      budget.rejects(new Error('budget paused'));

      await expect(coordinator.assertToolAllowed('run', 'owner', 'run_tool_result_read')).to.be.rejectedWith('budget paused');
      budget.resolves();
      run.status = 'cancelled';

      await expect(coordinator.assertToolAllowed('run', 'owner', 'run_tool_result_read')).to.be.rejectedWith(OperationCancelledError);
    });
  }

  it('bounds joined context while retaining every canonical result reference and explicit truncation', async () => {
    const admissions = Array.from({ length: 1000 }, () => ({ runId: randomUUID(), subagentId: randomUUID() }));
    const workers = {
      list: sinon.stub().resolves({ items: [{ id: 'worker' }] }),
      getObservedRunIds: sinon.stub().resolves([]),
      listAdmissionPage: sinon.stub().resolves({ items: admissions.slice(0, 100) }),
      get: sinon.stub().callsFake(async (_user, id) => ({ id, name: 'Worker' })),
    };
    const coordinator = new SubagentRunCoordinatorImpl(
      workers as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => ({ id, userId: 'owner', status: 'completed', resultMessageId: 'message' })) } as unknown as RunRepository,
      { getMessage: sinon.stub().resolves({ content: [{ type: 'text', text: '\u0001'.repeat(20000) }] }) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService),
      {} as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }),
    );
    const result = await coordinator.getJoinObservation('parent', 'owner');

    expect(result.length).to.be.at.most(262_144);
    const entries = JSON.parse(result.slice(result.indexOf('\n') + 1)) as Array<Record<string, unknown>>;

    expect(entries).to.have.length(100);
    expect(entries.every(item => item.resultTruncated === true)).to.equal(true);

    for (const admission of admissions.slice(0, 100))
      expect(result).to.contain(`/runs/${admission.runId}/result`);

    const complete = await coordinator.getJoinObservation('parent', 'owner', undefined, { completeResults: true });
    const completeEntries = JSON.parse(complete.slice(complete.indexOf('\n') + 1)) as Array<Record<string, unknown>>;

    expect(complete.length).to.be.greaterThan(262_144);
    expect(completeEntries).to.have.length(100);
    expect(completeEntries.every(item => item.resultTruncated === false && item.result === '\u0001'.repeat(20000))).to.equal(true);
  });

  it('fits newest historical references and escaped text into residual space without changing current join data', async () => {
    const admissions = Array.from({ length: 100 }, (_, index) => ({
      runId: `child-${index}`, parentRunId: 'parent', subagentId: `worker-${index}`,
    }));
    const workers = {
      listAdmissionPage: sinon.stub().resolves({ items: admissions }),
      getAdmission: sinon.stub().callsFake(async (_user, id) => admissions.find(item => item.runId === id)),
      get: sinon.stub().callsFake(async (_user, id) => ({ id, name: 'Worker' })),
    };
    const coordinator = new SubagentRunCoordinatorImpl(workers as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => ({ id, userId: 'owner', status: 'completed', resultMessageId: id })) } as unknown as RunRepository,
      { getMessage: sinon.stub().resolves({ content: [{ type: 'text', text: '\u0001'.repeat(20000) }] }) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), {} as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set() }));

    for (const maximum of [0, 100, 1000, 10000]) {
      const observation = await coordinator.getJoinObservation('parent', 'owner', undefined, {
        includeObserved: true, maxObservationLength: maximum,
      });

      expect(observation.length).to.be.at.most(maximum);

      if (maximum < 1000) expect(observation).to.equal('');
      else {
        const entries = JSON.parse(observation.slice(observation.indexOf('\n') + 1)) as Array<{ runId: string; resultRef: string; resultTruncated: boolean }>;

        expect(entries[0].runId).to.equal('child-0');
        expect(entries.length).to.be.lessThan(100);
        expect(entries.every(item => item.resultRef === `/runs/${item.runId}/result` && item.resultTruncated)).to.equal(true);
      }
    }
  });

  it('revokes child tool authority immediately when its canonical parent requests cancellation', async () => {
    const parent = {
      id: 'parent',
      userId: 'owner',
      status: 'running',
      cancelRequestedAt: undefined as Date | undefined
    };
    const child = { id: 'child', userId: 'owner', status: 'running', parentRunId: 'parent' };
    const coordinator = new SubagentRunCoordinatorImpl({ assertExecutionBudgetActive: sinon.stub().resolves() } as unknown as SubagentRepository,
      { getById: sinon.stub().callsFake(async id => id === 'parent' ? parent : child) } as unknown as RunRepository,
      {} as MessageRepository, sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService),
      { getByRunId: sinon.stub().resolves({ input: { userId: 'owner', subagentBudget: true, tools: [{ name: 'write' }] } }) } as unknown as RunExecutionSnapshotRepository,
      () => ({ names: () => new Set(['write']), resolveFunctions: () => new Set(['write']) }));

    await coordinator.assertToolAllowed('child', 'owner', 'write');
    parent.cancelRequestedAt = new Date();

    await expect(coordinator.assertToolAllowed('child', 'owner', 'write')).to.be.rejectedWith(OperationCancelledError);
  });
});
