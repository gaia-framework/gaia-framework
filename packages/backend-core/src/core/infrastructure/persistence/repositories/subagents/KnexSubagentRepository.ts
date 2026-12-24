import { inject, injectable, optional } from 'inversify';
import { recordTelemetry } from '../../../../domain/ports/metrics/recordTelemetry.js';
import { verifyClaims } from './TeamResourceLeases.js';
import { TeamObserver } from './TeamObserver.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import CoreTypes from '../../../di/types.js';
import { SubagentStateError, type Subagent, type SubagentAdmission, type SubagentLimits, type SubagentWait } from '../../../../domain/models/subagents/Subagent.js';
import type {
  AdmitSubagentInput, SubagentAdmissionListInput, SubagentAdmissionResult, SubagentDispatchLease, SubagentListInput, SubagentRepository,
  SubagentModelRequestBudget, InitializeSubagentBudgetInput, SubagentModelUsage, ExtendSubagentBudgetInput, SubagentExecutionBudget,
} from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { SubagentScheduling } from '../../../../domain/models/subagents/SubagentScheduling.js';
import { KnexSubagentUsageLedger } from './KnexSubagentUsageLedger.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import type { SubagentWaitRequest, SubagentWaitDelivery, SubagentWaitSelection } from '../../../../domain/models/subagents/Subagent.js';
import { assertRunExecutionFence } from '../../dao/knex/RunExecutionFence.js';
import { readySubagentWaits, saveSubagentWaitDelivery, selectSubagentWait } from './KnexSubagentWait.js';
import { loadBoard, agentTeamFinalization, linkTeamAssignment } from './agentTeamFinalization.js';
import type { RecoverableSubagentFinalization, SubagentCompletion, SubagentFinalization } from '../../../../domain/models/subagents/Subagent.js';
import { classifyStoredAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { assertNoResolvedMediaForPersistence } from '../../../../domain/services/media/DurableMediaGuard.js';
import { KnexSubagentScheduler } from './KnexSubagentScheduler.js';

type Row = Record<string, unknown>;
const decode = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;

function observedReadiness(row: Row, wait: SubagentWait, now: Date): Date | undefined {
  if (row.missingClock || (row.editWake && wait.reason === 'tool_wait')) return;

  const candidates = [wait.timeoutAt, row.reportAt, wait.matchMode === 'any' && row.firstUnseen,
    !row.unfinished && row.lastCompletion].filter(Boolean).map(value => new Date(value as string | number).getTime());
  const ready = Math.max(wait.createdAt.getTime(), Math.min(...candidates));

  return ready <= now.getTime() ? new Date(ready) : undefined;
}

@injectable()
export class KnexSubagentRepository implements SubagentRepository {
  private readonly scheduler = new KnexSubagentScheduler();

  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  verifyTeamClaims(userId: string, runId: string, count: number) {
    return verifyClaims(this.db, userId, runId, count);
  }

  async assertExecutionBudgetActive(userId: string, runId: string, now: Date): Promise<void> {
    const run = await this.db('runs').where({ id: runId, userId }).first('id', 'rootRunId');
    if (!run) throw new SubagentStateError('not_found');
    const root = await this.db('subagent_roots').where({ rootRunId: run.rootRunId ?? run.id, userId }).first('deadlineAt');
    if (!root || (root.deadlineAt != null && Number(root.deadlineAt) <= now.getTime()))
      throw new SubagentStateError('budget_exhausted');
  }

  initializeExecutionBudget(userId: string, runId: string, input: InitializeSubagentBudgetInput): Promise<void> {
    return new KnexSubagentUsageLedger(this.db).initialize(userId, runId, input);
  }

  getOrInitializeExecutionBudget(userId: string, runId: string, input: InitializeSubagentBudgetInput): Promise<SubagentExecutionBudget> {
    return new KnexSubagentUsageLedger(this.db).getOrInitialize(userId, runId, input);
  }

  reserveModelRequest(userId: string, runId: string, budget: SubagentModelRequestBudget): Promise<string> {
    return new KnexSubagentUsageLedger(this.db).reserve(userId, runId, budget);
  }

  settleModelRequest(userId: string, runId: string, reservationId: string, usage?: SubagentModelUsage): Promise<void> {
    return new KnexSubagentUsageLedger(this.db).settle(userId, runId, reservationId, usage);
  }

  getExecutionBudget(userId: string, runId: string): Promise<SubagentExecutionBudget | undefined> {
    return new KnexSubagentUsageLedger(this.db).get(userId, runId);
  }

  extendExecutionBudget(userId: string, runId: string, input: ExtendSubagentBudgetInput): Promise<SubagentExecutionBudget> {
    return new KnexSubagentUsageLedger(this.db).extend(userId, runId, input);
  }

  async beginParentFinalization(userId: string, parentRunId: string, now: Date, completion?: SubagentCompletion,
    authority?: RunExecutionAuthority): Promise<SubagentFinalization> {
    return await this.db.transaction(async trx => {
      if (authority) {
        if (authority.runId !== parentRunId) throw new SubagentStateError('not_found');
        await assertRunExecutionFence(trx, authority);
      }
      const accepting = await this.lockParent(trx, trx('runs').where({ id: parentRunId, userId }).select('id'));

      if (!accepting) throw new SubagentStateError('parent_closed');

      await trx('subagent_roots').insert({ rootRunId: parentRunId, userId, maxConcurrent: 3 }).onConflict('rootRunId').ignore();

      if (!await this.lockRoot(trx, parentRunId, userId)) throw new SubagentStateError('not_found');

      const outstanding = await trx('subagent_admissions as a').join('subagents as s', 's.id', 'a.subagentId')
        .leftJoin('runs as r', 'r.id', 'a.runId')
        .leftJoin('subagent_observations as o', join => join.on('o.childRunId', 'a.runId').andOn('o.parentRunId', 'a.parentRunId').andOn('o.userId', 'a.userId'))
        .where({ 'a.parentRunId': parentRunId, 's.userId': userId, 'a.userId': userId })
        .where(builder => builder.whereNull('o.childRunId').orWhereNull('r.status').orWhereNotIn('r.status', ['completed', 'failed', 'cancelled']))
        .orderBy('a.createdAt').orderBy('a.runId').limit(100).select('a.runId');

      if (outstanding.length) return { kind: 'join', childRunIds: outstanding.map(row => String(row.runId)) };

      const team = await agentTeamFinalization(trx, userId, parentRunId, now, new TeamObserver(this.db, this.metrics));
      if (team) {
        const id = { userId, parentRunId };
        const prior = await trx('subagent_finalizations').where(id).first();
        if (prior?.completion && prior.decisionRevision == null)
          return { kind: 'sealed', completion: decode<SubagentCompletion>(prior.completion) };
        if (!completion) throw new Error('Team finalization requires the proposed answer');
        assertNoResolvedMediaForPersistence(completion);
        if (team.kind === 'needs_decision' && prior?.decisionRevision === team.revision && prior.decisionCheckpointId)
          throw classifyStoredAIExecutionFailure('team_decision_required');

        // Store the canonical candidate atomically with the seal or pending decision.
        // A crash before the continuation is linked can then repeat the handoff safely.
        await trx('subagent_finalizations').insert({ ...id, completion: JSON.stringify(completion),
          decisionRevision: team.kind === 'needs_decision' ? team.revision : null,
          decisionObservation: team.kind === 'needs_decision' ? team.observation : null,
          decisionCheckpointId: null }).onConflict('parentRunId').merge();
        if (team.kind === 'needs_decision') return team;
      }

      await trx('subagent_roots').where({ rootRunId: parentRunId, userId }).update({ admissionClosedAt: now });

      return team ? { kind: 'sealed', completion } : { kind: 'sealed' };
    });
  }

  async recoverFinalization(userId: string, parentRunId: string): Promise<RecoverableSubagentFinalization | undefined> {
    const row = await this.db('subagent_finalizations').where({ userId, parentRunId })
      .whereNull('decisionCheckpointId').whereNotNull('completion').first();
    if (!row) return undefined;
    const completion = decode<SubagentCompletion>(row.completion);
    if (row.decisionRevision == null) return { kind: 'sealed', completion };
    return { kind: 'needs_decision', revision: row.decisionRevision, observation: row.decisionObservation, completion };
  }

  async create(subagent: Subagent, input: AdmitSubagentInput, limits: SubagentLimits = { maxTotal: null, maxConcurrent: 3, maxDepth: 1 }): Promise<SubagentAdmissionResult> {
    if (limits.maxDepth < 1 || subagent.parentRunId !== subagent.rootRunId)
      throw new SubagentStateError('depth_limit');

    if (subagent.id !== input.subagentId || subagent.userId !== input.userId
      || (input.parentRunId && input.parentRunId !== subagent.parentRunId)
      || (input.rootRunId && input.rootRunId !== subagent.rootRunId))
      throw new SubagentStateError('not_found');

    return await this.db.transaction(async trx => {
      const parentAccepting = await this.lockParent(trx, trx('runs').where({ id: subagent.parentRunId, userId: input.userId }).select('id'));

      await trx('subagent_roots').insert({
        rootRunId: subagent.rootRunId,
        userId: subagent.userId,
        maxConcurrent: limits.maxConcurrent,
        maxAdmissionsPolicy: limits.maxAdmissions ?? null,
        maxRequests: limits.maxRequests ?? null,
        maxReservedOutputTokens: limits.maxReservedOutputTokens ?? null,
        usagePolicyCaptured: Object.hasOwn(limits, 'maxRequests'),
        deadlineAt: limits.deadlineAt !== undefined ? limits.deadlineAt
          : limits.maxTaskDurationMs == null ? null : input.now.getTime() + limits.maxTaskDurationMs,
        maxReservedInputTokens: limits.maxReservedInputTokens ?? null,
        maxReservedCostMicroUnits: limits.maxReservedCostMicroUnits ?? null,
      })
        .onConflict('rootRunId').ignore();

      if (!await this.lockRoot(trx, subagent.rootRunId, input.userId))
        throw new SubagentStateError('not_found');

      const existing = await trx('subagents').where({ userId: input.userId, rootRunId: subagent.rootRunId })
        .where(builder => builder.where({ id: subagent.id }).orWhere({ spawnIdempotencyKey: input.idempotencyKey })).first();

      if (existing)
        return this.admitLocked(trx, existing, { ...input, subagentId: existing.id }, parentAccepting);

      if (!parentAccepting || await this.parentAdmissionSealed(trx, subagent.rootRunId, input.userId))
        throw new SubagentStateError('parent_closed');

      if (await trx('subagent_admissions').where({ runId: subagent.parentRunId }).first('runId'))
        throw new SubagentStateError('depth_limit');

      const row = {
        ...subagent,
        parentConversationId: subagent.parentConversationId ??
          (await trx('runs').where({ id: subagent.parentRunId, userId: subagent.userId }).first('conversationId'))?.conversationId ?? null,
        name: subagent.name,
        configuration: JSON.stringify(subagent.configuration),
        lifecycle: 'open',
        revision: 1,
        spawnIdempotencyKey: input.idempotencyKey,
        nextSequence: 1,
        currentRunId: null,
        latestRunId: null,
        closedAt: null,
      };

      await this.createConversation(trx, subagent);
      await trx('subagents').insert(row);

      return this.admitLocked(trx, row, { ...input, limits }, parentAccepting);
    });
  }

  async admit(input: AdmitSubagentInput): Promise<SubagentAdmissionResult> {
    return await this.db.transaction(async trx => {
      const parents = input.parentRunId
        ? trx('runs').where({ id: input.parentRunId, userId: input.userId }).select('id')
        : trx('subagents').where({ id: input.subagentId, userId: input.userId }).select('parentRunId');
      const parentAccepting = await this.lockParent(trx, parents, input.userId);
      const row = await this.lockSubagent(trx, input.subagentId, input.userId);
      if (!row)
        throw new SubagentStateError('not_found');
      await this.ensureAssignmentRoot(trx, row, input);
      return this.admitLocked(trx, row, input, parentAccepting);
    });
  }

  async getAdmissionByParentInvocation(userId: string, parentRunId: string, idempotencyKey: string): Promise<SubagentAdmission | undefined> {
    const row = await this.db('subagent_admissions').where({ userId, parentRunId, idempotencyKey }).first();

    return row ? this.admission(row) : undefined;
  }

  async findSpawnReplay(userId: string, parentRunId: string, key: string, hash: string): Promise<SubagentAdmissionResult | undefined> {
    const row = await this.db('subagents').where({ userId, parentRunId, spawnIdempotencyKey: key }).first('id');
    return row ? this.findAdmissionReplay(userId, String(row.id), key, hash) : undefined;
  }

  async findAdmissionReplay(userId: string, subagentId: string, key: string, hash: string): Promise<SubagentAdmissionResult | undefined> {
    const row = await this.db('subagent_admissions').where({ userId, subagentId, idempotencyKey: key }).first();
    if (!row) return undefined;
    if (row.requestHash !== hash) throw new SubagentStateError('idempotency_conflict');
    const subagent = await this.get(userId, subagentId);
    return subagent ? { subagent, admission: this.admission(row), replayed: true } : undefined;
  }

  async get(userId: string, subagentId: string): Promise<Subagent | undefined> {
    const row = await this.db('subagents').where({ id: subagentId, userId }).first();
    return row ? this.subagent(row) : undefined;
  }

  async getByConversationId(userId: string, conversationId: string): Promise<Subagent | undefined> {
    const row = await this.db('subagents').where({ userId, conversationId }).first();
    return row ? this.subagent(row) : undefined;
  }

  async getByRunId(userId: string, runId: string): Promise<Subagent | undefined> {
    const admission = await this.getAdmission(userId, runId);
    return admission ? this.get(userId, admission.subagentId) : undefined;
  }

  async list(input: SubagentListInput): Promise<{ items: Subagent[]; nextCursor?: string }> {
    const limit = Math.max(1, Math.min(100, input.limit));
    const query = this.db('subagents').where({ userId: input.userId }).orderBy('id').limit(limit + 1);
    if (input.rootRunId) query.where({ rootRunId: input.rootRunId });
    if (input.parentRunId) query.whereExists(this.db('subagent_admissions as a').select(this.db.raw('1'))
      .whereRaw('?? = ??', ['a.subagentId', 'subagents.id']).where({ 'a.userId': input.userId, 'a.parentRunId': input.parentRunId }));
    if (input.parentConversationId) query.where({ parentConversationId: input.parentConversationId });
    if (input.cursor) query.where('id', '>', input.cursor);
    const rows = await query;
    const items = rows.slice(0, limit).map(row => this.subagent(row));
    return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
  }

  async getAdmission(userId: string, runId: string): Promise<SubagentAdmission | undefined> {
    const row = await this.db('subagent_admissions').where({ userId, runId }).first();
    return row ? this.admission(row) : undefined;
  }

  async listAdmissions(userId: string, subagentId: string, parentRunId?: string): Promise<SubagentAdmission[]> {
    const query = this.db('subagent_admissions').where({ userId, subagentId }).orderBy('sequence', 'desc').limit(100);

    if (parentRunId) query.where({ parentRunId });

    return (await query)
      .reverse().map(row => this.admission(row));
  }

  async listAdmissionPage(input: SubagentAdmissionListInput): Promise<{ items: SubagentAdmission[]; nextCursor?: string }> {
    const limit = Math.max(1, Math.min(100, input.limit));
    const query = this.db('subagent_admissions as a').where('a.userId', input.userId);

    if (input.subagentId) query.where('a.subagentId', input.subagentId);

    if (input.parentRunId) query.where('a.parentRunId', input.parentRunId);

    if (input.pendingOnly) query.whereNot('a.state', 'settled');

    if (input.excludeRunIds?.length) query.whereNotIn('a.runId', [...input.excludeRunIds]);

    if (input.unobservedOnly) query.whereNotExists(this.db('subagent_observations as o').select(this.db.raw('1'))
      .whereRaw('?? = ??', ['o.childRunId', 'a.runId']).whereRaw('?? = ??', ['o.parentRunId', 'a.parentRunId'])
      .where('o.userId', input.userId));

    if (input.observedOnly) query.whereExists(this.db('subagent_observations as o').select(this.db.raw('1'))
      .whereRaw('?? = ??', ['o.childRunId', 'a.runId']).whereRaw('?? = ??', ['o.parentRunId', 'a.parentRunId'])
      .where('o.userId', input.userId));

    if (input.cursor) {
      const cursor = await this.db('subagent_admissions').where({ userId: input.userId, runId: input.cursor }).first();

      if (!cursor || (input.subagentId && cursor.subagentId !== input.subagentId)
        || (input.parentRunId && cursor.parentRunId !== input.parentRunId)) throw new SubagentStateError('not_found');

      const comparison = input.newestFirst ? '<' : '>';
      if (input.subagentId) query.where('a.sequence', comparison, cursor.sequence);
      else query.where(builder => builder.where('a.createdAt', comparison, cursor.createdAt).orWhere(same =>
        same.where('a.createdAt', cursor.createdAt).where('a.runId', comparison, cursor.runId)));
    }

    const direction = input.newestFirst ? 'desc' : 'asc';
    if (input.subagentId) query.orderBy('a.sequence', direction);
    else query.orderBy('a.createdAt', direction).orderBy('a.runId', direction);

    const rows = await query.limit(limit + 1).select('a.*');
    const items = rows.slice(0, limit).map(row => this.admission(row));

    return { items, nextCursor: rows.length > limit ? items.at(-1)?.runId : undefined };
  }

  async listDispatchCandidates(now: Date, limit: number): Promise<string[]> {
    const rows = await this.db('subagent_admissions as a').join('subagents as s', 's.id', 'a.subagentId')
      .join('subagent_roots as root', 'root.rootRunId', 'a.rootRunId')
      .where('s.lifecycle', 'open').where('a.nextAttemptAt', '<=', now.getTime())
      .where(builder => builder.where(queued => queued.where('a.state', 'queued').whereNull('s.currentRunId')
        .whereRaw('?? < ??', ['root.activeCount', 'root.maxConcurrent'])).orWhere(expired =>
        expired.where('a.state', 'dispatching').where('a.leaseExpiresAt', '<=', now.getTime())))
      .groupBy('a.subagentId').orderByRaw('MIN(a."createdAt") ASC')
      .limit(Math.max(1, Math.min(limit, 100))).select('a.subagentId');
    return rows.map(row => String(row.subagentId));
  }

  async listAdmissionsForClosedParents(limit: number): Promise<SubagentAdmission[]> {
    const rows = await this.db('subagent_admissions as a').leftJoin('runs as parent', 'parent.id', 'a.parentRunId')
      .leftJoin('subagents as worker', join => join.on('worker.id', 'a.subagentId').andOn('worker.userId', 'a.userId'))
      .whereNot('a.state', 'settled').where(builder => builder.whereNull('parent.id')
        .orWhereIn('parent.status', ['completed', 'failed', 'cancelled']).orWhereNotNull('parent.cancelRequestedAt')
        .orWhereIn('worker.lifecycle', ['closing', 'closed']))
      .orderBy('a.updatedAt').limit(Math.max(1, Math.min(limit, 100))).select('a.*');
    return rows.map(row => this.admission(row));
  }

  async claimDispatch(subagentId: string, token: string, now: Date, leaseMs: number, maxConcurrent?: number): Promise<SubagentDispatchLease | undefined> {
    return await this.db.transaction(trx => this.claimWithin(trx, subagentId, token, now, leaseMs, maxConcurrent));
  }

  async claimNextDispatch(token: string, now: Date, leaseMs: number, scheduling: SubagentScheduling): Promise<SubagentDispatchLease | undefined> {
    return await this.db.transaction(async trx => {
      const revision = await this.scheduler.lock(trx);
      const subagentId = await this.scheduler.select(trx, now, scheduling);
      if (!subagentId) return undefined;

      const lease = await this.claimWithin(trx, subagentId, token, now, leaseMs);
      if (lease) await this.scheduler.recordTurn(trx, lease.subagent.userId, revision);
      return lease;
    });
  }

  private async claimWithin(trx: Knex.Transaction, subagentId: string, token: string, now: Date, leaseMs: number, maxConcurrent?: number): Promise<SubagentDispatchLease | undefined> {
    const row = await this.lockSubagent(trx, subagentId);
    if (row?.lifecycle !== 'open') return undefined;
    const admission = await this.dispatchableAdmission(trx, row, now);
    if (!admission) return undefined;

    if (admission.state === 'queued') {
      const root = await trx('subagent_roots').where({ rootRunId: admission.rootRunId }).first('maxConcurrent');
      const reserved = await trx('subagent_roots').where({ rootRunId: admission.rootRunId })
        .where('activeCount', '<', maxConcurrent ?? Number(root.maxConcurrent)).increment('activeCount', 1);
      if (!reserved) return undefined;
    }

    const expiresAt = new Date(now.getTime() + leaseMs);
    await trx('subagent_admissions').where({ runId: admission.runId }).update({
      state: 'dispatching', leaseToken: token, leaseExpiresAt: expiresAt.getTime(), updatedAt: now,
    });
    await this.updateSubagent(trx, row, { currentRunId: admission.runId }, now);
    return {
      subagent: (await this.getWithin(trx, String(row.id)))!,
      admission: this.admission({ ...admission, state: 'dispatching', updatedAt: now }), token, expiresAt,
    };
  }

  async renewDispatch(lease: SubagentDispatchLease, now: Date, leaseMs: number): Promise<boolean> {
    return (await this.leaseQuery(this.db, lease, now).update({ leaseExpiresAt: now.getTime() + leaseMs })) === 1;
  }

  async prepareReadyForDispatch(lease: SubagentDispatchLease, now: Date): Promise<boolean> {
    return await this.db.transaction(async trx => {
      const row = await this.lockSubagent(trx, lease.subagent.id, lease.subagent.userId);

      if (!row || !await this.leaseQuery(trx, lease, now).first('runId')) return false;

      const parent = await trx('runs').where({ id: lease.admission.parentRunId ?? row.parentRunId, userId: row.userId }).first('status', 'statusDetail', 'cancelRequestedAt');

      if (parent?.statusDetail === 'waiting_for_budget') return false;

      if (!parent || !['queued', 'running'].includes(parent.status) || parent.cancelRequestedAt)
        throw new SubagentStateError('parent_closed');

      const root = await trx('subagent_roots').where({ rootRunId: lease.admission.rootRunId ?? row.rootRunId }).first('deadlineAt');

      if (root?.deadlineAt && Number(root.deadlineAt) <= now.getTime()) throw new SubagentStateError('budget_exhausted');

      if (!await trx('run_execution_snapshots').where({ runId: lease.admission.runId }).first('runId')) return false;

      const run = await trx('runs').where({ id: lease.admission.runId, userId: lease.subagent.userId }).first();

      if (!run || run.cancelRequestedAt || run.statusDetail === 'waiting_for_budget' || !['queued', 'running'].includes(run.status)) return false;

      if (run.status === 'queued') {
        await trx('runs').where({ id: run.id, status: 'queued' }).whereNull('cancelRequestedAt')
          .update({ statusDetail: null, updatedAt: now });
      }

      return true;
    });
  }

  async markRunning(lease: SubagentDispatchLease, now: Date): Promise<boolean> {
    return (await this.leaseQuery(this.db, lease, now).update({
      state: 'running', leaseToken: null, leaseExpiresAt: 0, updatedAt: now,
    })) === 1;
  }

  async releaseDispatch(lease: SubagentDispatchLease, retryAt: Date, now: Date): Promise<boolean> {
    return await this.db.transaction(async trx => {
      const row = await this.lockSubagent(trx, lease.subagent.id, lease.subagent.userId);
      if (!row) return false;
      const run = await trx('runs').where({ id: lease.admission.runId }).first('status');
      if (run?.status === 'running') {
        return (await this.leaseQuery(trx, lease, now).update({ state: 'running', leaseToken: null, leaseExpiresAt: 0, updatedAt: now })) === 1;
      }
      const changed = await this.leaseQuery(trx, lease, now).update({
        state: row.lifecycle === 'open' ? 'queued' : 'settled', leaseToken: null, leaseExpiresAt: 0,
        nextAttemptAt: retryAt.getTime(), updatedAt: now, settledAt: row.lifecycle === 'open' ? null : now,
      });
      if (!changed) return false;
      await trx('runs').where({ id: lease.admission.runId, status: 'queued' }).whereNull('cancelRequestedAt')
        .update({ statusDetail: 'queued_subagent', updatedAt: now });
      await this.releaseSlot(trx, row, lease.admission.rootRunId ?? String(row.rootRunId), now);
      return true;
    });
  }

  async settleRun(userId: string, runId: string, now: Date): Promise<Subagent | undefined> {
    return await this.db.transaction(async trx => {
      const admission = await trx('subagent_admissions').where({ userId, runId }).first();
      if (!admission) return undefined;
      const row = await this.lockSubagent(trx, admission.subagentId, userId);
      if (!row) return undefined;
      const current = await trx('subagent_admissions').where({ userId, runId }).first();
      if (current.state === 'settled') return this.subagent(row);
      await trx('subagent_admissions').where({ runId }).update({
        state: 'settled', leaseToken: null, leaseExpiresAt: 0, updatedAt: now, settledAt: now,
      });
      if (current.state !== 'queued') await this.releaseSlot(trx, row, String(current.rootRunId), now);
      return this.getWithin(trx, String(row.id));
    });
  }

  async reconcileTerminalAdmissions(now: Date, limit: number): Promise<number> {
    const rows = await this.db('subagent_admissions as a').join('runs as r', 'r.id', 'a.runId')
      .whereNot('a.state', 'settled').whereIn('r.status', ['completed', 'failed', 'cancelled'])
      .orderBy('a.updatedAt').limit(Math.max(1, Math.min(limit, 100))).select('a.userId', 'a.runId');
    for (const row of rows) await this.settleRun(String(row.userId), String(row.runId), now);
    return rows.length;
  }

  async close(userId: string, subagentId: string, now: Date): Promise<Subagent | undefined> {
    return await this.db.transaction(async trx => {
      const row = await this.lockSubagent(trx, subagentId, userId);
      if (!row) return undefined;
      if (row.lifecycle === 'closed') return this.subagent(row);
      // Persist revocation with closure so a crash before the cancellation signal
      // cannot leave the current child authorized. Settlement still owns its slot.
      if (row.currentRunId) await trx('runs').where({ id: row.currentRunId, userId, subagentId })
        .whereIn('status', ['queued', 'running']).whereNull('cancelRequestedAt')
        .update({ cancelRequestedAt: now, updatedAt: now });
      const queued = await trx('subagent_admissions').where({ subagentId, state: 'queued' }).select('runId');
      await trx('runs').whereIn('id', queued.map(item => item.runId)).where({ status: 'queued' }).update({
        status: 'cancelled', statusDetail: null, updatedAt: now, completedAt: now,
      });
      await trx('subagent_admissions').where({ subagentId, state: 'queued' }).update({
        state: 'settled', updatedAt: now, settledAt: now,
      });
      await this.updateSubagent(trx, row, {
        lifecycle: row.currentRunId ? 'closing' : 'closed', closedAt: row.currentRunId ? null : now,
      }, now);
      return this.getWithin(trx, subagentId);
    });
  }

  selectWait(request: SubagentWaitRequest, authority?: RunExecutionAuthority): Promise<SubagentWaitSelection> {
    return selectSubagentWait(this.db, request, authority);
  }

  saveWaitDelivery(request: SubagentWaitRequest, delivery: SubagentWaitDelivery, authority?: RunExecutionAuthority) {
    return saveSubagentWaitDelivery(this.db, request, delivery, authority);
  }

  async parkWait(wait: SubagentWait, authority?: RunExecutionAuthority): Promise<void> {
    await this.db.transaction(async trx => {
      if (authority) {
        if (authority.runId !== wait.parentRunId) throw new SubagentStateError('not_found');
        await assertRunExecutionFence(trx, authority);
      }

      if (wait.checkpointId && !await trx('run_approval_checkpoints')
        .where({ id: wait.checkpointId, runId: wait.parentRunId, status: 'context_wait' }).first('id')) {
        throw new SubagentStateError('parent_closed');
      }

      const { decisionRevision, ...registration } = wait;
      if (decisionRevision !== undefined) {
        const linked = await trx('subagent_finalizations').where({ userId: wait.userId, parentRunId: wait.parentRunId,
          decisionRevision }).whereNull('decisionCheckpointId')
          .update({ decisionCheckpointId: wait.checkpointId, completion: null, decisionObservation: null });
        if (!linked) throw new SubagentStateError('parent_closed');
      }
      let waitForOwner = false;
      if (decisionRevision !== undefined) {
        const current = await trx('subagent_boards').where({ rootRunId: wait.parentRunId, userId: wait.userId })
          .update({ revision: trx.ref('revision') });
        if (current) {
          const board = await loadBoard(trx, { rootRunId: wait.parentRunId, userId: wait.userId });
          waitForOwner = board?.strategy === 'supervised' && board.revision === decisionRevision &&
            board.tasks.some(task => task.state !== 'accepted' && task.state !== 'abandoned');
        }
      }
      const row = { ...registration, reason: waitForOwner ? 'team_owner' : wait.reason ?? 'tool_wait', matchMode: wait.matchMode ?? 'all',
        checkpointId: wait.checkpointId ?? null, childRunIds: JSON.stringify(wait.childRunIds), timeoutAt: wait.timeoutAt?.getTime() ?? null };
      await trx('subagent_waits').insert(row).onConflict('parentRunId').ignore();
      const changed = await trx('subagent_waits').where({ parentRunId: wait.parentRunId, userId: wait.userId }).update(row);
      if (!changed) throw new SubagentStateError('not_found');
      await trx('subagent_wait_runs').where({ parentRunId: wait.parentRunId }).del();
      const ids = [...new Set(wait.childRunIds)];
      if (ids.length) await trx('subagent_wait_runs').insert(ids.map(childRunId => ({ parentRunId: wait.parentRunId, childRunId })));
    });
  }

  async getWait(userId: string, parentRunId: string): Promise<SubagentWait | undefined> {
    const row = await this.db('subagent_waits').where({ userId, parentRunId }).first();
    return row ? this.wait(row) : undefined;
  }

  async clearWait(userId: string, parentRunId: string): Promise<void> {
    await this.db('subagent_waits').where({ userId, parentRunId }).del();
  }

  async isWaitReady(userId: string, parentRunId: string, now: Date, source?: 'execution'): Promise<boolean> {
    let observe = false;
    recordTelemetry(() => { observe = source === 'execution' && this.metrics?.isEnabled?.() === true; });

    const row = await readySubagentWaits(this.db, now, observe)
      .where({ 'w.userId': userId, 'w.parentRunId': parentRunId })
      .first(observe ? 'w.*' : 'w.checkpointId');
    if (!row) return false;

    if (row.checkpointId) {
      const checkpoint = await this.db('run_approval_checkpoints')
        .where({ id: row.checkpointId, runId: parentRunId, status: 'context_wait' }).first('id');
      if (!checkpoint) return false;
    }

    // Polls, hints and re-dispatches can all see the same ready row. Only time the engine check.
    if (observe) {
      recordTelemetry(() => {
        const ready = observedReadiness(row, this.wait(row), now);
        if (ready) this.metrics?.recordHistogram('gaia.subagents.parent_wakeup', (now.getTime() - ready.getTime()) / 1000);
      });
    }

    return true;
  }

  async listReadyWaits(now: Date, limit: number): Promise<SubagentWait[]> {
    const rows = await readySubagentWaits(this.db, now)
      .where(q => q.whereNull('w.checkpointId').orWhereExists(this.db('runs as parent')
        .whereRaw('?? = ??', ['parent.id', 'w.parentRunId']).whereRaw('?? = ??', ['parent.userId', 'w.userId'])
        .where('parent.statusDetail', 'waiting_for_subagents')))
      .orderBy('w.createdAt').limit(Math.max(1, Math.min(limit, 100))).select('w.*');
    return rows.map((row: Row) => this.wait(row));
  }

  async getObservedRunIds(userId: string, parentRunId: string): Promise<string[]> {
    const rows = await this.db('subagent_observations').where({ userId, parentRunId }).orderBy('childRunId').select('childRunId');
    return rows.map(row => String(row.childRunId));
  }

  async markObservedRunIds(userId: string, parentRunId: string, runIds: string[]): Promise<void> {
    if (!runIds.length) return;
    await this.db.transaction(async trx => {
      const rows = await trx('subagent_admissions as a').join('subagents as s', 's.id', 'a.subagentId')
        .join('runs as r', 'r.id', 'a.runId')
        .where({ 'a.userId': userId, 's.userId': userId, 'a.parentRunId': parentRunId, 'r.userId': userId })
        .whereIn('a.runId', [...new Set(runIds)]).whereIn('r.status', ['completed', 'failed', 'cancelled']).select('a.runId');
      if (!rows.length) return;
      await trx('subagent_observations').insert(rows.map(row => ({ userId, parentRunId, childRunId: row.runId })))
        .onConflict(['userId', 'parentRunId', 'childRunId']).ignore();
    });
  }

  private async admitLocked(trx: Knex.Transaction, row: Row, input: AdmitSubagentInput, parentAccepting: boolean): Promise<SubagentAdmissionResult> {
    const previous = await trx('subagent_admissions').where({ subagentId: row.id, idempotencyKey: input.idempotencyKey }).first();

    if (previous) {
      if (previous.requestHash !== input.requestHash) throw new SubagentStateError('idempotency_conflict');

      return { subagent: this.subagent(row), admission: this.admission(previous), replayed: true };
    }

    const parentRunId = input.parentRunId ?? String(row.parentRunId);
    const rootRunId = input.rootRunId ?? String(row.rootRunId);

    if (!parentAccepting || await this.parentAdmissionSealed(trx, rootRunId, input.userId))
      throw new SubagentStateError('parent_closed');

    if (row.lifecycle !== 'open') throw new SubagentStateError('closed');

    const participated = await trx('subagent_admissions').where({ subagentId: row.id, rootRunId }).first('runId');

    if (!participated) {
      // Capacity applies to retained active worker resources, never lifetime identities.
      if (input.limits?.maxTotal != null) {
        const workers = await trx('subagents').where({ userId: input.userId })
          .whereExists(trx('subagent_admissions as a').select(trx.raw('1')).where({ 'a.rootRunId': rootRunId, 'a.userId': input.userId })
            .whereRaw('?? = ??', ['a.subagentId', 'subagents.id']))
          .where('lifecycle', '!=', 'closed').whereNot('id', String(row.id)).count({ count: '*' }).first();

        if (Number(workers?.count ?? 0) >= input.limits.maxTotal) throw new SubagentStateError('total_limit');
      }

      await trx('subagent_roots').where({ rootRunId, userId: input.userId }).increment('totalCount', 1);
    }

    const reserved = await trx('subagent_roots').where({ rootRunId, userId: input.userId })
      .where(builder => builder.whereNull('maxAdmissionsPolicy').orWhereRaw('?? < ??', ['admissionCount', 'maxAdmissionsPolicy']))
      .where(builder => builder.whereNull('deadlineAt').orWhere('deadlineAt', '>', input.now.getTime()))
      .increment('admissionCount', 1);

    if (!reserved) throw new SubagentStateError('budget_exhausted');

    const admission = {
      runId: input.runId,
      userId: input.userId,
      subagentId: input.subagentId,
      parentRunId,
      rootRunId,
      configuration: JSON.stringify(input.configuration ?? decode(row.configuration)),
      sequence: Number(row.nextSequence),
      content: JSON.stringify(input.content),
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      state: 'queued',
      createdAt: input.now,
      updatedAt: input.now,
    };

    await trx('subagent_admissions').insert(admission);
    await trx('runs').insert({
      id: input.runId,
      conversationId: row.conversationId,
      userId: input.userId,
      triggerMessageId: input.triggerMessageId ?? randomUUID(),
      status: 'queued',
      statusDetail: 'queued_subagent',
      engineType: 'native',
      subagentId: row.id,
      parentRunId,
      rootRunId,
      createdAt: input.now,
      updatedAt: input.now,
    });
    const teamCommit = input.teamOperation
      ? await linkTeamAssignment(trx, input.teamOperation, input.subagentId, input.runId, new TeamObserver(this.db, this.metrics), (input.configuration ?? decode<Subagent['configuration']>(row.configuration)).model)
      : undefined;

    await this.updateSubagent(trx, row, { nextSequence: Number(row.nextSequence) + 1, latestRunId: input.runId }, input.now);

    return {
      subagent: (await this.getWithin(trx, input.subagentId))!,
      admission: this.admission(admission),
      ...(teamCommit && { teamCommit }),
      replayed: false
    };
  }

  // A write before any mutable reads serializes each root on PostgreSQL and SQLite.
  // SQLite cannot safely emulate this authority with an in-process mutex.
  private async lockRoot(trx: Knex.Transaction, rootRunId: string, userId: string): Promise<boolean> {
    return (await trx('subagent_roots').where({ rootRunId, userId }).increment('revision', 1)) === 1;
  }

  private async parentAdmissionSealed(trx: Knex.Transaction, rootRunId: string, userId: string): Promise<boolean> {
    const root = await trx('subagent_roots').where({ rootRunId, userId }).first('admissionClosedAt');
    return Boolean(root?.admissionClosedAt);
  }

  private async lockParent(trx: Knex.Transaction, parentIds: Knex.QueryBuilder, userId?: string): Promise<boolean> {
    const query = trx('runs').whereIn('id', parentIds);
    if (userId) query.where({ userId });
    if (!await query.update({ updatedAt: trx.ref('updatedAt') })) throw new SubagentStateError('parent_closed');
    const parent = await trx('runs').whereIn('id', parentIds).first('status', 'cancelRequestedAt');
    return ['queued', 'running'].includes(parent.status) && !parent.cancelRequestedAt;
  }

  private async lockSubagent(trx: Knex.Transaction, id: string, userId?: string): Promise<Row | undefined> {
    const identity = userId ? { id, userId } : { id };
    if (!await trx('subagents').where(identity).update({ revision: trx.ref('revision') })) return undefined;
    return trx('subagents').where(identity).first();
  }

  private async ensureAssignmentRoot(trx: Knex.Transaction, row: Row, input: AdmitSubagentInput): Promise<void> {
    const parentRunId = input.parentRunId ?? String(row.parentRunId);
    const parent = await trx('runs').where({ id: parentRunId, userId: input.userId }).first();
    const origin = row.parentConversationId ? undefined
      : await trx('runs').where({ id: row.parentRunId, userId: input.userId }).first('conversationId');

    if (!parent || parent.conversationId !== (row.parentConversationId ?? origin?.conversationId))
      throw new SubagentStateError('not_found');

    const rootRunId = input.rootRunId ?? String(row.rootRunId);

    if (rootRunId !== (parent.rootRunId ?? parent.id) || parent.subagentId)
      throw new SubagentStateError('depth_limit');

    const limits = input.limits;

    await trx('subagent_roots').insert({
      rootRunId,
      userId: input.userId,
      maxConcurrent: limits?.maxConcurrent ?? 3,
      maxAdmissionsPolicy: limits?.maxAdmissions ?? null,
      maxRequests: limits?.maxRequests ?? null,
      maxReservedOutputTokens: limits?.maxReservedOutputTokens ?? null,
      usagePolicyCaptured: limits != null && Object.hasOwn(limits, 'maxRequests'),
      deadlineAt: limits?.deadlineAt !== undefined ? limits.deadlineAt
        : limits?.maxTaskDurationMs == null ? null : input.now.getTime() + limits.maxTaskDurationMs,
      maxReservedInputTokens: limits?.maxReservedInputTokens ?? null,
      maxReservedCostMicroUnits: limits?.maxReservedCostMicroUnits ?? null,
    }).onConflict('rootRunId').ignore();

    if (!await this.lockRoot(trx, rootRunId, input.userId)) throw new SubagentStateError('not_found');
  }

  private async dispatchableAdmission(trx: Knex.Transaction, row: Row, now: Date): Promise<Row | undefined> {
    const admission = row.currentRunId
      ? await trx('subagent_admissions').where({ runId: row.currentRunId }).first()
      : await trx('subagent_admissions').where({ subagentId: row.id, state: 'queued' }).orderBy('sequence').first();
    if (!admission || Number(admission.nextAttemptAt) > now.getTime()) return undefined;
    if (admission.state === 'running' || admission.state === 'settled') return undefined;
    if (admission.state === 'dispatching' && Number(admission.leaseExpiresAt) > now.getTime()) return undefined;
    return admission;
  }

  private leaseQuery(db: Knex | Knex.Transaction, lease: SubagentDispatchLease, now: Date) {
    return db('subagent_admissions').where({
      runId: lease.admission.runId, subagentId: lease.subagent.id, userId: lease.subagent.userId,
      state: 'dispatching', leaseToken: lease.token,
    }).where('leaseExpiresAt', '>', now.getTime());
  }

  private async releaseSlot(trx: Knex.Transaction, row: Row, rootRunId: string, now: Date): Promise<void> {
    await trx('subagent_roots').where({ rootRunId }).where('activeCount', '>', 0).decrement('activeCount', 1);
    await this.updateSubagent(trx, row, {
      currentRunId: null,
      ...(row.lifecycle === 'closing' ? { lifecycle: 'closed', closedAt: now } : {}),
    }, now);
  }

  private async updateSubagent(trx: Knex.Transaction, row: Row, changes: Row, now: Date): Promise<void> {
    await trx('subagents').where({ id: row.id, revision: row.revision })
      .update({ ...changes, revision: Number(row.revision) + 1, updatedAt: now });
  }

  private async getWithin(trx: Knex.Transaction, id: string): Promise<Subagent | undefined> {
    const row = await trx('subagents').where({ id }).first();
    return row ? this.subagent(row) : undefined;
  }

  private async createConversation(trx: Knex.Transaction, subagent: Subagent): Promise<void> {
    await trx('conversations').insert({
      id: subagent.conversationId, userId: subagent.userId, title: 'Subagent', purpose: 'subagent',
      model: subagent.configuration.model, settings: JSON.stringify(subagent.configuration.settings ?? {}),
      tools: JSON.stringify(subagent.configuration.tools), assistantId: subagent.assistantId ?? null,
      createdAt: subagent.createdAt, lastActivityAt: subagent.createdAt,
    });
    await trx('conversation_participants').insert({
      conversationId: subagent.conversationId, userId: subagent.userId, participantType: 'user', role: 'owner', joinedAt: subagent.createdAt,
    });
    await trx('conversation_participant_state').insert({ conversationId: subagent.conversationId, userId: subagent.userId });
  }

  private wait(row: Row): SubagentWait {
    return {
      userId: String(row.userId), parentRunId: String(row.parentRunId), childRunIds: decode(row.childRunIds),
      reason: row.reason === 'join' || row.reason === 'team_owner' ? 'join' : 'tool_wait',
      matchMode: row.matchMode === 'any' ? 'any' : 'all',
      checkpointId: typeof row.checkpointId === 'string' ? row.checkpointId : undefined,
      createdAt: new Date(row.createdAt as string | Date), timeoutAt: row.timeoutAt ? new Date(Number(row.timeoutAt)) : undefined,
    };
  }

  private subagent(row: Row): Subagent {
    return {
      id: String(row.id), userId: String(row.userId), parentRunId: String(row.parentRunId), rootRunId: String(row.rootRunId),
      parentConversationId: this.optionalId(row.parentConversationId, 'conversation'),
      conversationId: String(row.conversationId), assistantId: typeof row.assistantId === 'string' ? row.assistantId : undefined,
      name: String(row.name), configuration: decode(row.configuration), lifecycle: row.lifecycle as Subagent['lifecycle'], revision: Number(row.revision),
      currentRunId: this.optionalId(row.currentRunId), latestRunId: this.optionalId(row.latestRunId),
      createdAt: new Date(row.createdAt as string | Date), updatedAt: new Date(row.updatedAt as string | Date),
      closedAt: row.closedAt ? new Date(row.closedAt as string | Date) : undefined,
    };
  }

  private optionalId(value: unknown, kind: 'Run' | 'conversation' = 'Run'): string | undefined {
    if (value == null || value === '') return undefined;
    if (typeof value !== 'string') throw new Error(`Persisted subagent ${kind} ID must be a string`);
    return value;
  }

  private admission(row: Row): SubagentAdmission {
    return {
      runId: String(row.runId), subagentId: String(row.subagentId), userId: String(row.userId), sequence: Number(row.sequence),
      parentRunId: this.optionalId(row.parentRunId), rootRunId: this.optionalId(row.rootRunId),
      configuration: row.configuration ? decode(row.configuration) : undefined,
      content: decode(row.content), idempotencyKey: String(row.idempotencyKey), requestHash: String(row.requestHash),
      state: row.state as SubagentAdmission['state'], createdAt: new Date(row.createdAt as string | Date),
      updatedAt: new Date(row.updatedAt as string | Date), settledAt: row.settledAt ? new Date(row.settledAt as string | Date) : undefined,
    };
  }
}
