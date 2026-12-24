import { getBundledSubagentPromptTemplates } from '../../../prompts/GaiaPromptTemplateLoader.js';
import { SubagentTool } from '../../../ai/tools/implementations/subagents/SubagentTool.js';
import { acquireClaims, refreshClaims, verifyClaims } from './TeamResourceLeases.js';
import { KnexAgentTeamRepository } from './KnexAgentTeamRepository.js';
import { AgentTeamAppService, type TeamRequest } from '../../../../application/services/subagents/AgentTeamAppService.js';
import { taskFor } from '../../../../domain/services/subagents/AgentTeamPlan.js';
import type { TeamReceipt } from '../../../../domain/ports/repositories/subagents/AgentTeamRepository.js';
import type { ConversationRepository } from '../../../../domain/ports/repositories/conversations/ConversationRepository.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import type { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventSequenceGenerator } from '../../../../domain/services/runs/RunEventSequenceGenerator.js';
import type { RunEventBus } from '../../../../domain/services/runs/RunEventBus.js';
import type { TeamInput, TeamOperation } from '../../../../domain/models/subagents/AgentTeam.js';
import { up as teamUp } from '../../db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as continuityUp } from '../../db/knex/migrations/subagents/20261224000200_team_continuity.js';
import { up as teamDispatchUp } from '../../db/knex/migrations/subagents/20261224000100_team_dispatch.js';
import { up as waitUp, down as waitDown } from '../../db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import { up as inspectionUp } from '../../db/knex/migrations/runs/20261222000100_conversation_inspection.js';
import { up as usageUp } from '../../db/knex/migrations/subagents/20261025000100_add_subagent_usage_ledger.js';
import { up as namesUp, down as namesDown } from '../../db/knex/migrations/subagents/20261023000100_add_subagent_names.js';
import { up as progressUp } from '../../db/knex/migrations/subagents/20261022000200_add_subagent_progress.js';
import 'reflect-metadata';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexSubagentRepository } from './KnexSubagentRepository.js';
import { up as retainedUp, down as retainedDown } from '../../db/knex/migrations/subagents/20261021000200_add_retained_subagents.js';
import { up, down } from '../../db/knex/migrations/subagents/20261020000100_create_subagents.js';
import { up as schedulingUp, down as schedulingDown } from '../../db/knex/migrations/subagents/20261021000100_add_subagent_scheduling.js';
import { SubagentStateError, type Subagent } from '../../../../domain/models/subagents/Subagent.js';
import type { AdmitSubagentInput } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import sinon from 'sinon';
import { SubagentAppService } from '../../../../application/services/subagents/SubagentAppService.js';
import { SubagentDispatchService } from '../../../../application/services/subagents/SubagentDispatchService.js';
import { SubagentPolicyResolver } from '../../../../application/policies/subagents/SubagentPolicyResolver.js';
import { ConfigService } from '@gaia-framework/config';
import type { RunExecutionSnapshotRepository } from '../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { RunRepositoryImpl } from '../runs/RunRepositoryImpl.js';
import { SubagentRunCoordinatorImpl } from '../../../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { StartRunInput } from '../../../../domain/services/runs/RunEngine.js';
import { OperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';

describe('Subagent durable FIFO and root reservations (SQLite)', () => {
  let db: Knex;
  let repository: KnexSubagentRepository;
  const now = new Date('2026-10-20T10:00:00Z');
  const later = new Date(now.getTime() + 1000);

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', table => table.string('id').primary());
    await db.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('title');
      table.string('purpose');
      table.string('model');
      table.json('settings');
      table.json('tools');
      table.string('assistantId');
      table.timestamp('createdAt');
      table.timestamp('lastActivityAt');
    });
    await db.schema.createTable('conversation_participants', table => {
      table.string('conversationId');
      table.string('userId');
      table.string('participantType');
      table.string('role');
      table.timestamp('joinedAt');
    });
    await db.schema.createTable('conversation_participant_state', table => {
      table.string('conversationId');
      table.string('userId');
    });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('triggerMessageId');
      table.string('resultMessageId');
      table.string('errorCode');
      table.string('status');
      table.string('statusDetail');
      table.string('engineType');
      table.string('subagentId');
      table.string('parentRunId');
      table.string('rootRunId');
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
      table.timestamp('completedAt');
      table.timestamp('cancelRequestedAt');
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
    });
    await up(db);
    await schedulingUp(db);
    await retainedUp(db);
    await progressUp(db);
    await namesUp(db);
    await usageUp(db);
    await inspectionUp(db);
    await teamUp(db);
    await teamDispatchUp(db);
    await continuityUp(db);
    await waitUp(db);
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await db('runs').insert(['root', 'another-root'].map(id => ({ id, userId: 'owner', status: 'running', createdAt: now, updatedAt: now })));
    repository = new KnexSubagentRepository(db);
  });

  afterEach(async () => db.destroy());

  for (const operation of ['initialize', 'reserve', 'extend', 'read', 'getOrInitialize'] as const) {
    it(`rejects a malformed stored root ID before ${operation} can resolve another task budget`, async () => {
      await repository.initializeExecutionBudget('owner', 'another-root', { maxRequests: 1, maxConcurrent: 3, now });
      const before = await repository.getExecutionBudget('owner', 'another-root');

      await db('runs').where({ id: 'root' }).update({ rootRunId: Buffer.from('another-root') });
      const requests = {
        initialize: () => repository.initializeExecutionBudget('owner', 'root', { maxRequests: 2, maxConcurrent: 3, now }),
        reserve: () => repository.reserveModelRequest('owner', 'root', { outputTokens: 10, now }),
        extend: () => repository.extendExecutionBudget('owner', 'root', { idempotencyKey: 'malformed-root', expectedRevision: 0, limits: { maxRequests: 2 }, now }),
        read: () => repository.getExecutionBudget('owner', 'root'),
        getOrInitialize: () => repository.getOrInitializeExecutionBudget('owner', 'root', { maxConcurrent: 3, now }),
      };

      await expectCode(requests[operation](), 'not_found');
      expect(await repository.getExecutionBudget('owner', 'another-root')).to.deep.equal(before);
      expect(await db('subagent_usage_reservations')).to.have.length(0);
      expect(await db('subagent_budget_extensions')).to.have.length(0);
    });
  }

  it('captures a legacy policy once and reads its current limits without repeating initialization writes', async () => {
    await db('subagent_roots').insert({ rootRunId: 'root', userId: 'owner', maxConcurrent: 2, usagePolicyCaptured: false });
    const policy = { maxConcurrent: 3, maxRequests: 0, now };
    await expectCode(repository.reserveModelRequest('owner', 'root', { ...policy, outputTokens: 10 }), 'budget_exhausted');
    const captured = await repository.getOrInitializeExecutionBudget('owner', 'root', { ...policy, maxRequests: 99 });
    expect(captured.limits.maxRequests).to.equal(0);
    await expectCode(repository.getOrInitializeExecutionBudget('other', 'root', policy), 'not_found');
    await repository.extendExecutionBudget('owner', 'root', {
      idempotencyKey: 'increase-requests', expectedRevision: captured.revision, limits: { maxRequests: 1 }, now,
    });
    const sql: string[] = [];
    const observe = (event: { sql: string }) => sql.push(event.sql);
    db.on('query', observe);
    try {
      expect((await repository.getOrInitializeExecutionBudget('owner', 'root', policy)).limits.maxRequests).to.equal(1);
      expect(sql).to.have.length(1);
      await repository.reserveModelRequest('owner', 'root', { ...policy, outputTokens: 10 });
    } finally {
      db.off('query', observe);
    }
    expect(sql.some(query => /insert into .subagent_roots|set .usagePolicyCaptured/i.test(query))).to.equal(false);
    expect(sql.filter(query => /update .runs. set .updatedAt/i.test(query))).to.have.length(1);
  });

  it('joins every result across more than 100 assignments without duplicating acknowledged results or dropping canonical references', async () => {
    await repository.create(child(), input());

    for (let index = 0; index < 111; index++)
      await repository.admit(input('child', `result-${index}`));

    const ids = (await db('subagent_admissions').orderBy('sequence').select('runId')).map(row => String(row.runId));

    for (const [index, id] of ids.entries())
      await db('subagent_admissions').where({ runId: id }).update({ createdAt: new Date(now.getTime() + index) });

    await db('runs').whereIn('id', ids).update({ status: 'completed' });

    for (const id of ids)
      await repository.settleRun('owner', id, later);

    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.getById.callsFake(async id => (await db('runs').where({ id }).first()) ?? null);
    const coordinator = new SubagentRunCoordinatorImpl(repository, runs,
      { getMessage: sinon.stub().resolves(null) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), null!, () => ({ names: () => new Set() }));

    expect(await coordinator.getOutstandingChildRunIds('root', 'owner')).to.have.length(100);
    const first = await coordinator.getJoinSnapshot('root', 'owner');

    expect(first.completedChildRunIds).to.have.length(100);
    await coordinator.acknowledgeJoinResults('root', 'owner', first.completedChildRunIds);
    const second = await coordinator.getJoinSnapshot('root', 'owner');

    expect(second.completedChildRunIds).to.have.length(12);
    expect(new Set([...first.completedChildRunIds, ...second.completedChildRunIds]).size).to.equal(112);

    for (const id of ids)
      expect(first.observation + second.observation).to.contain(`/runs/${id}/result`);

    await coordinator.acknowledgeJoinResults('root', 'owner', second.completedChildRunIds);
    expect(await coordinator.getOutstandingChildRunIds('root', 'owner')).to.deep.equal([]);
    expect(await repository.beginParentFinalization('owner', 'root', later)).to.deep.equal({ kind: 'sealed' });

    const restored = await coordinator.getJoinObservation('root', 'owner', undefined, { includeObserved: true });
    const history = JSON.parse(restored.slice(restored.indexOf('\n') + 1)) as Array<{ runId: string; resultRef: string }>;
    expect(history.map(item => item.runId)).to.deep.equal(ids.slice(-100).reverse());
    expect(history.every(item => item.resultRef === `/runs/${item.runId}/result`)).to.equal(true);
    expect(await coordinator.getOutstandingChildRunIds('root', 'owner')).to.deep.equal([]);

    const withoutCurrent = await coordinator.getJoinObservation('root', 'owner', undefined, {
      includeObserved: true, excludeChildRunIds: [ids.at(-1)!],
    });
    expect(withoutCurrent).not.to.contain(`/runs/${ids.at(-1)}/result`);
    expect(withoutCurrent).to.contain(`/runs/${ids.at(-2)}/result`);
  });

  it('rebuilds acknowledged child results for recovery while the next join delivers only unobserved results', async () => {
    await repository.create(child(), input());
    await repository.admit(input('child', 'later-result'));
    const admissions = (await repository.listAdmissionPage({ userId: 'owner', parentRunId: 'root', limit: 100 })).items;
    const earlierId = admissions[0].runId;
    const laterId = admissions[1].runId;
    await db('runs').where({ id: earlierId }).update({ status: 'completed' });
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    runs.getById.callsFake(async id => {
      const run = await db('runs').where({ id }).first();
      return run ? { ...run, resultMessageId: id } : null;
    });
    const coordinator = new SubagentRunCoordinatorImpl(repository, runs,
      { getMessage: sinon.stub().callsFake(async id => ({ content: [{ type: 'text', text: `${id} retained result` }] })) } as unknown as MessageRepository,
      sinon.createStubInstance(SubagentAppService), sinon.createStubInstance(ConfigService), null!, () => ({ names: () => new Set() }));
    const first = await coordinator.getJoinSnapshot('root', 'owner');
    await coordinator.acknowledgeJoinResults('root', 'owner', first.completedChildRunIds);
    await db('runs').where({ id: laterId }).update({ status: 'completed' });

    const restored = await coordinator.getJoinObservation('root', 'owner', undefined, { includeObserved: true });
    expect(restored).to.contain(`${earlierId} retained result`).and.not.contain(`${laterId} retained result`);
    const next = await coordinator.getJoinSnapshot('root', 'owner');
    expect(next.completedChildRunIds).to.deep.equal([laterId]);
    expect(next.observation).not.to.contain(`${earlierId} retained result`);
    expect(await repository.getObservedRunIds('owner', 'root')).to.deep.equal([earlierId]);
  });

  it('pages acknowledged recovery history newest first across timestamp ties with exact owner and parent receipts', async () => {
    await repository.create(child(), input('child', 'a'));
    for (const id of ['b', 'c', 'd']) await repository.admit(input('child', id));
    await repository.create(child('other-parent-worker', 'another-root'), input('other-parent-worker', 'z'));
    await db('runs').whereIn('id', ['a', 'b', 'c', 'd', 'z']).update({ status: 'completed' });
    await repository.markObservedRunIds('owner', 'root', ['b', 'd']);
    await repository.markObservedRunIds('owner', 'another-root', ['z']);
    await db('subagent_observations').insert([
      { userId: 'other', parentRunId: 'root', childRunId: 'a' },
      { userId: 'owner', parentRunId: 'another-root', childRunId: 'c' },
    ]);
    const query = { userId: 'owner', parentRunId: 'root', limit: 1, observedOnly: true, newestFirst: true };
    const first = await repository.listAdmissionPage(query);
    const second = await repository.listAdmissionPage({ ...query, cursor: first.nextCursor });
    expect(first.items.map(item => item.runId)).to.deep.equal(['d']);
    expect(first.nextCursor).to.equal('d');
    expect(second.items.map(item => item.runId)).to.deep.equal(['b']);
    expect(second.nextCursor).to.be.undefined;
    expect((await repository.listAdmissionPage({ ...query, cursor: 'b' })).items).to.deep.equal([]);
    expect((await repository.listAdmissionPage({ ...query, userId: 'other' })).items).to.deep.equal([]);
    expect((await repository.listAdmissionPage({ ...query, parentRunId: 'another-root' })).items.map(item => item.runId)).to.deep.equal(['z']);
  });

  it('paginates owner history and cancels every queued assignment beyond 100 while preserving retained identity', async () => {
    await repository.create(child(), input());

    for (let index = 0; index < 111; index++)
      await repository.admit(input('child', `cancel-${index}`));

    expect((await repository.getAdmissionByParentInvocation('owner', 'root', 'cancel-0'))?.sequence).to.equal(2);
    expect((await repository.getAdmissionByParentInvocation('owner', 'root', 'cancel-110'))?.sequence).to.equal(112);
    expect(await repository.getAdmissionByParentInvocation('foreign', 'root', 'cancel-0')).to.be.undefined;
    expect(await repository.getAdmissionByParentInvocation('owner', 'another-parent', 'cancel-0')).to.be.undefined;
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.getById.callsFake(async id => (await db('runs').where({ id }).first()) ?? null);
    const admission = {
      cancel: sinon.stub().callsFake(async id => {
        await db('runs').where({ id }).update({ status: 'cancelled' });
      }),
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub()
    };
    const service = new SubagentAppService(repository, runs, null!, null!, admission, null!, null!, null!, null!, null!, null!);

    sinon.stub(service, 'publishState').resolves();
    const first = await service.listRuns('owner', 'child', 100);
    const second = await service.listRuns('owner', 'child', 100, first.nextCursor);

    expect(first.runs).to.have.length(100);
    expect(second.runs).to.have.length(12);
    expect(first.runs[0].id).to.equal('run-1');
    await service.stopCurrent('owner', 'child', 'run-1');
    expect(admission.cancel.firstCall.args[0]).to.equal('run-1');
    await service.cancelAssignments('owner', 'root');
    expect(admission.cancel.callCount).to.equal(112);
    expect(await db('subagent_admissions').whereNot('state', 'settled')).to.have.length(0);
    expect((await repository.get('owner', 'child'))?.lifecycle).to.equal('open');
  });

  it('delivers explicit wait result pages beyond 100 and does not mistake a page for complete assignment delivery', async () => {
    const workerId = '00000000-0000-4000-8000-000000000001';

    await repository.create(child(workerId), input(workerId));

    for (let index = 0; index < 111; index++)
      await repository.admit(input(workerId, `wait-result-${index}`));

    const ids = (await db('subagent_admissions').select('runId')).map(row => String(row.runId));

    await db('runs').whereIn('id', ids).update({ status: 'completed' });

    for (const id of ids)
      await repository.settleRun('owner', id, later);

    const service = sinon.createStubInstance(SubagentAppService);

    service.requireWorker.resolves((await repository.get('owner', workerId))!);
    service.requireWorkerParent.resolves();
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.getJoinObservation.callsFake(async (_run, _owner, requested) => JSON.stringify(requested));
    const wait = new SubagentTool(service, repository, coordinator, getBundledSubagentPromptTemplates()).getFunctions().find(tool => tool.schema.name === 'subagent_wait')!;
    const context = { userId: 'owner', runId: 'root', subagentCoordination: true as const };
    const first = await wait.handler({ subagentIds: [workerId] }, 'owner', undefined, context) as { kind: string; childRunIds: string[] };

    expect(first.kind).to.equal('progress');
    expect(first.childRunIds).to.have.length(100);
    await repository.markObservedRunIds('owner', 'root', first.childRunIds);
    const second = await wait.handler({ subagentIds: [workerId] }, 'owner', undefined, context) as { kind: string; childRunIds: string[] };

    expect(second.kind).to.equal('completed');
    expect(second.childRunIds).to.have.length(12);
    expect(new Set([...first.childRunIds, ...second.childRunIds]).size).to.equal(112);
    await repository.markObservedRunIds('owner', 'root', second.childRunIds);
    const replay = await wait.handler({ subagentIds: [workerId] }, 'owner', undefined, context) as { kind: string; childRunIds: string[] };

    expect(replay.kind).to.equal('completed');
    expect(replay.childRunIds).to.deep.equal([]);
  });

  it('rolls back exhausted assignment admission completely and admits the same worker and Run once after extension', async () => {
    await repository.initializeExecutionBudget('owner', 'root', { maxAdmissions: 0, maxConcurrent: 3, now });
    await expectCode(repository.create(child(), input()), 'budget_exhausted');
    expect(await db('subagents')).to.have.length(0);
    expect(await db('conversations')).to.have.length(0);
    expect(await db('subagent_admissions')).to.have.length(0);
    expect(await db('runs').where({ id: 'run-1' }).first()).to.be.undefined;
    expect((await repository.getExecutionBudget('owner', 'root'))?.admissionCount).to.equal(0);
    await repository.extendExecutionBudget('owner', 'root', {
      idempotencyKey: 'assignment-extension',
      expectedRevision: 0,
      limits: { maxAdmissions: 1 },
      now
    });
    const accepted = await repository.create(child(), input());
    const repeated = await repository.create(child(), input());

    expect(accepted.admission.runId).to.equal('run-1');
    expect(repeated.admission.runId).to.equal('run-1');
    expect(repeated.replayed).to.equal(true);
    expect(await db('subagent_admissions')).to.have.length(1);
  });

  it('persists unknown first-request capacity for audited extension before a physical request exists', async () => {
    const config = sinon.createStubInstance(ConfigService);

    config.getOptional.withArgs('runs.subagents.maxReservedInputTokens').returns(1000);
    config.getOptional.withArgs('runs.subagents.maxConcurrent').returns(5);
    const snapshots = {
      getByRunId: sinon.stub().resolves({
        input: {
          runId: 'root',
          userId: 'owner',
          model: 'unknown-model',
          trimmedMessageHistory: [],
          execution: { version: 1, durable: true, maxToolCallRounds: null }
        }
      }),
      save: sinon.stub()
    };
    const coordinator = new SubagentRunCoordinatorImpl(repository, null!, null!, sinon.createStubInstance(SubagentAppService),
      config, snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }),
      () => ({ getModels: async () => [] }) as never);

    await expectCode(coordinator.reserveModelRequest('root', 'owner', 10), 'budget_capacity_unknown');
    expect((await repository.getExecutionBudget('owner', 'root'))?.limits.maxReservedInputTokens).to.equal(1000);
    expect(await db('subagent_roots').first()).to.include({ maxConcurrent: 5, modelRequestCount: 0 });
    await repository.extendExecutionBudget('owner', 'root', {
      idempotencyKey: 'remove-unknown-cap',
      expectedRevision: 0,
      limits: { maxReservedInputTokens: null },
      now
    });
    await coordinator.reserveModelRequest('root', 'owner', 10);
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({ modelRequestCount: 1, unknownInputRequests: 1 });
  });

  it('persists a zero first-request policy for owner extension without charging usage, and captures configured concurrency', async () => {
    await expectCode(repository.reserveModelRequest('owner', 'root', { maxRequests: 0, maxConcurrent: 5, outputTokens: 10, now }), 'budget_exhausted');
    const paused = await repository.getExecutionBudget('owner', 'root');

    expect(paused?.limits.maxRequests).to.equal(0);
    expect(paused?.modelRequestCount).to.equal(0);
    expect(await db('subagent_roots').first()).to.include({ maxConcurrent: 5 });
    await repository.extendExecutionBudget('owner', 'root', { idempotencyKey: 'first-budget', expectedRevision: 0, limits: { maxRequests: 1 }, now });
    await repository.reserveModelRequest('owner', 'root', { maxRequests: 0, outputTokens: 10, now });
    expect((await repository.getExecutionBudget('owner', 'root'))?.modelRequestCount).to.equal(1);
  });

  it('holds the last request for the lead while allowing a worker to replay its previous reservation', async () => {
    await repository.create(child(), input(), { maxTotal: null, maxConcurrent: 3, maxDepth: 1, maxRequests: 2 });
    const budget = { teamLeadRequestReserve: 1, requestId: 'first', outputTokens: 1, now };
    const id = await repository.reserveModelRequest('owner', 'run-1', budget);
    const replacement = new KnexSubagentRepository(db);

    expect(await replacement.reserveModelRequest('owner', 'run-1', budget)).to.equal(id);
    await expectCode(replacement.reserveModelRequest('owner', 'run-1', { ...budget, requestId: 'next' }), 'budget_exhausted');
    await replacement.reserveModelRequest('owner', 'root', { outputTokens: 1, now });
    await expectCode(replacement.reserveModelRequest('owner', 'root', { outputTokens: 1, now }), 'budget_exhausted');
    expect((await db('subagent_roots').where({ rootRunId: 'root' }).first()).modelRequestCount).to.equal(2);
  });

  it('captures all delegation policy at assignment admission before the first model attempt', async () => {
    await repository.create(child(), input(), {
      maxTotal: null,
      maxConcurrent: 3,
      maxDepth: 1,
      maxRequests: 1,
      maxReservedOutputTokens: 20,
      maxReservedInputTokens: 50
    });
    await repository.reserveModelRequest('owner', 'run-1', {
      maxRequests: 100,
      maxReservedOutputTokens: 1000,
      maxReservedInputTokens: 5000,
      inputTokens: 30,
      outputTokens: 10,
      now
    });
    await expectCode(new KnexSubagentRepository(db).reserveModelRequest('owner', 'run-1',
      { maxRequests: 100, maxReservedOutputTokens: 1000, inputTokens: 1, outputTokens: 1, now }), 'budget_exhausted');
    expect((await repository.getExecutionBudget('owner', 'run-1'))?.limits).to.include({
      maxRequests: 1,
      maxReservedOutputTokens: 20, maxReservedInputTokens: 50
    });
  });

  it('uses explicitly covered frozen token pricing conservatively and replaces its estimate with reported billed cost', async () => {
    const pricing = {
      inputMicroUnitsPerMillion: 1_000_000,
      outputMicroUnitsPerMillion: 2_000_000,
      tokenPricingCoversAllUsage: true as const
    };
    const id = await repository.reserveModelRequest('owner', 'root', {
      pricing,
      inputTokens: 500,
      outputTokens: 100,
      costMicroUnits: 700,
      maxReservedCostMicroUnits: 800,
      now
    });

    await new KnexSubagentRepository(db).settleModelRequest('owner', 'root', id,
      { inputTokens: 50, cachedInputTokens: 40, outputTokens: 10, reasoningOutputTokens: 8 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedCostMicroUnits: 70,
      estimatedCostMicroUnits: 70,
      estimatedCostRequests: 1,
      unresolvedCostRequests: 1
    });
    await repository.settleModelRequest('owner', 'root', id, { inputTokens: 50, outputTokens: 10 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({ reservedCostMicroUnits: 70 });
    await repository.settleModelRequest('owner', 'root', id, { costMicroUnits: 45 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedCostMicroUnits: 45,
      estimatedCostMicroUnits: 0,
      estimatedCostRequests: 0,
      unresolvedCostRequests: 0
    });
  });

  it('keeps uncertain cost reserved without explicit full pricing coverage, including partial provider usage', async () => {
    const id = await repository.reserveModelRequest('owner', 'root', { inputTokens: 500, outputTokens: 100, costMicroUnits: 700, now });

    await repository.settleModelRequest('owner', 'root', id, { inputTokens: 50 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedCostMicroUnits: 700,
      reservedOutputTokens: 100,
      estimatedCostRequests: 0,
      unresolvedCostRequests: 1
    });
    await repository.settleModelRequest('owner', 'root', id, { outputTokens: 10 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedCostMicroUnits: 700,
      reservedOutputTokens: 10, unresolvedCostRequests: 1
    });
  });

  it('keeps queued children parked while the current parent awaits an authorized budget extension', async () => {
    await repository.create(child(), input());
    await db('runs').where({ id: 'root' }).update({ statusDetail: 'waiting_for_budget' });
    const scheduling = { maxConcurrent: 10, maxConcurrentPerUser: 10, userLimits: {} };

    expect(await repository.claimNextDispatch('paused', now, 10000, scheduling)).to.be.undefined;
    await db('runs').where({ id: 'root' }).update({ statusDetail: null });
    expect((await repository.claimNextDispatch('resumed', later, 10000, scheduling))?.admission.runId).to.equal('run-1');
  });

  it('settles actual totals once across replacement, retaining missing cost and releasing unused tokens', async () => {
    const budget = {
      requestId: 'attempt-1',
      maxRequests: 4,
      maxReservedInputTokens: 1000,
      maxReservedOutputTokens: 1000,
      maxReservedCostMicroUnits: 1000,
      inputTokens: 500,
      outputTokens: 300,
      costMicroUnits: 200,
      now
    };
    const id = await repository.reserveModelRequest('owner', 'root', budget);
    const replacement = new KnexSubagentRepository(db);

    expect(await replacement.reserveModelRequest('owner', 'root', budget)).to.equal(id);
    await replacement.settleModelRequest('owner', 'root', id, { inputTokens: 100, cachedInputTokens: 80, outputTokens: 50, reasoningOutputTokens: 30 });
    await replacement.settleModelRequest('owner', 'root', id, { inputTokens: 100, outputTokens: 50 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      modelRequestCount: 1,
      reservedInputTokens: 100,
      reservedOutputTokens: 50,
      reservedCostMicroUnits: 200
    });
    await replacement.settleModelRequest('owner', 'root', id, { costMicroUnits: 40 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({ reservedCostMicroUnits: 40 });
    await expectCode(replacement.settleModelRequest('owner', 'root', id, { outputTokens: 49 }), 'idempotency_conflict');
    await expectCode(replacement.reserveModelRequest('owner', 'root', { ...budget, inputTokens: 501 }), 'idempotency_conflict');
    await expectCode(replacement.settleModelRequest('other', 'root', id, { outputTokens: 50 }), 'not_found');
  });

  it('preserves ambiguous reservations after cancellation and accepts late provider usage without reopening work', async () => {
    const budget = { requestId: 'uncertain', outputTokens: 100, now };
    const id = await repository.reserveModelRequest('owner', 'root', budget);

    await db('runs').where({ id: 'root' }).update({ status: 'cancelled', cancelRequestedAt: later });
    await new KnexSubagentRepository(db).settleModelRequest('owner', 'root', id);
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedOutputTokens: 100,
      unknownInputRequests: 1, unknownCostRequests: 1
    });
    await repository.settleModelRequest('owner', 'root', id, { inputTokens: 8, outputTokens: 4 });
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({
      reservedInputTokens: 8,
      reservedOutputTokens: 4,
      unknownInputRequests: 0,
      unknownCostRequests: 1
    });
    expect(await repository.reserveModelRequest('owner', 'root', budget)).to.equal(id);
    await expectCode(repository.reserveModelRequest('owner', 'root', { ...budget, requestId: 'new' }), 'parent_closed');
    expect((await db('runs').where({ id: 'root' }).first()).status).to.equal('cancelled');
  });

  it('serializes independent child reservations and settlements without double counting', async () => {
    await repository.create(child(), input());
    const budget = { maxReservedOutputTokens: 100, outputTokens: 60, now };
    const root = await repository.reserveModelRequest('owner', 'root', { ...budget, requestId: 'root-call' });

    await repository.settleModelRequest('owner', 'root', root, { outputTokens: 20 });
    const replacement = new KnexSubagentRepository(db);
    const calls = await Promise.allSettled([
      repository.reserveModelRequest('owner', 'run-1', { ...budget, requestId: 'child-call' }),
      replacement.reserveModelRequest('owner', 'run-1', { ...budget, requestId: 'child-call' }),
    ]);

    expect(calls.every(call => call.status === 'fulfilled')).to.equal(true);
    const id = (calls[0] as PromiseFulfilledResult<string>).value;

    await Promise.all([repository.settleModelRequest('owner', 'run-1', id, { outputTokens: 30 }),
    replacement.settleModelRequest('owner', 'run-1', id, { outputTokens: 30 })]);
    expect(await repository.getExecutionBudget('owner', 'root')).to.include({ modelRequestCount: 2, reservedOutputTokens: 50 });
    expect(await db('subagent_usage_reservations')).to.have.length(2);
  });

  for (const status of ['completed', 'failed', 'cancelled', 'cancel_requested']) {
    it(`rejects new shared policy extensions after root ${status} while retaining exact audit replay`, async () => {
      await repository.create(child(), input());
      await repository.initializeExecutionBudget('owner', 'root', { maxRequests: 1, maxConcurrent: 3, now });
      const extension = { idempotencyKey: 'accepted-before-close', expectedRevision: 0, limits: { maxRequests: 2 }, now };
      const accepted = await repository.extendExecutionBudget('owner', 'run-1', extension);

      await db('runs').where({ id: 'root' }).update(status === 'cancel_requested'
        ? { cancelRequestedAt: later } : { status });
      const before = await repository.getExecutionBudget('owner', 'root');

      await expectCode(repository.extendExecutionBudget('owner', 'run-1', {
        idempotencyKey: 'new-after-close',
        expectedRevision: 1,
        limits: { maxRequests: 3 },
        now: later,
      }), 'parent_closed');
      expect(await repository.getExecutionBudget('owner', 'root')).to.deep.equal(before);
      expect(await new KnexSubagentRepository(db).extendExecutionBudget('owner', 'run-1', extension)).to.deep.equal(accepted);
      await expectCode(repository.extendExecutionBudget('other', 'run-1', extension), 'not_found');
      expect(await db('subagent_budget_extensions')).to.have.length(1);
    });
  }

  it('permits owner extension while the root is active and waiting for children', async () => {
    await repository.initializeExecutionBudget('owner', 'root', { maxRequests: 1, maxConcurrent: 3, now });
    await db('runs').where({ id: 'root' }).update({ statusDetail: 'waiting_for_subagents' });
    const updated = await repository.extendExecutionBudget('owner', 'root', {
      idempotencyKey: 'active-waiting',
      expectedRevision: 0,
      limits: { maxRequests: 2 },
      now,
    });

    expect(updated.limits.maxRequests).to.equal(2);
  });

  it('extends a frozen finite budget with owner authorization, revision control and immutable idempotent audit', async () => {
    await repository.reserveModelRequest('owner', 'root', { maxRequests: 1, maxReservedOutputTokens: 100, outputTokens: 10, now });
    await expectCode(repository.reserveModelRequest('owner', 'root', { maxRequests: 100, outputTokens: 10, now }), 'budget_exhausted');
    const extension = { idempotencyKey: 'extend-1', expectedRevision: 0, limits: { maxRequests: 2 }, now };
    const updated = await repository.extendExecutionBudget('owner', 'root', extension);

    expect(updated.revision).to.equal(1);
    expect(updated.limits.maxRequests).to.equal(2);
    expect(await new KnexSubagentRepository(db).extendExecutionBudget('owner', 'root', extension)).to.deep.equal(updated);
    await expectCode(repository.extendExecutionBudget('owner', 'root', { ...extension, idempotencyKey: 'stale' }), 'budget_revision_conflict');
    await expectCode(repository.extendExecutionBudget('owner', 'root', { ...extension, limits: { maxRequests: 3 } }), 'idempotency_conflict');
    await expectCode(repository.extendExecutionBudget('other', 'root', extension), 'not_found');
    await expectCode(repository.extendExecutionBudget('owner', 'root', { ...extension, expectedRevision: 1, idempotencyKey: 'shrink', limits: { maxRequests: 1 } }), 'budget_exhausted');
    await repository.reserveModelRequest('owner', 'root', { outputTokens: 10, now });
    expect(await db('subagent_budget_extensions')).to.have.length(1);
  });

  it('admits default unlimited calls and assignments beyond former lifetime bounds with bounded complete history pages', async () => {
    await repository.create(child(), input());
    const future = new Date(now.getTime() + 31 * 60 * 1000);

    for (let index = 0; index < 110; index++) {
      await repository.reserveModelRequest('owner', 'root', { outputTokens: 100000, now: future });
      await repository.admit({ ...input('child', `additional-${String(index).padStart(3, '0')}`), now: future });
    }

    expect(await repository.getExecutionBudget('owner', 'root')).to.include({ modelRequestCount: 110, admissionCount: 111 });
    expect((await repository.getExecutionBudget('owner', 'root'))?.limits).to.include({ maxRequests: null, maxAdmissions: null, deadlineAt: null, maxReservedOutputTokens: null });
    expect(await repository.listAdmissions('owner', 'child')).to.have.length(100);
    const first = await repository.listAdmissionPage({ userId: 'owner', subagentId: 'child', limit: 100 });
    const second = await repository.listAdmissionPage({ userId: 'owner', subagentId: 'child', limit: 100, cursor: first.nextCursor });

    expect(first.items).to.have.length(100);
    expect(second.items).to.have.length(11);
    expect(new Set([...first.items, ...second.items].map(item => item.runId)).size).to.equal(111);
    expect(second.nextCursor).to.be.undefined;
    await expectCode(repository.listAdmissionPage({ userId: 'other', limit: 100, cursor: first.nextCursor }), 'not_found');
  });

  it('adds usage policy inside a production-style SQLite transaction without cascading retained child data', async () => {
    const legacy = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    try {
      await legacy.raw('PRAGMA foreign_keys = ON');
      await legacy.schema.createTable('users', table => table.string('id').primary());
      await legacy.schema.createTable('conversations', table => table.string('id').primary());
      await legacy.schema.createTable('runs', table => table.string('id').primary());
      await up(legacy);
      await progressUp(legacy);
      await legacy('users').insert({ id: 'owner' });
      await legacy('conversations').insert({ id: 'child-conversation' });
      await legacy('runs').insert([{ id: 'root' }, { id: 'child-run' }]);
      await legacy('subagent_roots').insert({ rootRunId: 'root', userId: 'owner', maxAdmissions: 17, maxConcurrent: 5 });
      await legacy('subagents').insert({
        id: 'retained-worker',
        userId: 'owner',
        parentRunId: 'root',
        rootRunId: 'root',
        conversationId: 'child-conversation',
        configuration: JSON.stringify({ marker: 'preserved-private-configuration' }),
        spawnIdempotencyKey: 'original-spawn',
        lifecycle: 'open',
        revision: 7,
        createdAt: now,
        updatedAt: now
      });
      await legacy('subagent_admissions').insert({
        runId: 'child-run',
        subagentId: 'retained-worker',
        userId: 'owner',
        sequence: 1,
        content: JSON.stringify([{ type: 'text', text: 'Retained assignment' }]),
        idempotencyKey: 'original-assignment',
        requestHash: 'hash',
        state: 'settled',
        createdAt: now,
        updatedAt: now
      });
      await legacy('subagent_reports').insert({
        id: 'report',
        userId: 'owner',
        subagentId: 'retained-worker',
        childRunId: 'child-run',
        parentRunId: 'root',
        invocationId: 'invocation',
        sequence: 1,
        message: 'Retained progress',
        createdAt: now
      });
      await legacy('subagent_observations').insert({ userId: 'owner', parentRunId: 'root', childRunId: 'child-run' });
      const tables = ['subagents', 'subagent_admissions', 'subagent_reports', 'subagent_observations', 'conversations', 'runs'];
      const before = await Promise.all(tables.map(table => legacy(table).select('*')));

      await legacy.transaction(trx => usageUp(trx));
      expect(await Promise.all(tables.map(table => legacy(table).select('*')))).to.deep.equal(before);
      expect(await legacy.raw('PRAGMA foreign_key_check')).to.deep.equal([]);
      expect(await legacy('subagent_roots').first()).to.include({ maxAdmissions: 17, maxAdmissionsPolicy: 17, maxConcurrent: 5 });
    } finally {
      await legacy.destroy();
    }
  });

  it('preserves persisted finite legacy caps and requires explicit resolution of previously unstored request/output policy', async () => {
    const legacy = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    try {
      await legacy.schema.createTable('users', table => table.string('id').primary());
      await legacy.schema.createTable('runs', table => {
        table.string('id').primary();
        table.string('userId');
        table.string('rootRunId');
        table.string('parentRunId');
        table.string('status');
        table.timestamp('cancelRequestedAt');
        table.timestamp('updatedAt');
      });
      await up(legacy);
      await legacy('users').insert({ id: 'owner' });
      await legacy('runs').insert({ id: 'legacy-root', userId: 'owner', status: 'running', updatedAt: now });
      await legacy('subagent_roots').insert({
        rootRunId: 'legacy-root',
        userId: 'owner',
        maxAdmissions: 7,
        deadlineAt: later.getTime(),
        maxReservedInputTokens: 900,
        maxReservedCostMicroUnits: 250,
        reservedOutputTokens: 400,
        reservedInputTokens: 600,
        reservedCostMicroUnits: 200,
        modelRequestCount: 3
      });
      await usageUp(legacy);
      await legacy.schema.alterTable('runs', table => {
        table.string('conversationId');
        table.timestamp('createdAt');
      });
      await legacy.schema.createTable('run_execution_snapshots', table => table.string('runId').primary());
      await inspectionUp(legacy);
      const upgraded = new KnexSubagentRepository(legacy);
      const previous = await upgraded.getExecutionBudget('owner', 'legacy-root');

      expect(previous?.limits).to.include({
        maxAdmissions: 7,
        deadlineAt: later.getTime(),
        maxReservedInputTokens: 900,
        maxReservedCostMicroUnits: 250
      });
      expect(previous).to.include({ legacyUsagePolicyUnknown: true, reservedOutputTokens: 400, modelRequestCount: 3 });
      await expectCode(upgraded.reserveModelRequest('owner', 'legacy-root', { maxRequests: 1000, outputTokens: 1, inputTokens: 1, costMicroUnits: 1, now }), 'budget_capacity_unknown');
      await upgraded.extendExecutionBudget('owner', 'legacy-root', {
        idempotencyKey: 'resolve-policy',
        expectedRevision: 0,
        limits: { maxRequests: 5, maxReservedOutputTokens: 500 },
        now
      });
      await upgraded.reserveModelRequest('owner', 'legacy-root', { outputTokens: 20, inputTokens: 10, costMicroUnits: 5, now });
      expect(await upgraded.getExecutionBudget('owner', 'legacy-root')).to.include({
        legacyUsagePolicyUnknown: false,
        modelRequestCount: 4,
        reservedOutputTokens: 420,
        reservedInputTokens: 610,
        reservedCostMicroUnits: 205
      });
    } finally {
      await legacy.destroy();
    }
  });

  it('rejects non-string persisted Run IDs rather than coercing objects into authority IDs', async () => {
    await repository.create(child(), input());
    await db('subagents').where({ id: 'child' }).update({ currentRunId: Buffer.from('run-1') });
    let failure: unknown;

    try {
      await repository.get('owner', 'child');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error).with.property('message', 'Persisted subagent Run ID must be a string');
  });

  it('rejects non-string admission lineage without converting it into a parent authority ID', async () => {
    await repository.create(child(), input());
    await db('subagent_admissions').where({ subagentId: 'child' }).update({ parentRunId: Buffer.from('root') });
    let failure: unknown;

    try {
      await repository.listAdmissions('owner', 'child');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error).with.property('message', 'Persisted subagent Run ID must be a string');
  });

  it('rejects non-string parent conversation scope without coercing persisted bytes into an ID', async () => {
    await repository.create(child(), input());
    await db('subagents').where({ id: 'child' }).update({ parentConversationId: 'parent-conversation' });
    expect((await repository.get('owner', 'child'))?.parentConversationId).to.equal('parent-conversation');
    await db('subagents').where({ id: 'child' }).update({ parentConversationId: Buffer.from('parent-conversation') });
    let failure: unknown;

    try {
      await repository.get('owner', 'child');
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error).with.property('message', 'Persisted subagent conversation ID must be a string');
  });

  it('backfills names through the additive migration without losing retained context or admissions', async () => {
    await repository.create(child(), input());
    await db.raw('PRAGMA foreign_keys = ON');
    await namesDown(db);
    await namesUp(db);

    const restored = await repository.get('owner', 'child');

    expect(restored?.name).to.equal('Subagent child');
    expect(restored?.conversationId).to.equal('conversation-child');
    expect(restored?.configuration.instructions).to.equal('Authorized instructions');
    expect((await repository.listAdmissions('owner', 'child')).map(item => item.runId)).to.deep.equal(['run-1']);
  });

  it('preserves linked history when name migration runs inside the production migration transaction', async () => {
    await repository.create(child(), input());
    await namesDown(db);
    await db('subagent_reports').insert({
      id: 'report',
      userId: 'owner',
      subagentId: 'child',
      childRunId: 'run-1',
      parentRunId: 'root',
      invocationId: 'report-call',
      sequence: 1,
      message: 'Retained progress',
      createdAt: now
    });
    await db('subagent_observations').insert({ userId: 'owner', parentRunId: 'root', childRunId: 'run-1' });
    await db('subagent_report_receipts').insert({
      userId: 'owner',
      parentRunId: 'root',
      receiptId: 'wait-call',
      reportIds: JSON.stringify(['report'])
    });
    const tables = ['subagents', 'subagent_admissions', 'subagent_observations', 'subagent_reports', 'subagent_report_receipts', 'runs', 'conversations'];
    const before = await Promise.all(tables.map(table => db(table).select('*')));

    const migrationSource = {
      async getMigrations() {
        return ['required_worker_names'];
      },
      getMigrationName(name: string) {
        return name;
      },
      async getMigration() {
        return {
          up: async (transaction: Knex) => {
            expect((await transaction.raw('PRAGMA foreign_keys'))[0].foreign_keys).to.equal(1);
            await namesUp(transaction);
          },
          down: namesDown,
        };
      },
    };
    const migrationConfig = { migrationSource, tableName: 'worker_name_migration_test' };

    await db.migrate.latest(migrationConfig);

    expect((await repository.get('owner', 'child'))?.name).to.equal('Subagent child');
    const after = await Promise.all(tables.map(table => db(table).select('*')));

    for (let index = 0; index < tables.length; index++) {
      const rows = tables[index] === 'subagents' ? after[index].map(({ name: _name, ...row }) => row) : after[index];

      expect(rows, tables[index]).to.deep.equal(before[index]);
    }

    expect(await db.raw('PRAGMA foreign_key_check')).to.deep.equal([]);
    await expectCode(db('subagents').where({ id: 'child' }).update({ name: null }), 'SQLITE_CONSTRAINT_NOTNULL');

    await db.migrate.rollback(migrationConfig);
    expect(await Promise.all(tables.map(table => db(table).select('*')))).to.deep.equal(before);
    expect((await db.raw('PRAGMA foreign_keys'))[0].foreign_keys).to.equal(1);
    expect(await db.raw('PRAGMA foreign_key_check')).to.deep.equal([]);
  });

  it('keeps only accepted, pinned project evidence across runs and detaches on revocation', async () => {
    const teams = new KnexAgentTeamRepository(db);
    const roles = [{ key: 'analyst', name: 'Analyst' }];
    const projectId = 'project';
    const spec = { name: 'Audit', projectId, shareKnowledge: true, roles };
    const preset = (await teams.changePreset('owner', 'save', 'save', { preset: spec }))!;
    const knowledgeScope = { presetId: preset.id, projectId, revision: preset.revision };
    const base = { userId: 'owner', actor: 'owner' as const, knowledgeScope, idempotencyKey: 'plan', hash: 'plan' };
    const command = {
      kind: 'plan' as const, roles, objective: 'Check',
      limits: { maxTasks: 4, maxDependencies: 3, maxAttempts: 2, messaging: false, maxNotes: 4 },
      tasks: [{ key: 'A', role: 'analyst', instructions: 'Check', acceptance: 'Verified', dependsOn: [] }],
    };
    const first = await teams.execute({ ...base, rootRunId: 'root', command });
    expect('board' in first && first.board.knowledge).to.deep.equal([]);
    const source = {
      rootRunId: 'root', tasks: [
        { key: 'A', state: 'accepted', attempts: [{ childRunId: 'child' }], findings: [
          { key: 'proof', text: 'Public finding', mediaIds: ['secret'], artifactVersions: [{ key: 'chart', version: 1 }] }] },
        { key: 'B', state: 'blocked', findings: [{ key: 'draft', text: 'Private' }] },
      ], notes: [{ text: 'Private' }], artifacts: [
        { key: 'chart', version: 1, childRunId: 'child', text: 'Approved', title: 'Chart', mediaIds: ['secret'] },
        { key: 'chart', version: 2, childRunId: 'child', text: 'Private', title: 'Chart' },
      ],
    };
    await db('subagent_boards').where({ rootRunId: 'root' }).update({ status: 'complete', data: JSON.stringify(source), knowledgeAt: 100 });
    await expectCode(teams.execute({ ...base, rootRunId: 'another-root', command,
      knowledgeScope: { ...knowledgeScope, projectId: 'wrong' } }), 'team_revision_conflict');
    const second = await teams.execute({ ...base, rootRunId: 'another-root', command });
    expect('board' in second && second.board.knowledge).to.deep.equal([{ rootRunId: 'root', taskKey: 'A', key: 'proof', text: 'Public finding',
      artifacts: [{ key: 'chart', version: 1, text: 'Approved', title: 'Chart' }] }]);
    await teams.changePreset('owner', 'off', 'off', {
      id: preset.id, expectedRevision: preset.revision, preset: { name: 'Audit', projectId, roles },
    });
    expect(await db('subagent_boards').whereNotNull('knowledgePreset')).to.have.length(0);
  });

  it('coordinates shared readers and an exclusive writer across roots with expiry and owner fencing', async () => {
    const owner = { userId: 'owner', rootRunId: 'root' };
    const second = { ...owner, rootRunId: 'another-root' };
    for (const id of [owner, second])
      await db('subagent_boards').insert({ ...id, revision: 1, status: 'active', data: '{}' });
    await repository.create(child(), input());
    const base = { key: 'A', role: 'tester', instructions: 'Check', acceptance: 'Pass', dependsOn: [] };
    const reader = { ...base, readResources: ['screen'] };
    const writer = { ...base, resources: ['screen'] };
    const time = now.getTime();
    await db.transaction(trx => acquireClaims(trx, owner, 'run-1', reader, time));
    await db.transaction(trx => acquireClaims(trx, second, 'another-root', reader, time));
    await expectCode(db.transaction(trx => acquireClaims(trx, second, 'root', writer, time)), 'team_resource_busy');
    await refreshClaims(db, time + 70000);
    await verifyClaims(db, 'owner', 'run-1', 1, time + 125000);
    await expectCode(verifyClaims(db, 'other', 'run-1', 1, time + 125000), 'team_resource_lost');
    await db.transaction(trx => acquireClaims(trx, second, 'root', writer, time + 250000));
    await expectCode(verifyClaims(db, 'owner', 'run-1', 1, time + 250000), 'team_resource_lost');
    await expectCode(db.transaction(trx => acquireClaims(trx, owner, 'run-1', reader, time + 250000)), 'team_resource_busy');
  });

  it('commits admission with the matching plan revision and repairs a missed terminal settlement', async () => {
    const teams = new KnexAgentTeamRepository(db);
    const base = { userId: 'owner', rootRunId: 'root', actor: 'lead' as const };
    const limits = { maxTasks: 6, maxDependencies: 6, maxAttempts: 2, messaging: false, maxNotes: 4 };
    const spec = { role: 'tester', instructions: 'Reproduce', acceptance: 'Evidence' };
    await teams.execute({
      ...base, idempotencyKey: 'plan', hash: 'one',
      command: {
        kind: 'plan', limits, objective: 'Review', roles: [{ key: 'tester', name: 'Tester' }],
        tasks: [{ ...spec, key: 'A', dependsOn: [] }, { ...spec, key: 'B', dependsOn: ['A'] }],
      },
    });
    const assignment = { expectedTaskRevision: 2, expectedBindingRevision: 1, inputs: [] };
    const teamOperation: TeamOperation = {
      ...base, idempotencyKey: 'assign', hash: 'two', command: { kind: 'assign', key: 'A', assignment },
    };
    const admission = { ...input(), teamOperation };

    await repository.create(child(), admission);
    await repository.create(child(), admission);
    expect(await db('subagent_admissions')).to.have.length(1);
    expect(await teams.replay(teamOperation)).to.include({ childRunId: 'run-1', attempt: 1 });
    expect(await teams.get('other', 'root')).to.equal(undefined);
    const invalid = { ...input('extra', 'bad'), teamOperation: { ...teamOperation, idempotencyKey: 'bad' } };
    await expectCode(repository.create(child('extra'), invalid), 'team_revision_conflict');
    expect(await db('runs').where({ id: 'bad' })).to.have.length(0);
    expect(await repository.get('owner', 'extra')).to.equal(undefined);

    await db('runs').where('id', 'run-1').update({ status: 'completed', resultMessageId: 'evidence' });
    await repository.markObservedRunIds('owner', 'root', ['run-1']);
    const repaired = await teams.reconcilePending(5);
    expect(repaired).to.have.length(1);
    expect(await teams.reconcilePending(5)).to.have.length(0);
    expect(await db('subagent_board_pending')).to.have.length(0);
    const board = await teams.get('owner', 'root');
    expect(board?.tasks.map(task => task.state)).to.deep.equal(['review', 'waiting']);
    expect((await teams.get('owner', 'root'))?.revision).to.equal(board?.revision);

    await teams.execute({
      ...base, idempotencyKey: 'review', hash: 'three',
      command: { kind: 'decide', key: 'A', decision: {
        expectedTaskRevision: board!.tasks[0].revision, childRunId: 'run-1', attempt: 1,
        decision: 'accept', reason: 'Verified the result',
      } },
    });
    expect((await teams.get('owner', 'root'))?.tasks[1].state).to.equal('ready');
    const events = (await teams.events('owner', 'root', 0, 10)).items;
    expect(events).to.have.length(4);
    expect(events[0]).not.to.have.property('childRunId');
    for (const event of events.slice(1)) expect(event).to.include({ taskKey: 'A', childRunId: 'run-1', attempt: 1 });
  });

  describe('Agent Teams recovery with two concurrent workers', () => {
    const dependencies = { A: [], B: [], C: ['A'], D: ['B', 'C'] };
    const tasks = Object.entries(dependencies).map(([key, dependsOn]) => ({
      key, role: key, instructions: 'Investigate ' + key, acceptance: 'Document findings', dependsOn, allowMessages: true,
    }));
    const limits = { maxTasks: 4, maxDependencies: 3, maxAttempts: 2, messaging: true, maxNotes: 4 };
    const finding = { key: 'boundary', text: 'The range excludes its upper bound.' };

    it('reports the active limits and rejects a preset too large to plan', async () => {
      const service = openTeam();
      expect(await service.capabilities('owner')).to.deep.equal({ enabled: true, coordinationVersion: 2, messaging: true, limits, presets: [] });
      const roles = Array.from({ length: 5 }, (_, i) => ({ key: 'r' + i, name: 'Role ' + i }));
      await expectCode(service.preset('owner', 'large', { preset: { name: 'Large', roles } }), 'invalid_team_request');
    });

    // Keep assignment construction, admission, dispatch, review and finalization real.
    // The fixture supplies the saved preferences and the worker's terminal Run result.
    const telemetry = () => ({
      isEnabled: () => true,
      setGauge: sinon.stub(),
      incrementCounter: sinon.stub(),
      recordHistogram: sinon.stub(),
    });

    function openTeam(preset?: { roles: { key: string; name: string }[] }, diagnostics = telemetry(),
      publish = sinon.stub(), enabled = true) {
      const observer = diagnostics as unknown as MetricsService;
      repository = new KnexSubagentRepository(db, observer);
      const boards = new KnexAgentTeamRepository(db, observer);
      const config = sinon.createStubInstance(ConfigService);
      config.getOptional.withArgs('runs.subagents.teams.messaging').returns(true);
      const runs = sinon.createStubInstance(RunRepositoryImpl);
      runs.getById.callsFake(async id => (await db('runs').where({ id }).first()) ?? null);
      const policy = sinon.createStubInstance(SubagentPolicyResolver);
      policy.teamsEnabled.returns(enabled);
      policy.teamLimits.returns(limits);
      policy.isEnabled.returns(true);
      policy.resolveWorkerLimits.returns({ maxConcurrent: 2, maxTotal: 4 });
      policy.resolveConfiguration.returns(child().configuration);
      const snapshots = { getByRunId: sinon.stub().resolves({
        input: { userId: 'owner', conversationId: 'chat', subagentCoordination: true, agentTeam: { limits, preset } },
      }) } as unknown as RunExecutionSnapshotRepository;
      const chat = { userId: 'owner', delegation: { enabled: true, mode: 'team' } };
      const conversations = { getConversationById: sinon.stub().resolves(chat) } as unknown as ConversationRepository;
      const metrics = diagnostics as unknown as MetricsService;
      const events = { append: sinon.stub(), list: sinon.stub().resolves([]) } as unknown as RunEventRepository;
      const sequences = { initialize: sinon.stub(), next: sinon.stub().resolves(1) } as unknown as RunEventSequenceGenerator;
      const bus = { publish } as unknown as RunEventBus;
      const workers = new SubagentAppService(repository, runs, snapshots, null!, null!, config,
        events, sequences, bus, policy, metrics);
      const messages = { getMessage: sinon.stub().resolves({
        content: [{ type: 'reasoning_text', text: 'Metadata' }, { type: 'tool_invocation' }, { type: 'text', text: 'Private raw result' }],
      }) } as unknown as MessageRepository;

      return new AgentTeamAppService(boards, workers, snapshots, conversations, null!, policy, config,
        runs, messages, null!, metrics, () => ({ getModels: async () => [{ id: 'backup', supportsTools: true }] } as unknown as import('../../../../domain/services/models/ModelService.js').ModelService));
    }

    let service: AgentTeamAppService;
    const board = () => service.read('owner', 'root');
    const command = (request: TeamRequest, id: string) => service.command('owner', 'root', request, id, 'lead');

    async function assignment(key: string, inputs: TeamInput[] = []) {
      const task = taskFor(await board(), key);
      return {
        kind: 'assign' as const, key,
        assignment: { expectedTaskRevision: task.revision, expectedBindingRevision: 1, inputs },
      };
    }

    async function dispatch(request: Awaited<ReturnType<typeof assignment>>) {
      const receipt = await command(request, 'dispatch-' + request.key) as TeamReceipt;
      const instant = new Date();
      const lease = await repository.claimDispatch(receipt.subagentId, 'lease-' + request.key, instant, 10000);
      expect(lease?.admission.runId).to.equal(receipt.childRunId);
      expect(await repository.markRunning(lease!, instant)).to.equal(true);
      await db('runs').where({ id: receipt.childRunId }).update({ status: 'running', statusDetail: null });
      return receipt;
    }

    async function settle({ childRunId }: TeamReceipt, status = 'completed') {
      const resultMessageId = status === 'completed' ? 'result-' + childRunId : null;
      await db('runs').where({ id: childRunId }).update({ status, resultMessageId, completedAt: new Date() });
      await repository.settleRun('owner', childRunId, new Date());
      await repository.markObservedRunIds('owner', 'root', [childRunId]);
    }

    async function review(key: string, decision: 'accept' | 'abandon' = 'accept') {
      const task = taskFor(await board(), key);
      const attempt = task.attempts.at(-1);
      return command({
        kind: 'decide', key, decision: {
          expectedTaskRevision: task.revision, decision,
          attempt: attempt?.attempt, childRunId: attempt?.childRunId,
          reason: decision === 'accept' ? 'Verified evidence' : 'Unavailable source',
          ...(key === 'A' && { findings: [finding, { key: 'other', text: 'Unselected detail' }] }),
        },
      }, decision + '-' + key);
    }

    const plan = {
      kind: 'plan' as const, objective: 'Check ranges', tasks: [tasks[0]], roles: [{ key: 'A', name: 'Worker' }],
    };

    async function race(request: TeamRequest, id: string) {
      const [first, second] = await Promise.all([command(request, id), command(request, id)]);
      expect(second).to.deep.equal(first);
      expect(await command(request, id)).to.deep.equal(first);
      return first;
    }

    it('replays unordered JSON field maps without treating changed types as identical', async () => {
      service = openTeam();
      const count = { type: 'integer' as const };
      const ok = { type: 'boolean' as const };
      const create = (properties: Record<string, typeof count | typeof ok>) => service.preset('owner', 'stable', {
        preset: { name: 'Review', roles: plan.roles, tasks: [{ ...tasks[0], resultSchema: { type: 'object', properties, required: ['count'] } }] },
      });
      const first = await create({ ok, count });
      expect(await create({ count, ok })).to.deep.equal(first);
      await expectCode(create({ count: ok, ok }), 'team_idempotency_conflict');
    });

    for (const failure of ['provider_unavailable', 'provider_rate_limited', 'provider_timeout', 'provider_request_rejected', 'after_tool']) {
      it('checks fallback eligibility on recovery for ' + failure, async () => {
        await db.schema.createTable('tool_invocations', table => table.string('runId'));
        const roles = [{ ...plan.roles[0], fallbackModels: ['backup'] }];
        service = openTeam({ roles });
        await service.command('owner', 'root', { ...plan, roles, strategy: 'hybrid' }, 'start');
        const first = (await board()).tasks[0].attempts[0];
        const runId = first.childRunId;
        await db('subagent_model_requests').insert({ runId, userId: 'owner', requestCount: 1 });
        if (failure === 'after_tool') await db('tool_invocations').insert({ runId });
        await db('runs').where({ id: runId }).update({ errorCode: failure === 'after_tool' ? 'provider_timeout' : failure });
        await settle({ ...first, key: 'A' }, 'failed');
        service = openTeam({ roles });
        await service.repair();
        await service.repair();
        const result = (await board()).tasks[0];
        if (['after_tool', 'provider_request_rejected'].includes(failure)) {
          expect(result.state).to.equal('blocked');
          expect(result.attempts).to.have.length(1);
        } else {
          expect(result.attempts).to.have.length(2);
          expect(result.attempts[1]).to.include({ model: 'backup', fallbackReason: failure });
          expect(result.attempts[1].subagentId).to.equal(first.subagentId);
        }
      });
    }

    it('advances a completed exact match after a restart, without model polling', async () => {
      service = openTeam();
      await service.command('owner', 'root', {
        ...plan, strategy: 'automatic', tasks: [{ ...tasks[0], expectedResult: 'Private raw result' }],
      }, 'auto');
      const attempt = (await board()).tasks[0].attempts[0];
      await settle({ ...attempt, key: 'A' });
      service = openTeam();
      await service.repair();
      await service.repair();
      expect((await board()).tasks[0].state).to.equal('accepted');
      expect(await db('subagent_boards').whereNotNull('dispatchRevision')).to.have.length(0);
    });

    it('schedules a hybrid plan once, even when the create command is replayed', async () => {
      service = openTeam();
      const create = { ...plan, strategy: 'hybrid' as const };
      const first = await service.command('owner', 'root', create, 'auto');
      const again = await service.command('owner', 'root', create, 'auto');
      expect(again).to.deep.equal(first);
      const actual = await board();
      expect(actual.tasks[0].state).to.equal('assigned');
      expect(actual.tasks[0].attempts).to.have.length(1);
    });

    it('rejects stale scheduler commands when the owner switches to lead control', async () => {
      service = openTeam();
      await service.command('owner', 'root', { ...plan, strategy: 'lead' }, 'manual');
      const request = await assignment('A');
      await expectCode(service.command('owner', 'root', request, 'late', 'scheduler'), 'team_revision_conflict');
      expect((await board()).tasks[0].attempts).to.be.empty;
      const receipt = await service.command('owner', 'root', request, 'manual-A') as TeamReceipt;
      await settle(receipt);
      const task = (await board()).tasks[0];
      await expectCode(service.command('owner', 'root', { kind: 'decide', key: 'A', decision: {
        expectedTaskRevision: task.revision, attempt: 1, childRunId: receipt.childRunId,
        decision: 'accept', reason: 'Stale verification',
      } }, 'late-review', 'scheduler'), 'team_revision_conflict');
      expect((await board()).tasks[0].state).to.equal('review');
    });

    it('requires owner decisions in supervised mode even for an otherwise authorized lead', async () => {
      service = openTeam();
      await service.command('owner', 'root', { ...plan, strategy: 'supervised' }, 'supervised');
      await expectCode(command(await assignment('A'), 'lead'), 'team_revision_conflict');
      expect((await board()).tasks[0].attempts).to.be.empty;
      const result = await service.command('owner', 'root', await assignment('A'), 'owner') as TeamReceipt;
      await settle(result);
      await expectCode(review('A'), 'team_revision_conflict');
      expect((await board()).tasks[0].state).to.equal('review');
    });

    it('pins an artifact to the accepted revision, checks the attempt and rejects stale publication', async () => {
      service = openTeam();
      await command({ ...plan, tasks: [{ ...tasks[0], requiredArtifacts: ['proof'] }] }, 'plan');
      const receipt = await dispatch(await assignment('A'));
      const publish = { kind: 'publish' as const, runId: receipt.childRunId, key: 'proof', title: 'Evidence',
        text: 'First', expectedVersion: 0, mediaIds: [] };
      await service.workerCommand('owner', 'v1', publish);
      await expectCode(service.workerCommand('owner', 'stale', publish), 'team_revision_conflict');
      await service.workerCommand('owner', 'v2', { ...publish, expectedVersion: 1, text: 'Updated' });
      await settle(receipt);
      await expectCode(review('A'), 'team_evidence_missing');
      const task = (await board()).tasks[0];
      await command({ kind: 'decide', key: 'A', decision: {
        decision: 'accept', reason: 'Verified', attempt: 1, childRunId: receipt.childRunId,
        expectedTaskRevision: task.revision, findings: [{ ...finding, artifactKeys: ['proof'] }],
      } }, 'verified');
      expect((await board()).tasks[0].findings?.[0].artifactVersions).to.deep.equal([{ key: 'proof', version: 2 }]);
    });

    it('samples held work separately and clears the backlog after completion', async () => {
      const metrics = telemetry();
      const sampler = new KnexAgentTeamRepository(db, metrics as unknown as MetricsService);
      service = openTeam(undefined, metrics);

      const sample = async () => {
        metrics.setGauge.resetHistory();
        await sampler.sampleHealth();
      };

      const gauge = (name: string, value: number, state: string) => {
        sinon.assert.calledWith(metrics.setGauge, 'gaia.agent_teams.' + name, value, { state });
      };

      await command(plan, 'plan');
      await sample();
      gauge('backlog', 1, 'ready_unpaused');
      gauge('age_known', 1, 'ready');

      await db('runs').where({ id: 'root' }).update({ statusDetail: 'waiting_for_approval' });
      await sample();
      gauge('backlog', 1, 'ready');
      gauge('backlog', 0, 'ready_unpaused');

      await db('runs').where({ id: 'root' }).update({ statusDetail: null });
      const worker = await dispatch(await assignment('A'));
      await sample();
      gauge('workers', 1, 'running');
      gauge('backlog', 0, 'ready');
      gauge('backlog', 1, 'assigned');

      await db('runs').where({ id: worker.childRunId }).update({ statusDetail: 'cancelling' });
      await sample();
      gauge('workers', 1, 'cancelling');
      gauge('workers', 0, 'queued');
      gauge('backlog', 0, 'queued_unpaused');

      await db('runs').where({ id: worker.childRunId }).update({ statusDetail: null });
      await settle(worker);
      await service.repair();
      await sample();
      gauge('backlog', 1, 'review');
      await review('A');
      await sample();
      gauge('backlog', 1, 'finalizing');
      await repository.beginParentFinalization('owner', 'root', new Date(), {
        eventId: 'finished', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
      });
      await sample();
      gauge('backlog', 1, 'finalizing');

      await db('runs').where({ id: 'root' }).update({ status: 'completed' });
      await service.repair();
      await service.repair();
      await sample();
      gauge('backlog', 0, 'finalizing');
      sinon.assert.calledWith(metrics.setGauge, 'gaia.agent_teams.active', 0);
      expect(metrics.incrementCounter.withArgs('gaia.agent_teams.completed', 1, { outcome: 'complete' }).callCount).to.equal(1);
      sinon.assert.calledWith(metrics.recordHistogram, 'gaia.agent_teams.phase.duration', sinon.match.number, { phase: 'finalization' });
    });

    it('reports committed note retrieval once per message and unread notes on worker completion', async () => {
      const metrics = telemetry();
      service = openTeam(undefined, metrics);
      await command({
        ...plan, tasks: tasks.slice(0, 2), roles: [...plan.roles, { key: 'B', name: 'Second' }],
      }, 'plan');

      const a = await dispatch(await assignment('A'));
      const b = await dispatch(await assignment('B'));
      const note = { to: 'B', text: 'Private note' };
      await service.notes('owner', a.childRunId, 'first', note);
      await service.notes('owner', a.childRunId, 'first', note);
      await service.notes('owner', b.childRunId, 'check');
      await service.notes('owner', b.childRunId, 'check');
      await service.notes('owner', b.childRunId, 'empty');
      await service.notes('owner', b.childRunId, 'second', { ...note, to: 'A' });
      await settle(a);
      await service.repair();

      const messages = metrics.incrementCounter.withArgs('gaia.agent_teams.messages');
      expect(messages.args.map(args => args.slice(1))).to.deep.equal([
        [1, { outcome: 'queued' }],
        [1, { outcome: 'retrieved' }],
        [1, { outcome: 'queued' }],
        [1, { outcome: 'unretrieved' }],
      ]);
      expect(metrics.incrementCounter.withArgs('gaia.agent_teams.empty_inboxes', 1).callCount).to.equal(1);
      sinon.assert.calledWith(metrics.recordHistogram, 'gaia.agent_teams.phase.duration', sinon.match.number, { phase: 'retrieval' });
      expect(JSON.stringify(metrics.incrementCounter.args)).not.to.contain(note.text);
    });

    it('counts each committed command once across races, sequential replays and a genuine worker retry', async () => {
      const metrics = telemetry();
      const publish = sinon.stub();
      service = openTeam(undefined, metrics, publish);
      await race(plan, 'plan');
      const request = await assignment('A');
      await race(request, 'dispatch-A');
      const first = await dispatch(request);
      await settle(first);
      const task = taskFor(await board(), 'A');
      await race({ kind: 'decide', key: 'A', decision: {
        expectedTaskRevision: task.revision, childRunId: first.childRunId, attempt: 1,
        decision: 'revise', reason: 'Check upper bound',
      } }, 'revise');
      const retry = await assignment('A');
      retry.assignment.expectedBindingRevision = 2;
      const next = await race(retry, 'retry') as TeamReceipt;
      expect(next.attempt).to.equal(2);
      expect(next.subagentId).to.equal(first.subagentId);
      expect(next.childRunId).not.to.equal(first.childRunId);
      expect(taskFor(await board(), 'A').attempts).to.have.length(2);
      const count = (name: string) => metrics.incrementCounter.withArgs('gaia.agent_teams.' + name).callCount;
      expect(count('commands')).to.equal(4);
      expect(count('decisions')).to.equal(1);
      expect(count('retries')).to.equal(1);
      expect(count('rejected')).to.equal(0);
      expect(metrics.recordHistogram.withArgs('gaia.agent_teams.command.duration').callCount).to.equal(4);
      expect(metrics.recordHistogram.withArgs('gaia.agent_teams.phase.duration').callCount).to.equal(3);
      expect(publish.callCount).to.equal(6);
    });

    it('keeps a committed receipt available when notification and diagnostic publishing both fail', async () => {
      const metrics = telemetry();
      metrics.incrementCounter.throws(new Error('metrics unavailable'));
      const publish = sinon.stub().rejects(new Error('event bus unavailable'));
      service = openTeam(undefined, metrics, publish);
      const saved = await command(plan, 'plan');
      expect(await command(plan, 'plan')).to.deep.equal(saved);
      sinon.assert.calledOnce(publish);
      sinon.assert.calledWith(metrics.incrementCounter, 'gaia.agent_teams.notification_failures');
    });

    it('counts rejected validations and policy checks once and preserves errors when telemetry is down', async () => {
      const metrics = telemetry();
      metrics.incrementCounter.throws(new Error('diagnostic failure'));
      metrics.recordHistogram.throws(new Error('diagnostic failure'));
      service = openTeam(undefined, metrics, sinon.stub(), false);
      await expectCode(command(plan, 'disabled'), 'team_disabled');
      const publish = sinon.stub();
      service = openTeam(undefined, metrics, publish);
      await expectCode(command({ ...plan, roles: [{ key: 'A', name: 'X' }, { key: 'A', name: 'Y' }] }, 'duplicate'),
        'invalid_team_request');
      await command(plan, 'start');
      const receipt = await dispatch(await assignment('A'));
      await settle(receipt);
      await service.repair();
      await review('A');
      expect(taskFor(await board(), 'A').state).to.equal('accepted');
      await expectCode(command(plan, 'second'), 'team_revision_conflict');
      expect(metrics.incrementCounter.withArgs('gaia.agent_teams.rejected').callCount).to.equal(3);
      sinon.assert.calledWith(metrics.recordHistogram, 'gaia.agent_teams.phase.duration');
      sinon.assert.called(publish);
    });

    it('preserves the preset role on edits and rejects a different specialist', async () => {
      service = openTeam({ roles: [{ key: 'A', name: 'Pinned analyst' }] });
      await command({
        kind: 'plan', objective: 'Check ranges', tasks: [tasks[0]], roles: [{ key: 'A', name: 'Worker' }],
      }, 'plan');

      const expectedRevision = (await board()).revision;
      await expectCode(command({
        kind: 'edit', expectedRevision, roles: [{ key: 'A', name: 'Worker', assistantId: 'other' }],
      }, 'replace-specialist'), 'team_revision_conflict');

      await command({ kind: 'edit', expectedRevision, roles: [{ key: 'A', name: 'Renamed' }] }, 'edit');
      expect((await board()).roles[0].name).to.equal('Pinned analyst');
    });

    async function startAndRecover() {
      await db('runs').where({ id: 'root' }).update({ conversationId: 'chat' });
      service = openTeam();
      await command({ kind: 'plan', objective: 'Check ranges', tasks,
        roles: tasks.map(({ key }) => ({ key, name: 'Analyst ' + key })) }, 'plan');
      const a = await dispatch(await assignment('A'));
      const b = await dispatch(await assignment('B'));
      await settle(a);
      const pending = await board();
      expect(pending.tasks.map(task => task.state)).to.deep.equal(['review', 'assigned', 'waiting', 'waiting']);
      expect(taskFor(pending, 'A').attempts[0].result).to.equal('Private raw result');
      await expectCode(command(await assignment('C'), 'early-C'), 'team_dependencies_pending');
      await review('A');
      const accepted = taskFor(await board(), 'A');
      const source = { taskKey: 'A', revision: accepted.revision, findingKey: finding.key };
      await expectCode(command(await assignment('C', [{ ...source, revision: source.revision - 1 }]), 'stale-C'),
        'team_revision_conflict');
      const c = await dispatch(await assignment('C', [source]));
      const admission = await repository.getAdmission('owner', c.childRunId);
      const text = JSON.stringify(admission?.content);
      expect(text).to.contain(finding.text).and.not.to.contain('Private raw result').and.not.to.contain('Unselected detail');
      expect(await db('subagent_roots').first()).to.include({ activeCount: 2, admissionCount: 3 });
      const note = { to: 'C', text: 'Please check the lower bound too.' };
      await service.notes('owner', b.childRunId, 'send', note);
      service = openTeam();
      const restored = await board();
      expect(restored.tasks.map(task => task.state)).to.deep.equal(['accepted', 'assigned', 'assigned', 'waiting']);
      expect(taskFor(restored, 'C').attempts[0].inputs).to.deep.equal([source]);
      expect(await service.notes('owner', b.childRunId, 'sender-inbox')).to.deep.equal({ notes: [] });
      expect(await service.notes('owner', c.childRunId, 'inbox')).to.deep.equal({ notes: [{ from: 'B', text: note.text }] });
      expect(await service.notes('owner', c.childRunId, 'next-inbox')).to.deep.equal({ notes: [] });
      await settle(c);
      await review('C');
      await expectCode(command(await assignment('D'), 'early-D'), 'team_dependencies_pending');
      return b;
    }

    async function finish(expected: 'complete' | 'partial') {
      const completion = { eventId: 'answer', message: {
        role: 'assistant' as const, content: [{ type: 'text' as const, text: expected === 'complete' ? 'Done' : 'B and D unavailable' }],
      } };
      expect(await repository.beginParentFinalization('owner', 'root', new Date(), completion))
        .to.deep.equal({ kind: 'sealed', completion });
      service = openTeam();
      expect(await repository.recoverFinalization('owner', 'root')).to.deep.equal({ kind: 'sealed', completion });
      await db('runs').where({ id: 'root' }).update({ status: 'completed' });
      await service.repair();
      const final = await board();
      expect(final.status).to.equal(expected);
      expect(await db('subagent_board_pending')).to.have.length(0);
      await service.repair();
      expect((await board()).sequence).to.equal(final.sequence);
      return final;
    }

    it('continues C with only the selected evidence from A while B runs, then admits D exactly once', async () => {
      const b = await startAndRecover();
      await settle(b);
      await expectCode(command(await assignment('D'), 'unreviewed-D'), 'team_dependencies_pending');
      await review('B');
      const request = await assignment('D');
      const d = await dispatch(request);
      service = openTeam();
      expect(await command(request, 'dispatch-D')).to.deep.equal(d);
      await expectCode(command(request, 'duplicate-D'), 'team_revision_conflict');
      await expectCode(command({ ...request, key: 'A' }, 'dispatch-D'), 'team_idempotency_conflict');
      expect(await db('subagent_admissions')).to.have.length(4);
      const active = await board();
      const attempts = taskFor(active, 'D').attempts;
      expect(attempts).to.have.length(1);
      expect(attempts[0].prerequisites).to.deep.equal(['B', 'C'].map(key => ({ key, revision: taskFor(active, key).revision })));
      await settle(d);
      await review('D');
      const final = await finish('complete');
      expect(final.tasks.map(task => task.state)).to.deep.equal(['accepted', 'accepted', 'accepted', 'accepted']);
      expect(await db('subagent_roots').first()).to.include({ activeCount: 0, admissionCount: 4 });
    });

    it('requires explicit abandonment of failed B and its dependent D before sealing a partial answer', async () => {
      const b = await startAndRecover();
      await settle(b, 'failed');
      await expectCode(review('B'), 'team_revision_conflict');
      await review('B', 'abandon');
      expect(taskFor(await board(), 'D')).to.include({ state: 'blocked', reason: 'Prerequisite B was abandoned.' });
      const proposal = { eventId: 'premature', message: {
        role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Done' }],
      } };
      expect(await repository.beginParentFinalization('owner', 'root', new Date(), proposal))
        .to.have.property('kind', 'needs_decision');
      expect((await db('subagent_roots').first()).admissionClosedAt).to.be.null;
      await review('D', 'abandon');
      const final = await finish('partial');
      expect(final.tasks.map(task => task.state)).to.deep.equal(['accepted', 'abandoned', 'accepted', 'abandoned']);
      expect(taskFor(final, 'D').attempts).to.be.empty;
      expect(await db('subagent_roots').first()).to.include({ activeCount: 0, admissionCount: 3 });
    });
  });

  function child(id = 'child', rootRunId = 'root'): Subagent {
    return {
      id,
      name: 'Authentication reviewer',
      userId: 'owner',
      parentRunId: rootRunId,
      rootRunId,
      conversationId: `conversation-${id}`,
      configuration: { model: 'model', tools: [], instructions: 'Authorized instructions' },
      lifecycle: 'open',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
  }

  function input(subagentId = 'child', runId = 'run-1', key = runId): AdmitSubagentInput {
    return {
      userId: 'owner',
      subagentId,
      runId,
      content: [{ type: 'text', text: runId }],
      idempotencyKey: key,
      requestHash: 'hash',
      now
    };
  }

  async function expectCode(action: Promise<unknown>, code: string): Promise<void> {
    try {
      await action;
    } catch (error) {
      expect(error).to.have.property('code', code);

      return;
    }

    throw new Error(`Expected ${code}`);
  }

  it('retains the complete initial assignment in owned detail before dispatch and after closing queued work', async () => {
    const assignment = ('Original assignment with exact spacing.\n  Keep this line.\n').repeat(24);

    await repository.create(child(), { ...input(), content: [{ type: 'text', text: assignment }] });
    await repository.admit({
      ...input('child', 'follow-up'),
      content: [{ type: 'text', text: 'A queued follow-up must not replace the original assignment.' }]
    });
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.getById.callsFake(async id => {
      const row = await db('runs').where({ id }).first();

      return row ? { ...row, createdAt: now, updatedAt: now } : null;
    });
    const service = new SubagentAppService(repository, runs, null!, null!, null!, null!, null!, null!, null!, null!, null!);

    const queued = await service.get('owner', 'child');

    expect(queued.assignment).to.equal(assignment);
    expect(queued.task).to.equal('A queued follow-up must not replace the original assignment.');
    expect(queued.name).to.equal('Authentication reviewer');
    expect((await service.list('owner', 'root')).subagents[0]).not.to.have.property('assignment');
    await expectCode(service.get('other', 'child'), 'subagent_not_found');
    expect(await db.schema.hasTable('messages')).to.equal(false);
    expect(await db('run_execution_snapshots')).to.have.length(0);

    await repository.close('owner', 'child', later);

    const closed = await service.get('owner', 'child');

    expect(closed.state).to.equal('closed');
    expect(closed.assignment).to.equal(assignment);
    expect((await repository.listAdmissions('owner', 'child')).every(item => item.state === 'settled')).to.equal(true);
    expect(await db('run_execution_snapshots')).to.have.length(0);
    await expectCode(service.get('other', 'child'), 'subagent_not_found');
  });

  it('atomically creates private Conversation, owner state, queued Run and durable admission', async () => {
    const result = await repository.create(child(), input());

    expect(result.admission.sequence).to.equal(1);
    expect(result.subagent.latestRunId).to.equal('run-1');
    expect(await db('conversations').first()).to.include({ purpose: 'subagent', userId: 'owner' });
    expect(await db('conversation_participants').first()).to.include({ role: 'owner', userId: 'owner' });
    expect(await db('conversation_participant_state').first()).to.include({ userId: 'owner' });
    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ status: 'queued', statusDetail: 'queued_subagent', rootRunId: 'root' });
    expect(await repository.get('other', 'child')).to.be.undefined;
    expect(await repository.getByConversationId('other', 'conversation-child')).to.be.undefined;
    expect(await repository.getByRunId('other', 'run-1')).to.be.undefined;
    expect((await repository.getByRunId('owner', 'run-1'))?.id).to.equal('child');
    const retry = await repository.create(child('retry'), input('retry', 'different-run', 'run-1'));

    expect(retry.replayed).to.equal(true);
    expect(retry.subagent.id).to.equal('child');
    expect(retry.admission.runId).to.equal('run-1');
    expect(await db('subagent_roots').first()).to.include({ totalCount: 1 });
  });

  async function scheduledChild(id: string, userId: string, rootRunId: string): Promise<void> {
    await db('runs').insert({ id: rootRunId, userId, status: 'running', createdAt: now, updatedAt: now })
      .onConflict('id').ignore();
    await repository.create({ ...child(id, rootRunId), userId }, { ...input(id, `run-${id}`), userId },
      { maxConcurrent: 10, maxTotal: 100, maxDepth: 1 });
  }

  it('shares system and per-user capacity across separate roots without rejecting queued assignments', async () => {
    for (const [id, user, root] of [['a', 'owner', 'root'], ['b', 'owner', 'another-root'],
    ['c', 'owner', 'root'], ['d', 'other', 'other-root'], ['e', 'other', 'other-root']]) {
      await scheduledChild(id, user, root);
    }

    const policy = { maxConcurrent: 3, maxConcurrentPerUser: 2, userLimits: {} };
    const leases = [];

    for (let index = 0; index < 3; index++) {
      const lease = await repository.claimNextDispatch(`lease-${index}`, now, 10000, policy);

      expect(lease).not.to.be.undefined;
      leases.push(lease!);
      await repository.markRunning(lease!, now);
    }

    expect(leases.filter(lease => lease.subagent.userId === 'owner')).to.have.length(2);
    expect(await repository.claimNextDispatch('full', now, 10000, policy)).to.be.undefined;
    expect(await db('subagent_admissions').where({ state: 'queued' })).to.have.length(2);

    const owner = leases.find(lease => lease.subagent.userId === 'owner')!;

    await repository.settleRun('owner', owner.admission.runId, later);
    await repository.settleRun('owner', owner.admission.runId, later);
    expect(await repository.claimNextDispatch('replacement', later, 10000, policy)).not.to.be.undefined;
    expect(await db('subagent_admissions').whereIn('state', ['dispatching', 'running'])).to.have.length(3);
  });

  it('persists round-robin turns across repository replacement and excludes capped users before selection', async () => {
    for (let index = 0; index < 6; index++)
      await scheduledChild(`owner-${index}`, 'owner', 'root');

    for (let index = 0; index < 3; index++)
      await scheduledChild(`other-${index}`, 'other', 'other-root');

    const policy = { maxConcurrent: 10, maxConcurrentPerUser: 8, userLimits: { owner: 2 } };
    const users = [];

    for (let index = 0; index < 5; index++) {
      const replacement = new KnexSubagentRepository(db);
      const lease = await replacement.claimNextDispatch(`turn-${index}`, now, 10000, policy);

      expect(lease).not.to.be.undefined;
      users.push(lease!.subagent.userId);
      await replacement.markRunning(lease!, now);
    }

    expect(users[0]).not.to.equal(users[1]);
    expect(users[2]).to.equal(users[0]);
    expect(users[3]).to.equal(users[1]);
    expect(users[4]).to.equal('other');
    expect(await repository.claimNextDispatch('blocked', now, 10000, policy)).to.be.undefined;
  });

  it('reclaims a crashed dispatch at full capacity without double charging or changing the current Run', async () => {
    await scheduledChild('a', 'owner', 'root');
    await scheduledChild('b', 'other', 'other-root');
    const policy = { maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} };
    const original = await repository.claimNextDispatch('original', now, 500, policy);

    expect(await repository.claimNextDispatch('early', now, 500, policy)).to.be.undefined;
    const recovered = await new KnexSubagentRepository(db).claimNextDispatch('recovered', later, 10000, policy);

    expect(recovered?.admission.runId).to.equal(original?.admission.runId);
    expect(await repository.markRunning(original!, later)).to.equal(false);
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 1 });
    await repository.settleRun('owner', recovered!.admission.runId, later);
    expect((await repository.claimNextDispatch('next', later, 10000, policy))?.subagent.userId).to.equal('other');
  });

  it('does not allow a delayed FIFO head to be overtaken by later assignments', async () => {
    await scheduledChild('a', 'owner', 'root');
    await repository.admit(input('a', 'follow-up'));
    await db('subagent_admissions').where({ runId: 'run-a' }).update({ nextAttemptAt: later.getTime() });
    const policy = { maxConcurrent: 10, maxConcurrentPerUser: 10, userLimits: {} };

    expect(await repository.claimNextDispatch('early', now, 10000, policy)).to.be.undefined;
    expect((await repository.claimNextDispatch('ready', later, 10000, policy))?.admission.runId).to.equal('run-a');
  });

  it('bounds cumulative follow-up admissions and preserves idempotent replays at the cap', async () => {
    await repository.create(child(), input(), { maxTotal: 8, maxConcurrent: 2, maxDepth: 1, maxAdmissions: 2 });
    await repository.admit(input('child', 'run-2'));
    await expectCode(repository.admit(input('child', 'run-3')), 'budget_exhausted');
    expect((await repository.admit(input())).replayed).to.equal(true);
    expect(await db('subagent_roots').first()).to.include({ admissionCount: 2 });
    expect(await db('runs').where({ id: 'run-3' }).first()).to.be.undefined;
  });

  it('fences child model admission and prepared dispatch when the parent cancels during preparation', async () => {
    await repository.create(child(), input());
    const lease = await repository.claimDispatch('child', 'token', now, 10000);

    await db('run_execution_snapshots').insert({ runId: 'run-1' });
    await db('runs').where({ id: 'root' }).update({ cancelRequestedAt: later });
    await expectCode(repository.prepareReadyForDispatch(lease!, later), 'parent_closed');
    await expectCode(repository.reserveModelRequest('owner', 'run-1', {
      maxRequests: 64, maxReservedOutputTokens: 10000, outputTokens: 100, now: later,
    }), 'parent_closed');
    expect(await db('subagent_roots').first()).to.include({ modelRequestCount: 0, reservedOutputTokens: 0 });
    expect(await db('subagent_model_requests').first()).to.be.undefined;
    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ statusDetail: 'queued_subagent' });
  });

  it('shares an immutable input reservation cap across parent, child and replacement attempts', async () => {
    const budget = {
      maxRequests: 64,
      maxReservedOutputTokens: 10000,
      outputTokens: 10,
      maxReservedInputTokens: 1000,
      inputTokens: 600,
      now
    };

    await repository.reserveModelRequest('owner', 'root', budget);
    await repository.create(child(), input());
    await repository.reserveModelRequest('owner', 'run-1', { ...budget, inputTokens: 400 });
    const replacement = new KnexSubagentRepository(db);

    await expectCode(replacement.reserveModelRequest('owner', 'run-1', {
      ...budget, inputTokens: 1, maxReservedInputTokens: 999999,
    }), 'budget_exhausted');
    expect(await db('subagent_roots').first()).to.include({ maxReservedInputTokens: 1000, reservedInputTokens: 1000, modelRequestCount: 2 });
  });

  it('reserves optional micro-unit cost atomically and rejects unknown capacity or pricing without charges', async () => {
    const budget = {
      maxRequests: 64,
      maxReservedOutputTokens: 10000,
      outputTokens: 10,
      maxReservedInputTokens: 1000,
      inputTokens: 100,
      maxReservedCostMicroUnits: 250,
      costMicroUnits: 100,
      now
    };

    await repository.reserveModelRequest('owner', 'root', budget);
    await repository.create(child(), input());
    await expectCode(repository.reserveModelRequest('owner', 'run-1', { ...budget, costMicroUnits: 151 }), 'budget_exhausted');
    await expectCode(repository.reserveModelRequest('owner', 'run-1', { ...budget, inputTokens: undefined }), 'budget_capacity_unknown');
    await expectCode(repository.reserveModelRequest('owner', 'run-1', { ...budget, costMicroUnits: undefined }), 'budget_pricing_unknown');
    await repository.reserveModelRequest('owner', 'run-1', { ...budget, costMicroUnits: 150 });
    expect(await db('subagent_roots').first()).to.include({ reservedCostMicroUnits: 250, reservedInputTokens: 200, modelRequestCount: 2 });
  });

  it('keeps the original root deadline across replacements, model reservations and follow-up admissions', async () => {
    await repository.create(child(), input(), { maxTotal: 8, maxConcurrent: 2, maxDepth: 1, maxTaskDurationMs: 1000 });
    const replacement = new KnexSubagentRepository(db);

    await replacement.assertExecutionBudgetActive('owner', 'run-1', now);
    await expectCode(replacement.assertExecutionBudgetActive('owner', 'run-1', later), 'budget_exhausted');
    await expectCode(replacement.reserveModelRequest('owner', 'root', {
      maxRequests: 64,
      maxReservedOutputTokens: 10000,
      outputTokens: 100,
      maxTaskDurationMs: 9999999,
      now: later,
    }), 'budget_exhausted');
    await expectCode(replacement.admit({ ...input('child', 'run-2'), now: later }), 'budget_exhausted');
    const lease = await replacement.claimDispatch('child', 'token', now, 10000);

    await expectCode(replacement.prepareReadyForDispatch(lease!, later), 'budget_exhausted');
    expect(Number((await db('subagent_roots').first()).deadlineAt)).to.equal(later.getTime());
    expect(await db('subagent_roots').first()).to.include({ modelRequestCount: 0, admissionCount: 1 });
  });

  it('deduplicates key and hash before lifecycle checks, rejects mismatches, and preserves FIFO sequences', async () => {
    await repository.create(child(), input());
    await repository.admit(input('child', 'run-2'));
    const replay = await repository.admit(input('child', 'ignored', 'run-1'));

    expect(replay.replayed).to.equal(true);
    expect(replay.admission.runId).to.equal('run-1');
    await expectCode(repository.admit({ ...input('child', 'ignored', 'run-1'), requestHash: 'different' }), 'idempotency_conflict');
    await repository.close('owner', 'child', later);
    expect((await repository.admit(input())).replayed).to.equal(true);
    await expectCode(repository.admit(input('child', 'new-run')), 'closed');
    expect((await repository.listAdmissions('owner', 'child')).map(item => item.sequence)).to.deep.equal([1, 2]);
    expect(await repository.listAdmissions('other', 'child')).to.deep.equal([]);
  });

  it('holds one active turn per Subagent and two per root, releasing a slot exactly once', async () => {
    for (const id of ['a', 'b', 'c'])
      await repository.create(child(id), input(id, `run-${id}`), { maxTotal: null, maxConcurrent: 2, maxDepth: 1 });

    await repository.admit(input('a', 'run-a-2'));
    const a = await repository.claimDispatch('a', 'lease-a', now, 10000);
    const b = await repository.claimDispatch('b', 'lease-b', now, 10000);

    expect(a).not.to.be.undefined;
    expect(b).not.to.be.undefined;
    expect(await repository.claimDispatch('a', 'other-a', now, 10000)).to.be.undefined;
    expect(await repository.claimDispatch('c', 'lease-c', now, 10000)).to.be.undefined;
    await repository.markRunning(a!, now);
    await repository.settleRun('owner', 'run-a', later);
    await repository.settleRun('owner', 'run-a', later);
    expect(await db('subagent_roots').first()).to.include({ activeCount: 1 });
    const next = await repository.claimDispatch('a', 'lease-a-2', later, 10000);

    expect(next?.admission.runId).to.equal('run-a-2');
    expect(await repository.claimDispatch('c', 'lease-c', later, 10000)).to.be.undefined;
  });

  it('keeps busy roots out of bounded recovery scans so independent roots can dispatch', async () => {
    await repository.create(child('busy'), input('busy', 'busy-run'), { maxTotal: 8, maxConcurrent: 1, maxDepth: 1 });
    await repository.admit(input('busy', 'busy-next'));
    await repository.claimDispatch('busy', 'busy-lease', now, 10000);
    await repository.create(child('blocked'), input('blocked', 'blocked-run'));
    await repository.create(child('independent', 'another-root'), input('independent', 'independent-run'));
    expect(await repository.listDispatchCandidates(now, 1)).to.deep.equal(['independent']);
  });

  it('recovers expired dispatch leases with stable Run IDs and rejects stale workers', async () => {
    await repository.create(child(), input());
    const stale = await repository.claimDispatch('child', 'stale', now, 500);

    expect(await repository.listDispatchCandidates(later, 10)).to.deep.equal(['child']);
    const current = await repository.claimDispatch('child', 'new', later, 10000);

    expect(current?.admission.runId).to.equal('run-1');
    expect(await repository.markRunning(stale!, later)).to.equal(false);
    expect(await repository.releaseDispatch(stale!, later, later)).to.equal(false);
    expect(await repository.renewDispatch(current!, later, 10000)).to.equal(true);
    expect(await repository.markRunning(current!, later)).to.equal(true);
    expect(await db('subagent_roots').first()).to.include({ activeCount: 1 });
  });

  it('closes without waiting, cancels queued Runs and closes after the active Run settles', async () => {
    await repository.create(child(), input());
    await repository.admit(input('child', 'run-2'));
    const lease = await repository.claimDispatch('child', 'lease', now, 10000);

    await repository.markRunning(lease!, now);
    expect((await repository.close('owner', 'child', later))?.lifecycle).to.equal('closing');
    expect(await db('runs').where({ id: 'run-2' }).first()).to.include({ status: 'cancelled' });
    expect((await repository.settleRun('owner', 'run-1', later))?.lifecycle).to.equal('closed');
    expect(await db('subagent_roots').first()).to.include({ activeCount: 0, totalCount: 1 });
  });

  for (const status of ['queued', 'running'] as const) {
    it(`persists close cancellation and recovers an interrupted ${status} child without releasing its slot early`, async () => {
      await repository.create(child(), input());
      await repository.admit(input('child', 'queued-follow-up'));
      const lease = (await repository.claimDispatch('child', 'interrupted-close', now, 1))!;

      if (status === 'running') {
        await db('runs').where({ id: 'run-1' }).update({ status, statusDetail: null });
        await repository.markRunning(lease, now);
      }

      const runs = sinon.createStubInstance(RunRepositoryImpl);

      runs.getById.callsFake(async id => {
        const row = await db('runs').where({ id }).first();

        return row ? { ...row, createdAt: now, updatedAt: now } : null;
      });
      const failure = Object.assign(new Error('Cancellation interrupted before signaling'), { code: 'close_cancel_interrupted' });
      const admission = {
        cancel: sinon.stub().onFirstCall().rejects(failure).onSecondCall().resolves(),
        prepare: sinon.stub(),
        dispatch: sinon.stub(),
        reject: sinon.stub()
      };
      const service = new SubagentAppService(repository, runs, null!, null!, admission, null!, null!, null!, null!, null!, null!);

      await expectCode(service.close('owner', 'child'), 'close_cancel_interrupted');

      const closing = await repository.get('owner', 'child');

      expect(closing).to.include({ lifecycle: 'closing', currentRunId: 'run-1' });
      const current = await db('runs').where({ id: 'run-1' }).first();

      expect(current.status).to.equal(status);
      expect(current.cancelRequestedAt).to.not.be.null;
      expect(await db('runs').where({ id: 'root' }).first()).to.include({ status: 'running', cancelRequestedAt: null });
      expect(await db('runs').where({ id: 'queued-follow-up' }).first()).to.include({ status: 'cancelled' });
      const coordinator = new SubagentRunCoordinatorImpl(repository, runs, null!, null!, null!,
        { getByRunId: sinon.stub().resolves({ input: { userId: 'owner', subagentBudget: true, tools: [{ name: 'workspace_shell' }] } }) } as unknown as RunExecutionSnapshotRepository,
        () => ({ names: () => new Set(), resolveFunctions: names => new Set(names) }));
      let denied: unknown;

      try {
        await coordinator.assertToolAllowed('run-1', 'owner', 'workspace_shell');
      } catch (error) {
        denied = error;
      }

      expect(denied).to.be.instanceOf(OperationCancelledError);
      await expectCode(repository.reserveModelRequest('owner', 'run-1', {
        outputTokens: 1, maxRequests: 10,
        maxReservedOutputTokens: 100, now: later
      }), 'parent_closed');

      const replacement = new KnexSubagentRepository(db);

      expect((await replacement.listAdmissionsForClosedParents(50)).map(item => item.runId)).to.deep.equal(['run-1']);
      const config = sinon.createStubInstance(ConfigService);

      config.getOptionalString.returns('bullmq');
      const policy = sinon.createStubInstance(SubagentPolicyResolver);

      policy.resolveScheduling.returns({ maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} });
      const dispatcher = new SubagentDispatchService(replacement, runs, {} as RunExecutionSnapshotRepository,
        admission, sinon.createStubInstance(WinstonLoggerService), config,
        sinon.createStubInstance(SubagentAppService), policy);

      await dispatcher.dispatchPending();

      sinon.assert.calledTwice(admission.cancel);
      sinon.assert.alwaysCalledWithExactly(admission.cancel, 'run-1', 'owner');
      sinon.assert.notCalled(admission.prepare);
      sinon.assert.notCalled(admission.dispatch);
      sinon.assert.notCalled(admission.reject);
      expect((await replacement.getAdmission('owner', 'run-1'))?.state).to.equal(status === 'queued' ? 'dispatching' : 'running');
      expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 1 });

      await db('runs').where({ id: 'run-1' }).update({ status: 'cancelled' });
      expect(await replacement.reconcileTerminalAdmissions(later, 100)).to.equal(1);
      expect(await replacement.reconcileTerminalAdmissions(later, 100)).to.equal(0);
      expect(await replacement.get('owner', 'child')).to.include({ lifecycle: 'closed', currentRunId: undefined });
      expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 0 });
    });
  }

  it('rolls back closure and queued settlement if persisting current cancellation fails', async () => {
    await repository.create(child(), input());
    await repository.admit(input('child', 'queued-follow-up'));
    await repository.claimDispatch('child', 'current-lease', now, 10000);
    await db.raw(`CREATE TRIGGER reject_close_cancellation BEFORE UPDATE OF cancelRequestedAt ON runs
      WHEN OLD.id = 'run-1' BEGIN SELECT RAISE(ABORT, 'Synthetic cancellation persistence failure'); END`);

    await expectCode(repository.close('owner', 'child', later), 'SQLITE_CONSTRAINT_TRIGGER');

    expect(await repository.get('owner', 'child')).to.include({ lifecycle: 'open', currentRunId: 'run-1' });
    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ status: 'queued', cancelRequestedAt: null });
    expect(await db('runs').where({ id: 'queued-follow-up' }).first()).to.include({ status: 'queued' });
    expect((await repository.getAdmission('owner', 'queued-follow-up'))?.state).to.equal('queued');
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 1 });
  });

  it('keeps current cancellation owner-scoped and preserves its first timestamp across repeated closes', async () => {
    await repository.create(child(), input());
    await repository.claimDispatch('child', 'current-lease', now, 10000);
    expect(await repository.close('other', 'child', later)).to.be.undefined;
    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ cancelRequestedAt: null });
    await db('runs').where({ id: 'run-1' }).update({ cancelRequestedAt: now });

    await repository.close('owner', 'child', later);
    await repository.close('owner', 'child', new Date(later.getTime() + 1000));

    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ cancelRequestedAt: now.getTime() });
    expect(await db('runs').where({ id: 'root' }).first()).to.include({ cancelRequestedAt: null });
    expect(await db('runs').where({ id: 'another-root' }).first()).to.include({ cancelRequestedAt: null });
  });

  it('recovers legacy closing workers without cancellation markers while preserving terminal outcomes', async () => {
    await repository.create(child(), input());
    await repository.claimDispatch('child', 'current-lease', now, 10000);
    await db('subagents').where({ id: 'child' }).update({ lifecycle: 'closing' });
    expect((await new KnexSubagentRepository(db).listAdmissionsForClosedParents(50)).map(item => item.runId)).to.deep.equal(['run-1']);
    await db('runs').where({ id: 'run-1' }).update({ status: 'completed', completedAt: now });

    await repository.close('owner', 'child', later);

    expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ status: 'completed', cancelRequestedAt: null, completedAt: now.getTime() });
    expect(await repository.reconcileTerminalAdmissions(later, 100)).to.equal(1);
    expect(await repository.get('owner', 'child')).to.include({ lifecycle: 'closed', currentRunId: undefined });
  });

  it('drains interrupted worker closures across bounded cancellation batches without cancelling terminal Runs twice', async () => {
    const ids = Array.from({ length: 55 }, (_, index) => `closing-${index}`);

    for (const id of ids) {
      await repository.create(child(id), input(id, id), { maxTotal: 64, maxConcurrent: 64, maxDepth: 1 });
      await repository.claimDispatch(id, id, now, 1);
      await repository.close('owner', id, later);
    }

    const runs = sinon.createStubInstance(RunRepositoryImpl);

    runs.getById.callsFake(async id => {
      const row = await db('runs').where({ id }).first();

      return row ? { ...row, createdAt: now, updatedAt: now } : null;
    });
    const admission = {
      cancel: sinon.stub().callsFake(async id => {
        expect((await db('runs').where({ id }).first()).status).to.equal('queued');
        await db('runs').where({ id }).update({ status: 'cancelled' });
      }),
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub()
    };
    const config = sinon.createStubInstance(ConfigService);

    config.getOptionalString.returns('bullmq');
    const policy = sinon.createStubInstance(SubagentPolicyResolver);

    policy.resolveScheduling.returns({ maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} });
    const dispatcher = new SubagentDispatchService(new KnexSubagentRepository(db), runs, {} as RunExecutionSnapshotRepository,
      admission, sinon.createStubInstance(WinstonLoggerService), config, sinon.createStubInstance(SubagentAppService), policy);

    await dispatcher.dispatchPending();
    expect(admission.cancel.callCount).to.equal(50);
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 5 });
    await dispatcher.dispatchPending();
    expect(admission.cancel.callCount).to.equal(55);
    expect(new Set(admission.cancel.args.map(([id]) => id)).size).to.equal(55);
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 0 });
    expect((await db('subagents').select('lifecycle')).every(row => row.lifecycle === 'closed')).to.equal(true);
    sinon.assert.notCalled(admission.prepare);
    sinon.assert.notCalled(admission.dispatch);
  });

  it('enforces active resource and depth limits and permits retirement to release capacity', async () => {
    const limits = { maxTotal: 1, maxConcurrent: 1, maxDepth: 1 };

    await repository.create(child(), input(), limits);
    await expectCode(repository.create(child('second'), input('second', 'run-2'), limits), 'total_limit');
    expect(await db('conversations').where({ id: 'conversation-second' }).first()).to.be.undefined;
    await expectCode(repository.create({ ...child('nested'), parentRunId: 'run-1' }, input('nested', 'run-3')), 'depth_limit');
    expect(await db('subagent_roots').first()).to.include({ totalCount: 1 });
    await repository.close('owner', 'child', later);
    await repository.create(child('second'), input('second', 'run-2'), limits);
    expect(await db('subagent_roots').first()).to.include({ totalCount: 2 });
  });

  it('rolls back every creation write if canonical Run insertion fails', async () => {
    await repository.create(child(), input());
    let rejected = false;

    try {
      await repository.create(child('collision'), input('collision', 'run-1', 'collision-key'));
    }
    catch {
      rejected = true;
    }

    expect(rejected).to.equal(true);
    expect(await db('subagent_roots').first()).to.include({ totalCount: 1 });
    expect(await db('conversations').where({ id: 'conversation-collision' }).first()).to.be.undefined;
    expect(await repository.get('owner', 'collision')).to.be.undefined;
  });

  it('serializes concurrent admissions through database authority across repository instances', async () => {
    const otherRepository = new KnexSubagentRepository(db);
    const limits = { maxTotal: 2, maxConcurrent: 1, maxDepth: 1 };

    await Promise.all([
      repository.create(child('a'), input('a', 'run-a'), limits),
      otherRepository.create(child('b'), input('b', 'run-b'), limits),
    ]);
    const claims = await Promise.all([
      repository.claimDispatch('a', 'lease-a', now, 10000),
      otherRepository.claimDispatch('b', 'lease-b', now, 10000),
    ]);

    expect(claims.filter(Boolean)).to.have.length(1);
    expect(await db('subagent_roots').first()).to.include({ activeCount: 1, totalCount: 2 });
    const lease = claims.find(Boolean)!;

    expect(await repository.releaseDispatch(lease, later, now)).to.equal(true);
    expect(await otherRepository.claimDispatch(lease.subagent.id, 'early', now, 10000)).to.be.undefined;
    expect(await otherRepository.claimDispatch(lease.subagent.id, 'retry', later, 10000)).not.to.be.undefined;
  });

  it('freezes a wait across restart, ignores a later assignment and acknowledges only the delivered result', async () => {
    await repository.create(child('a'), input('a', 'run-a'));
    await repository.create(child('b'), input('b', 'run-b'));
    const request = { userId: 'owner', parentRunId: 'root', subagentIds: ['a', 'b'], matchMode: 'any' as const, invocationId: 'wait-1' };
    const selection = await repository.selectWait(request);
    expect(selection.pendingChildRunIds).to.have.members(['run-a', 'run-b']);
    await db('runs').where({ id: 'run-a' }).update({ status: 'failed' });
    // Settlement between initial read and durable registration must wake the sweep.
    await repository.parkWait({ reason: 'tool_wait', childRunIds: selection.pendingChildRunIds, createdAt: now,
      userId: request.userId, parentRunId: request.parentRunId, matchMode: request.matchMode });
    const resumed = new KnexSubagentRepository(db);
    expect((await resumed.listReadyWaits(later, 1))[0]).to.include({ reason: 'tool_wait', matchMode: 'any' });
    await repository.admit(input('a', 'later', 'later'));
    const ready = await resumed.selectWait(request);
    expect(ready.childRunIds).to.have.members(['run-a', 'run-b']);
    expect(ready.settledChildRunIds).to.deep.equal(['run-a']);
    expect(ready.pendingChildRunIds).to.deep.equal(['run-b']);
    await db('runs').where({ id: 'run-b' }).update({ status: 'cancelled' });
    const delivery = await resumed.saveWaitDelivery(request, { childRunIds: ready.settledChildRunIds,
      pendingChildRunIds: ready.pendingChildRunIds, observationIds: ready.settledChildRunIds, reports: false, hasMore: false });
    await resumed.markObservedRunIds('owner', 'root', delivery.childRunIds);
    expect((await repository.selectWait(request)).delivery).to.deep.equal(delivery);
    await expectCode(repository.selectWait({ ...request, matchMode: 'all' }), 'idempotency_conflict');
    const next = await repository.selectWait({ ...request, invocationId: 'wait-2' });
    expect(next.settledChildRunIds).to.deep.equal(['run-b']);
    expect(next.pendingChildRunIds).to.deep.equal(['later']);
  });

  it('lists owner-scoped pages and durable waits become ready on canonical settlement or timeout', async () => {
    await repository.create(child('a'), input('a', 'run-a'));
    await repository.create(child('b'), input('b', 'run-b'));
    const page = await repository.list({ userId: 'owner', limit: 1 });

    expect(page.items.map(item => item.id)).to.deep.equal(['a']);
    expect((await repository.list({ userId: 'owner', limit: 1, cursor: page.nextCursor })).items.map(item => item.id)).to.deep.equal(['b']);
    expect((await repository.list({ userId: 'other', limit: 10 })).items).to.deep.equal([]);
    await repository.parkWait({ userId: 'owner', parentRunId: 'parent', childRunIds: ['run-a', 'run-b'], createdAt: now });
    expect(await repository.getWait('other', 'parent')).to.be.undefined;
    expect(await repository.listReadyWaits(now, 10)).to.deep.equal([]);
    await db('runs').whereIn('id', ['run-a', 'run-b']).update({ status: 'completed' });
    expect((await repository.listReadyWaits(now, 10)).map(wait => wait.parentRunId)).to.deep.equal(['parent']);
    const metrics = { isEnabled: () => true, recordHistogram: sinon.stub() };
    const observed = new KnexSubagentRepository(db, metrics as unknown as MetricsService);
    expect(await observed.isWaitReady('owner', 'parent', now, 'execution')).to.equal(true);
    sinon.assert.notCalled(metrics.recordHistogram);
    await db('runs').whereIn('id', ['run-a', 'run-b']).update({ completedAt: now });
    await db('runs').where({ id: 'run-b' }).update({ completedAt: later });
    await observed.listReadyWaits(later, 10);
    await observed.isWaitReady('owner', 'parent', later);
    sinon.assert.notCalled(metrics.recordHistogram);
    await observed.isWaitReady('owner', 'parent', new Date(+later + 250), 'execution');
    sinon.assert.calledOnceWithExactly(metrics.recordHistogram, 'gaia.subagents.parent_wakeup', 0.25);
    await repository.clearWait('owner', 'parent');
    await repository.parkWait({
      userId: 'owner',
      parentRunId: 'timeout',
      childRunIds: ['missing'],
      createdAt: now,
      timeoutAt: later
    });
    expect((await repository.listReadyWaits(later, 10)).map(wait => wait.parentRunId)).to.deep.equal(['timeout']);
    await observed.isWaitReady('owner', 'timeout', later, 'execution');
    sinon.assert.calledWithExactly(metrics.recordHistogram, 'gaia.subagents.parent_wakeup', 0);
    await repository.clearWait('owner', 'timeout');
    expect(await db('subagent_wait_runs')).to.deep.equal([]);
  });

  it('rolls the additive schema down without affecting canonical Conversations and Runs', async () => {
    await repository.create(child(), input());
    await waitDown(db);
    await schedulingDown(db);
    await down(db);
    expect(await db.schema.hasTable('subagents')).to.equal(false);
    expect(await db('runs').where({ id: 'run-1' }).first()).to.have.property('id', 'run-1');
    expect(await db('conversations').first()).to.have.property('id', 'conversation-child');
  });

  it('durably unions observed results only for owned terminal children of the selected parent', async () => {
    await repository.create(child('a'), input('a', 'run-a'));
    await repository.create(child('b'), input('b', 'run-b'));
    await repository.markObservedRunIds('owner', 'root', ['run-a']);
    expect(await repository.getObservedRunIds('owner', 'root')).to.deep.equal([]);
    await db('runs').whereIn('id', ['run-a', 'run-b']).update({ status: 'completed' });
    await repository.markObservedRunIds('other', 'root', ['run-a']);
    await repository.markObservedRunIds('owner', 'wrong-parent', ['run-a']);
    expect(await repository.getObservedRunIds('other', 'root')).to.deep.equal([]);
    expect(await repository.getObservedRunIds('owner', 'wrong-parent')).to.deep.equal([]);
    const otherRepository = new KnexSubagentRepository(db);

    await Promise.all([
      repository.markObservedRunIds('owner', 'root', ['run-a', 'run-a']),
      otherRepository.markObservedRunIds('owner', 'root', ['run-b']),
    ]);
    await repository.markObservedRunIds('owner', 'root', ['run-a']);
    expect(await otherRepository.getObservedRunIds('owner', 'root')).to.deep.equal(['run-a', 'run-b']);
    await repository.parkWait({ userId: 'owner', parentRunId: 'root', childRunIds: [], createdAt: now });
    await repository.clearWait('owner', 'root');
    expect(await repository.getObservedRunIds('owner', 'root')).to.deep.equal(['run-a', 'run-b']);
  });

  it('reconciles terminal Runs after a missed terminal callback and rejects admission after parent cancellation', async () => {
    await repository.create(child(), input());
    const lease = await repository.claimDispatch('child', 'lease', now, 10000);

    await repository.markRunning(lease!, now);
    await db('runs').where({ id: 'run-1' }).update({ status: 'completed' });
    expect(await repository.reconcileTerminalAdmissions(later, 10)).to.equal(1);
    expect(await repository.reconcileTerminalAdmissions(later, 10)).to.equal(0);
    expect(await db('subagent_roots').first()).to.include({ activeCount: 0 });
    await db('runs').where({ id: 'root' }).update({ cancelRequestedAt: later });
    await expectCode(repository.admit(input('child', 'late')), 'parent_closed');
    await expectCode(repository.create(child('late'), input('late', 'late-run')), 'parent_closed');
    expect(await repository.get('owner', 'late')).to.be.undefined;
    expect((await repository.admit(input())).replayed).to.equal(true);
    const replay = await repository.create(child('replay'), input('replay', 'new-run', 'run-1'));

    expect(replay.replayed).to.equal(true);
    expect(replay.subagent.id).to.equal('child');
    await expectCode(repository.admit({ ...input(), requestHash: 'changed' }), 'idempotency_conflict');
    expect((await repository.findSpawnReplay('owner', 'root', 'run-1', 'hash'))?.admission.runId).to.equal('run-1');
    expect((await repository.findAdmissionReplay('owner', 'child', 'run-1', 'hash'))?.admission.runId).to.equal('run-1');
    expect(await repository.findSpawnReplay('other', 'root', 'run-1', 'hash')).to.be.undefined;
    await expectCode(repository.findSpawnReplay('owner', 'root', 'run-1', 'changed'), 'idempotency_conflict');
  });

  it('reserves one shared root budget before spawning and charges child attempts and retries atomically', async () => {
    const budget = { maxConcurrent: 1, maxRequests: 3, maxReservedOutputTokens: 30, outputTokens: 10, now };

    await repository.reserveModelRequest('owner', 'root', budget);
    await repository.create(child(), input(), { maxTotal: 8, maxConcurrent: 1, maxDepth: 1 });
    expect(await db('subagent_roots').first()).to.include({ maxConcurrent: 1, modelRequestCount: 1, reservedOutputTokens: 10 });
    const otherRepository = new KnexSubagentRepository(db);

    await Promise.all([
      repository.reserveModelRequest('owner', 'root', budget),
      otherRepository.reserveModelRequest('owner', 'run-1', budget),
    ]);
    await expectCode(repository.reserveModelRequest('owner', 'run-1', budget), 'budget_exhausted');
    expect(await db('subagent_roots').first()).to.include({ modelRequestCount: 3, reservedOutputTokens: 30 });
    await expectCode(repository.reserveModelRequest('other', 'run-1', budget), 'not_found');
  });

  it('clears queued admission only with a current lease and durable snapshot, and restores it after failed dispatch', async () => {
    await repository.create(child(), input());
    const lease = await repository.claimDispatch('child', 'lease', now, 60_000);

    expect(await repository.prepareReadyForDispatch(lease!, now)).to.equal(false);
    expect((await db('runs').where({ id: 'run-1' }).first()).statusDetail).to.equal('queued_subagent');
    await db('run_execution_snapshots').insert({ runId: 'run-1' });
    expect(await repository.prepareReadyForDispatch({ ...lease!, token: 'stale' }, now)).to.equal(false);
    expect(await repository.prepareReadyForDispatch(lease!, now)).to.equal(true);
    expect((await db('runs').where({ id: 'run-1' }).first()).statusDetail).to.be.null;
    await repository.releaseDispatch(lease!, later, now);
    expect((await db('runs').where({ id: 'run-1' }).first()).statusDetail).to.equal('queued_subagent');
    expect((await db('subagent_roots').where({ rootRunId: 'root' }).first()).activeCount).to.equal(0);
  });

  it('keeps the root slot when dispatch acknowledgement is uncertain but the canonical Run already started', async () => {
    await repository.create(child(), input());
    const lease = await repository.claimDispatch('child', 'lease', now, 60_000);

    await db('runs').where({ id: 'run-1' }).update({ status: 'running', statusDetail: null });
    expect(await repository.releaseDispatch(lease!, later, now)).to.equal(true);
    expect((await repository.getAdmission('owner', 'run-1'))?.state).to.equal('running');
    expect((await db('subagent_roots').where({ rootRunId: 'root' }).first()).activeCount).to.equal(1);
  });

  it('retains each Run request limit across repository replacement without spending failed root reservations', async () => {
    const budget = { maxRequests: 64, maxRunRequests: 2, maxReservedOutputTokens: 100, outputTokens: 10, now };

    await repository.reserveModelRequest('owner', 'root', budget);
    await new KnexSubagentRepository(db).reserveModelRequest('owner', 'root', budget);
    await expectCode(new KnexSubagentRepository(db).reserveModelRequest('owner', 'root', budget), 'budget_exhausted');
    expect(await db('subagent_model_requests').where({ runId: 'root' }).first()).to.include({ requestCount: 2 });
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ modelRequestCount: 2, reservedOutputTokens: 20 });
  });

  it('admits unlimited durable child requests beyond the legacy loop cap while enforcing the shared SQLite budget', async () => {
    const clock = sinon.useFakeTimers({ now: now.getTime(), toFake: ['Date'] });

    try {
      await repository.create(child(), input());
      const config = sinon.createStubInstance(ConfigService);

      config.getOptional.withArgs('ai.llm.options.maxToolCallIterations').returns(1);
      config.getOptional.withArgs('runs.subagents.maxModelRequests').returns(4);
      const saved: StartRunInput = {
        runId: 'run-1',
        userId: 'owner',
        conversationId: 'conversation-child',
        triggerMessageId: 'trigger',
        model: 'model',
        instructions: '',
        trimmedMessageHistory: [],
        subagentBudget: true,
        execution: { durable: true, maxToolCallRounds: null },
        subagentBudgetReservation: { model: 'model', inputTokenCeiling: 10 },
      };
      const snapshots = { getByRunId: sinon.stub().resolves({ input: saved }), save: sinon.stub() };
      const create = () => new SubagentRunCoordinatorImpl(new KnexSubagentRepository(db), {} as RunRepository,
        {} as MessageRepository, sinon.createStubInstance(SubagentAppService), config,
        snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }));

      for (let request = 0; request < 4; request++)
        await create().reserveModelRequest('run-1', 'owner', 1);

      await expectCode(create().reserveModelRequest('run-1', 'owner', 1), 'budget_exhausted');
      expect(await db('subagent_model_requests').where({ runId: 'run-1' }).first()).to.include({ requestCount: 4 });
      expect(await db('subagent_roots').where({ rootRunId: 'root' }).first())
        .to.include({ modelRequestCount: 4, reservedInputTokens: 40, reservedOutputTokens: 4 });
      expect(saved.execution).to.deep.equal({ durable: true, maxToolCallRounds: null });
      sinon.assert.notCalled(snapshots.save);
    } finally {
      clock.restore();
    }
  });

  it('requires a decision with zero children, links the continuation once and recovers only the sealed answer', async () => {
    const board = { revision: 1, sequence: 1, status: 'active', tasks: [{ key: 'A', state: 'ready' }] };
    const id = { rootRunId: 'root', userId: 'owner' };
    await db('subagent_boards').insert({ ...id, status: 'active', revision: 1, data: JSON.stringify(board) });
    const completion = { eventId: 'public-event', message: {
      role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Tested the export' }]
    } };
    const decision = await repository.beginParentFinalization('owner', 'root', now, completion);
    expect(decision).to.include({ kind: 'needs_decision', revision: 1 });
    expect((await db('subagent_roots').first()).admissionClosedAt).to.be.null;
    const replacement = new KnexSubagentRepository(db);
    expect(await replacement.recoverFinalization('owner', 'root')).to.deep.equal({ ...decision, completion });
    expect(await replacement.recoverFinalization('other', 'root')).to.be.undefined;
    await db.schema.createTable('run_approval_checkpoints', table => {
      table.string('id').primary(); table.string('runId'); table.string('status');
    });
    await db('run_approval_checkpoints').insert({ id: 'decision', runId: 'root', status: 'context_wait' });
    await replacement.parkWait({ userId: 'owner', parentRunId: 'root', reason: 'join', childRunIds: [], createdAt: now,
      checkpointId: 'decision', decisionRevision: 1 });
    expect(await repository.recoverFinalization('owner', 'root')).to.be.undefined;
    expect(await repository.isWaitReady('owner', 'root', later)).to.equal(true);
    await db('run_approval_checkpoints').where({ id: 'decision' }).update({ status: 'consumed' });
    expect(await repository.isWaitReady('owner', 'root', later)).to.equal(false);
    const repeated = await repository.beginParentFinalization('owner', 'root', later, completion).catch(error => error);
    expect(repeated).to.have.property('code', 'team_decision_required');
    board.revision = 2;
    board.tasks[0].state = 'accepted';
    await db('subagent_boards').where(id).update({ revision: 2, seenRevision: 2, data: JSON.stringify(board) });
    const sealed = await repository.beginParentFinalization('owner', 'root', later, completion);
    expect(sealed).to.deep.equal({ kind: 'sealed', completion });
    expect(await replacement.recoverFinalization('owner', 'root')).to.deep.equal(sealed);
    expect((await db('subagent_boards').first()).status).to.equal('sealed');
    expect((await db('subagent_roots').first()).admissionClosedAt).not.to.be.null;
    await expectCode(repository.create(child(), input()), 'parent_closed');
  });

  it('seals final admission only after every child result is terminal and observed', async () => {
    await repository.create(child(), input());
    expect(await repository.beginParentFinalization('owner', 'root', now)).to.deep.equal({ kind: 'join', childRunIds: ['run-1'] });
    expect((await db('subagent_roots').where({ rootRunId: 'root' }).first()).admissionClosedAt).to.be.null;
    await repository.admit(input('child', 'run-2', 'follow-up'));
    await db('runs').whereIn('id', ['run-1', 'run-2']).update({ status: 'completed' });
    expect(await repository.beginParentFinalization('owner', 'root', now)).to.have.property('childRunIds').with.members(['run-1', 'run-2']);
    await repository.markObservedRunIds('owner', 'root', ['run-1', 'run-2']);
    expect(await repository.beginParentFinalization('owner', 'root', now)).to.deep.equal({ kind: 'sealed' });
    await expectCode(repository.admit(input('child', 'run-3', 'late')), 'parent_closed');
    await expectCode(repository.create(child('late'), input('late', 'late-run')), 'parent_closed');
    expect((await repository.admit(input('child', 'run-2', 'follow-up'))).replayed).to.equal(true);
  });

  for (const sealFirst of [false, true])
    it(`serializes ${sealFirst ? 'final sealing before spawn' : 'spawn before final sealing'} across independent repositories`, async () => {
      const other = new KnexSubagentRepository(db);
      const spawn = () => repository.create(child(), input());
      const seal = () => other.beginParentFinalization('owner', 'root', now);
      const results = await Promise.allSettled(sealFirst ? [seal(), spawn()] : [spawn(), seal()]);
      const root = await db('subagent_roots').where({ rootRunId: 'root' }).first();
      const admissions = await db('subagent_admissions');

      if (root.admissionClosedAt) {
        expect(admissions).to.have.length(0);
        expect(results.some(result => result.status === 'rejected')).to.equal(true);
      } else {
        expect(admissions).to.have.length(1);
        expect(results.every(result => result.status === 'fulfilled')).to.equal(true);
      }
    });

  it('rejects output reservations that exceed the root token budget without consuming a request', async () => {
    const budget = { maxRequests: 64, maxReservedOutputTokens: 10, outputTokens: 11, now };

    await expectCode(repository.reserveModelRequest('owner', 'root', budget), 'budget_exhausted');
    expect(await db('subagent_roots').first()).to.include({ modelRequestCount: 0, maxReservedOutputTokens: 10 });
    await repository.reserveModelRequest('owner', 'root', { ...budget, outputTokens: 6 });
    const attempts = await Promise.allSettled([
      repository.reserveModelRequest('owner', 'root', { ...budget, outputTokens: 4 }),
      repository.reserveModelRequest('owner', 'root', { ...budget, outputTokens: 4 }),
    ]);

    expect(attempts.filter(result => result.status === 'fulfilled')).to.have.length(1);
    expect(await db('subagent_roots').first()).to.include({ modelRequestCount: 2, reservedOutputTokens: 10 });
  });

  it('finds outstanding assignments whose terminal parent callback was missed, including missing parents', async () => {
    await repository.create(child(), input());
    expect(await repository.listAdmissionsForClosedParents(10)).to.deep.equal([]);
    await db('runs').where({ id: 'root' }).update({ status: 'completed' });
    expect((await repository.listAdmissionsForClosedParents(10)).map(worker => worker.runId)).to.deep.equal(['run-1']);
    await db('runs').where({ id: 'root' }).del();
    expect((await repository.listAdmissionsForClosedParents(10)).map(worker => worker.runId)).to.deep.equal(['run-1']);
    await repository.close('owner', 'child', later);
    expect(await repository.listAdmissionsForClosedParents(10)).to.deep.equal([]);
  });

  it('retains origin identity across completed parents while charging each assignment to its current root and preserving FIFO', async () => {
    await db('runs').whereIn('id', ['root', 'another-root']).update({ conversationId: 'owned-conversation' });
    await repository.create({ ...child(), parentConversationId: 'owned-conversation' }, input());
    const first = (await repository.claimDispatch('child', 'first', now, 10000))!;

    await repository.markRunning(first, now);
    await db('runs').where({ id: 'run-1' }).update({ status: 'completed' });
    await repository.settleRun('owner', 'run-1', later);
    await repository.markObservedRunIds('owner', 'root', ['run-1']);
    expect(await repository.beginParentFinalization('owner', 'root', later)).to.deep.equal({ kind: 'sealed' });
    await db('runs').where({ id: 'root' }).update({ status: 'completed' });

    const configuration = { model: 'new-authorized-model', tools: [{ name: 'read' }], instructions: 'Current authorization' };
    const followUp = {
      ...input('child', 'run-2'),
      parentRunId: 'another-root',
      rootRunId: 'another-root',
      configuration,
      limits: { maxTotal: 1, maxConcurrent: 1, maxDepth: 1, maxAdmissions: 2 }
    };
    const accepted = await new KnexSubagentRepository(db).admit(followUp);

    expect(accepted.subagent).to.include({
      parentRunId: 'root',
      rootRunId: 'root',
      parentConversationId: 'owned-conversation',
      lifecycle: 'open'
    });
    expect(accepted.admission).to.include({ parentRunId: 'another-root', rootRunId: 'another-root', sequence: 2 });
    expect(accepted.admission.configuration).to.deep.equal(configuration);
    expect(await db('runs').where({ id: 'run-2' }).first()).to.include({ parentRunId: 'another-root', rootRunId: 'another-root' });
    expect((await repository.list({ userId: 'owner', parentConversationId: 'owned-conversation', limit: 50 })).items.map(item => item.id)).to.deep.equal(['child']);

    for (const parentRunId of ['root', 'another-root'])
      expect((await repository.list({ userId: 'owner', parentRunId, limit: 50 })).items.map(item => item.id)).to.deep.equal(['child']);

    expect((await repository.listAdmissions('owner', 'child', 'another-root')).map(item => item.runId)).to.deep.equal(['run-2']);
    const second = (await repository.claimNextDispatch('second', later, 10000, { maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} }))!;

    expect(second.admission.runId).to.equal('run-2');
    await repository.admit({ ...followUp, ...input('child', 'run-3') });
    expect(await repository.claimDispatch('child', 'blocked', later, 10000)).to.be.undefined;
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 0, admissionCount: 1 });
    expect(await db('subagent_roots').where({ rootRunId: 'another-root' }).first()).to.include({ activeCount: 1, admissionCount: 2, totalCount: 1 });
    await repository.settleRun('owner', 'run-2', later);
    await repository.settleRun('owner', 'run-2', later);
    expect(await db('subagent_roots').where({ rootRunId: 'another-root' }).first()).to.include({ activeCount: 0 });
    expect((await repository.claimDispatch('child', 'third', later, 10000))?.admission.runId).to.equal('run-3');
    await expectCode(repository.admit({ ...followUp, ...input('child', 'run-4') }), 'budget_exhausted');
    expect((await repository.admit(followUp)).replayed).to.equal(true);
    expect(await repository.getObservedRunIds('owner', 'another-root')).to.deep.equal([]);
    expect(await repository.beginParentFinalization('owner', 'another-root', later)).to.have.property('childRunIds').with.members(['run-2', 'run-3']);
  });

  it('rejects retained assignments across conversations, users, closed workers and terminal current parents', async () => {
    await db('runs').where({ id: 'root' }).update({ conversationId: 'original' });
    await db('runs').where({ id: 'another-root' }).update({ conversationId: 'other-conversation' });
    await repository.create({ ...child(), parentConversationId: 'original' }, input());
    await expectCode(repository.admit({
      ...input('child', 'different-conversation'),
      parentRunId: 'another-root',
      rootRunId: 'another-root'
    }), 'not_found');
    await expectCode(repository.admit({ ...input('child', 'different-user'), userId: 'other', parentRunId: 'root' }), 'parent_closed');
    await db('runs').where({ id: 'another-root' }).update({ conversationId: 'original', status: 'completed' });
    await expectCode(repository.admit({ ...input('child', 'completed-parent'), parentRunId: 'another-root', rootRunId: 'another-root' }), 'parent_closed');
    await db('runs').where({ id: 'another-root' }).update({ status: 'running' });
    await repository.close('owner', 'child', later);
    await expectCode(repository.admit({ ...input('child', 'closed-worker'), parentRunId: 'another-root', rootRunId: 'another-root' }), 'closed');
    expect((await repository.get('owner', 'child'))?.lifecycle).to.equal('closed');
    expect(await db('subagent_roots').where({ rootRunId: 'another-root' }).first()).to.be.undefined;
  });

  it('backfills legacy worker conversation scope and immutable admission lineage during the additive upgrade', async () => {
    await db('runs').where({ id: 'root' }).update({ conversationId: 'original' });
    await repository.create(child(), input());
    await retainedDown(db);
    await retainedUp(db);
    expect((await repository.get('owner', 'child'))?.parentConversationId).to.equal('original');
    const admission = await repository.getAdmission('owner', 'run-1');

    expect(admission).to.include({ parentRunId: 'root', rootRunId: 'root' });
    expect(admission?.configuration).to.deep.equal(child().configuration);
  });


  it('cancels only an old parent outstanding assignments while a newer parent queues work on the same retained worker', async () => {
    await db('runs').whereIn('id', ['root', 'another-root']).update({ conversationId: 'same-conversation' });
    await repository.create({ ...child(), parentConversationId: 'same-conversation' }, input());
    const first = (await repository.claimDispatch('child', 'old-lease', now, 10000))!;

    await repository.markRunning(first, now);
    await repository.admit(input('child', 'old-queued'));
    await repository.admit({
      ...input('child', 'new-parent-assignment'),
      parentRunId: 'another-root',
      rootRunId: 'another-root'
    });
    await db('runs').where({ id: 'root' }).update({ status: 'cancelled' });
    const abandoned = await repository.listAdmissionsForClosedParents(100);

    expect(abandoned.map(item => item.runId)).to.have.members(['run-1', 'old-queued']);

    for (const item of abandoned) {
      await db('runs').where({ id: item.runId }).update({ status: 'cancelled' });
      await repository.settleRun('owner', item.runId, later);
    }

    const next = (await repository.claimNextDispatch('new-lease', later, 10000, { maxConcurrent: 2, maxConcurrentPerUser: 2, userLimits: {} }))!;

    expect(next.admission.runId).to.equal('new-parent-assignment');
    expect(next.admission.parentRunId).to.equal('another-root');
    expect(next.subagent.lifecycle).to.equal('open');
    expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 0 });
    expect(await db('subagent_roots').where({ rootRunId: 'another-root' }).first()).to.include({ activeCount: 1 });
  });

  for (const closure of ['before_dispatch', 'during_preparation']) {
    it(`retains the recovered active child FIFO and capacity until cancellation settles (${closure})`, async () => {
      await db('runs').whereIn('id', ['root', 'another-root']).update({ conversationId: 'same-conversation' });
      await repository.create({ ...child(), parentConversationId: 'same-conversation' }, input());
      await repository.admit({ ...input('child', 'next-parent-run'), parentRunId: 'another-root', rootRunId: 'another-root' });
      await repository.claimDispatch('child', 'interrupted-dispatch', now, 1);
      // Processing began, but the dispatch host died before recording markRunning.
      await db('runs').where({ id: 'run-1' }).update({ status: 'running' });

      if (closure === 'before_dispatch') await db('runs').where({ id: 'root' }).update({ status: 'cancelled' });

      const runs = sinon.createStubInstance(RunRepositoryImpl);

      runs.getById.callsFake(async id => {
        const row = await db('runs').where({ id }).first();

        return row ? { ...row, createdAt: now, updatedAt: now } : null;
      });
      const admission = {
        cancel: sinon.stub().callsFake(async runId => {
          await db('runs').where({ id: runId }).update({ cancelRequestedAt: later, statusDetail: 'cancelling' });
        }),
        prepare: sinon.stub().callsFake(async () => {
          await db('runs').where({ id: 'root' }).update({ status: 'cancelled' });

          throw new SubagentStateError('parent_closed');
        }),
        dispatch: sinon.stub().resolves(),
        reject: sinon.stub().resolves(),
      };
      const config = sinon.createStubInstance(ConfigService);

      config.getOptionalString.returns('bullmq');
      const policy = sinon.createStubInstance(SubagentPolicyResolver);

      policy.resolveScheduling.returns({ maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} });
      const dispatcher = new SubagentDispatchService(repository, runs, {} as RunExecutionSnapshotRepository,
        admission, sinon.createStubInstance(WinstonLoggerService), config,
        sinon.createStubInstance(SubagentAppService), policy);

      await dispatcher.dispatchPending();

      expect(await db('runs').where({ id: 'run-1' }).first()).to.include({ status: 'running', statusDetail: 'cancelling' });
      expect((await repository.getAdmission('owner', 'run-1'))?.state).to.equal('dispatching');
      expect((await repository.get('owner', 'child'))?.currentRunId).to.equal('run-1');
      expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 1 });
      expect(await repository.claimNextDispatch('blocked', later, 1000, policy.resolveScheduling())).to.be.undefined;
      sinon.assert.notCalled(admission.dispatch);
      sinon.assert.notCalled(admission.reject);

      await db('runs').where({ id: 'run-1' }).update({ status: 'cancelled' });
      await repository.reconcileTerminalAdmissions(later, 100);
      expect(await db('subagent_roots').where({ rootRunId: 'root' }).first()).to.include({ activeCount: 0 });
      expect((await repository.claimNextDispatch('next', later, 1000, policy.resolveScheduling()))?.admission.runId)
        .to.equal('next-parent-run');
    });
  }

});
