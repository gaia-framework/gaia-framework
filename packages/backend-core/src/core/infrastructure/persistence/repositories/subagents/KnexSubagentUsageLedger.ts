import { observeSettlement } from '../../../../../shared/utils/diagnostics/CostObservations.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Knex } from 'knex';
import { SubagentStateError } from '../../../../domain/models/subagents/Subagent.js';
import type { ExtendSubagentBudgetInput, InitializeSubagentBudgetInput, SubagentBudgetLimits, SubagentExecutionBudget, SubagentModelRequestBudget, SubagentModelUsage } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';

type Row = Record<string, unknown>;
const decode = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;
const persistedRunId = (value: unknown): string => {
  if (typeof value !== 'string' || value.length === 0) throw new SubagentStateError('not_found');

  return value;
};
const limitKeys = ['maxRequests', 'maxAdmissions', 'maxReservedInputTokens', 'maxReservedOutputTokens', 'maxReservedCostMicroUnits', 'deadlineAt'] as const;
const dimensions = [
  ['inputTokens', 'reservedInputTokens', 'maxReservedInputTokens', 'unknownInputRequests'],
  ['outputTokens', 'reservedOutputTokens', 'maxReservedOutputTokens', undefined],
  ['costMicroUnits', 'reservedCostMicroUnits', 'maxReservedCostMicroUnits', 'unknownCostRequests'],
] as const;

/** Persisted accounting authority. Root writes serialize SQLite and PostgreSQL callers. */
export class KnexSubagentUsageLedger {
  constructor(private readonly db: Knex) { }

  async initialize(userId: string, runId: string, policy: InitializeSubagentBudgetInput): Promise<void> {
    await this.db.transaction(async trx => {
      const run = await trx('runs').where({ id: runId, userId }).first('rootRunId');

      if (!run) throw new SubagentStateError('not_found');

      const rootRunId = persistedRunId(run.rootRunId ?? runId);

      await trx('subagent_roots').insert({
        rootRunId,
        userId,
        maxConcurrent: policy.maxConcurrent,
        maxRequests: policy.maxRequests ?? null,
        maxAdmissionsPolicy: policy.maxAdmissions ?? null,
        maxReservedInputTokens: policy.maxReservedInputTokens ?? null,
        maxReservedOutputTokens: policy.maxReservedOutputTokens ?? null,
        maxReservedCostMicroUnits: policy.maxReservedCostMicroUnits ?? null,
        deadlineAt: policy.deadlineAt !== undefined ? policy.deadlineAt
          : policy.maxTaskDurationMs == null ? null : policy.now.getTime() + policy.maxTaskDurationMs,
        usagePolicyCaptured: true,
      }).onConflict('rootRunId').ignore();
      // Pre-ledger new roots created by direct worker admission may not yet carry
      // physical request/output policy. Capture it outside the admission rollback.
      await trx('subagent_roots').where({ rootRunId, userId, usagePolicyCaptured: false }).update({
        maxRequests: policy.maxRequests ?? null,
        maxReservedOutputTokens: policy.maxReservedOutputTokens ?? null,
        usagePolicyCaptured: true,
      });
    });
  }

  async reserve(userId: string, runId: string, budget: SubagentModelRequestBudget): Promise<string> {
    this.validateUsage({
      inputTokens: budget.inputTokens,
      outputTokens: budget.outputTokens,
      costMicroUnits: budget.costMicroUnits
    });
    const captured = await this.getRoot(userId, runId);
    if (!captured?.usagePolicyCaptured)
      await this.initialize(userId, runId, { ...budget, maxConcurrent: budget.maxConcurrent ?? 3 });
    const requestId = budget.requestId ?? randomUUID();

    if (!requestId || requestId.length > 255) throw new SubagentStateError('idempotency_conflict');

    return this.db.transaction(async trx => {
      const lineage = await trx('runs').where({ id: runId, userId }).first('parentRunId');

      if (!lineage) throw new SubagentStateError('not_found');

      const parentId = persistedRunId(lineage.parentRunId ?? runId);
      const parent = await this.lockRun(trx, userId, parentId);
      const run = parentId === runId ? parent : await this.lockRun(trx, userId, runId);

      if (!run || run.parentRunId !== lineage.parentRunId) throw new SubagentStateError('not_found');

      const rootRunId = persistedRunId(run.rootRunId ?? runId);

      await this.lockRoot(trx, userId, rootRunId, true);
      const existing = await trx('subagent_usage_reservations').where({ runId, userId, requestId }).first();

      if (existing) {
        this.assertReplay(existing, budget);

        return String(existing.id);
      }

      if (!this.active(parent) || !this.active(run)) throw new SubagentStateError('parent_closed');

      const root = await trx('subagent_roots').where({ rootRunId, userId }).first();

      this.assertCapacity(root, budget);
      // The root row is locked. A replay above does not spend another slot.
      if (runId !== rootRunId && budget.teamLeadRequestReserve && root.maxRequests != null
          && Number(root.maxRequests) - Number(root.modelRequestCount) <= budget.teamLeadRequestReserve)
        throw new SubagentStateError('budget_exhausted');

      await trx('subagent_model_requests').insert({ runId, userId }).onConflict('runId').ignore();
      const requests = await trx('subagent_model_requests').where({ runId, userId }).first();

      if (budget.maxRunRequests != null && Number(requests.requestCount) >= budget.maxRunRequests)
        throw new SubagentStateError('budget_exhausted');

      const changes: Row = {
        modelRequestCount: Number(root.modelRequestCount) + 1,
        unresolvedCostRequests: Number(root.unresolvedCostRequests) + 1
      };

      for (const [usage, reserved, , unknown] of dimensions) {
        changes[reserved] = Number(root[reserved]) + (budget[usage] ?? 0);

        if (unknown && budget[usage] == null) changes[unknown] = Number(root[unknown]) + 1;
      }

      this.assertSafeCounters(changes);
      await trx('subagent_roots').where({ rootRunId, userId }).update(changes);
      await trx('subagent_model_requests').where({ runId, userId }).increment('requestCount', 1);
      const id = randomUUID();

      await trx('subagent_usage_reservations').insert({
        id,
        runId,
        rootRunId,
        userId,
        requestId,
        requestModel: budget.requestModel,
        reservedInputTokens: budget.inputTokens ?? null,
        reservedOutputTokens: budget.outputTokens,
        reservedCostMicroUnits: budget.costMicroUnits ?? null,
        pricing: budget.pricing ? JSON.stringify(budget.pricing) : null,
        createdAt: budget.now,
      });

      return id;
    });
  }

  async settle(userId: string, runId: string, reservationId: string, usage: SubagentModelUsage = {}): Promise<void> {
    this.validateUsage(usage);
    const observation = await this.db.transaction(async trx => {
      const row = await trx('subagent_usage_reservations').where({ id: reservationId, runId, userId }).first();

      if (!row) throw new SubagentStateError('not_found');

      await this.lockRoot(trx, userId, persistedRunId(row.rootRunId));
      const current = await trx('subagent_usage_reservations').where({ id: reservationId, runId, userId }).first();
      const previous = decode<SubagentModelUsage>(current.actualUsage) ?? {};
      const merged = { ...previous };

      for (const key of Object.keys(usage) as Array<keyof SubagentModelUsage>) {
        if (usage[key] == null) continue;

        if (previous[key] != null && previous[key] !== usage[key]) throw new SubagentStateError('idempotency_conflict');

        merged[key] = usage[key];
      }

      this.validateUsage(merged);
      const root = await trx('subagent_roots').where({ rootRunId: current.rootRunId, userId }).first();
      const changes: Row = {};
      const estimatedCost = merged.costMicroUnits == null ? this.estimateCost(current, merged) : undefined;
      const previousEstimatedCost = current.estimatedCostMicroUnits == null ? undefined : Number(current.estimatedCostMicroUnits);

      for (const [actual, reserved, , unknown] of dimensions) {
        if (actual === 'costMicroUnits') continue;

        if (previous[actual] != null || merged[actual] == null) continue;

        changes[reserved] = Number(root[reserved]) + merged[actual]! - Number(current[reserved] ?? 0);

        if (unknown && current[reserved] == null) changes[unknown] = Number(root[unknown]) - 1;
      }

      const previousCost = previous.costMicroUnits ?? previousEstimatedCost;
      const nextCost = merged.costMicroUnits ?? estimatedCost;

      if (nextCost != null && previousCost !== nextCost) {
        changes.reservedCostMicroUnits = Number(root.reservedCostMicroUnits) + nextCost - (previousCost ?? Number(current.reservedCostMicroUnits ?? 0));

        if (previousCost == null && current.reservedCostMicroUnits == null) changes.unknownCostRequests = Number(root.unknownCostRequests) - 1;
      }

      if (previous.costMicroUnits == null && merged.costMicroUnits != null) changes.unresolvedCostRequests = Number(root.unresolvedCostRequests) - 1;

      if (previousEstimatedCost !== estimatedCost) {
        changes.estimatedCostMicroUnits = Number(root.estimatedCostMicroUnits) + (estimatedCost ?? 0) - (previousEstimatedCost ?? 0);
        changes.estimatedCostRequests = Number(root.estimatedCostRequests) + (estimatedCost == null ? 0 : 1) - (previousEstimatedCost == null ? 0 : 1);
      }

      this.assertSafeCounters(changes);

      if (Object.keys(changes).length) await trx('subagent_roots').where({ rootRunId: current.rootRunId, userId }).update(changes);

      await trx('subagent_usage_reservations').where({ id: reservationId, runId, userId }).update({
        actualUsage: JSON.stringify(merged),
        estimatedCostMicroUnits: estimatedCost ?? null,
        settledAt: merged.inputTokens != null && merged.outputTokens != null && (merged.costMicroUnits != null || estimatedCost != null) ? new Date() : null,
      });

      return {
        model: current.requestModel ?? undefined,
        role: current.rootRunId === runId ? 'root' as const : 'subagent' as const,
        first: current.actualUsage == null,
        tokensComplete: merged.inputTokens != null && merged.outputTokens != null,
        reported: previous.costMicroUnits == null ? merged.costMicroUnits : undefined,
        estimated: previousEstimatedCost !== estimatedCost ? estimatedCost : undefined,
        replaced: previousEstimatedCost !== estimatedCost ? previousEstimatedCost : undefined,
      };
    });

    observeSettlement(observation);
  }

  async get(userId: string, runId: string): Promise<SubagentExecutionBudget | undefined> {
    const root = await this.getRoot(userId, runId);

    return root ? this.snapshot(root) : undefined;
  }

  async getOrInitialize(userId: string, runId: string, policy: InitializeSubagentBudgetInput): Promise<SubagentExecutionBudget> {
    let root = await this.getRoot(userId, runId);
    if (root?.usagePolicyCaptured) return this.snapshot(root);
    await this.initialize(userId, runId, policy);
    root = await this.getRoot(userId, runId);
    if (!root?.usagePolicyCaptured) throw new SubagentStateError('not_found');

    return this.snapshot(root);
  }

  private async getRoot(userId: string, runId: string): Promise<Row | undefined> {
    const rootId = this.db.raw('coalesce(??, ??)', ['r.rootRunId', 'r.id']);
    const row = await this.db('runs as r')
      .leftJoin('subagent_roots as b', join => join.on('b.rootRunId', '=', rootId).andOn('b.userId', '=', 'r.userId'))
      .where({ 'r.id': runId, 'r.userId': userId })
      .first('b.*', { storedRootRunId: 'r.rootRunId' });
    if (!row) return undefined;
    persistedRunId(row.storedRootRunId ?? runId);

    return row.rootRunId == null ? undefined : row;
  }

  async extend(userId: string, runId: string, input: ExtendSubagentBudgetInput): Promise<SubagentExecutionBudget> {
    if (!input.idempotencyKey || input.idempotencyKey.length > 255) throw new SubagentStateError('idempotency_conflict');

    for (const value of Object.values(input.limits)) {
      if (value != null && (!Number.isSafeInteger(value) || value < 0)) throw new SubagentStateError('budget_exhausted');
    }

    return await this.db.transaction(async trx => {
      const run = await trx('runs').where({ id: runId, userId }).first('rootRunId');

      if (!run) throw new SubagentStateError('not_found');

      const rootRunId = persistedRunId(run.rootRunId ?? runId);
      // Serialize against root cancellation/finalization before changing policy.
      // A child may request the shared extension, but the owning task is authority.
      const rootRun = await this.lockRun(trx, userId, rootRunId);

      if (!rootRun) throw new SubagentStateError('not_found');

      await this.lockRoot(trx, userId, rootRunId);
      const normalizedLimits = Object.fromEntries(Object.entries(input.limits).filter(([, value]) => value !== undefined));
      const request = { expectedRevision: input.expectedRevision, limits: normalizedLimits };
      const identity = { rootRunId, userId, idempotencyKey: input.idempotencyKey };
      const existing = await trx('subagent_budget_extensions').where(identity).first();

      if (existing) {
        if (!isDeepStrictEqual(decode(existing.request), request)) throw new SubagentStateError('idempotency_conflict');

        return decode<SubagentExecutionBudget>(existing.result);
      }

      if (!this.active(rootRun)) throw new SubagentStateError('parent_closed');

      const root = await trx('subagent_roots').where({ rootRunId, userId }).first();

      if (Number(root.budgetRevision) !== input.expectedRevision) throw new SubagentStateError('budget_revision_conflict');

      const changes: Row = { budgetRevision: Number(root.budgetRevision) + 1 };

      if (root.legacyUsagePolicyUnknown) {
        if (input.limits.maxRequests === undefined || input.limits.maxReservedOutputTokens === undefined)
          throw new SubagentStateError('budget_capacity_unknown');

        changes.legacyUsagePolicyUnknown = false;
      }

      for (const key of limitKeys) {
        if (!Object.hasOwn(input.limits, key) || input.limits[key] === undefined) continue;

        const value = input.limits[key];
        const column = key === 'maxAdmissions' ? 'maxAdmissionsPolicy' : key;

        if (value != null && ((!root.legacyUsagePolicyUnknown && root[column] == null) || (root[column] != null && value < Number(root[column])))) throw new SubagentStateError('budget_exhausted');

        if (root.legacyUsagePolicyUnknown && value != null) {
          const consumed = key === 'maxRequests' ? Number(root.modelRequestCount)
            : key === 'maxReservedOutputTokens' ? Number(root.reservedOutputTokens) : 0;

          if (value < consumed) throw new SubagentStateError('budget_exhausted');
        }

        changes[column] = value;
      }
      // A finite cap cannot account for calls whose consumption has no known upper bound.
      if (changes.maxReservedInputTokens != null && Number(root.unknownInputRequests) > 0) throw new SubagentStateError('budget_capacity_unknown');

      if (changes.maxReservedCostMicroUnits != null && Number(root.unknownCostRequests) > 0) throw new SubagentStateError('budget_pricing_unknown');

      await trx('subagent_roots').where({ rootRunId, userId }).update(changes);
      const result = this.snapshot({ ...root, ...changes });

      await trx('subagent_budget_extensions').insert({
        ...identity,
        request: JSON.stringify(request),
        result: JSON.stringify(result),
        createdAt: input.now
      });

      return result;
    });
  }

  private estimateCost(row: Row, usage: SubagentModelUsage): number | undefined {
    const pricing = decode<SubagentModelRequestBudget['pricing']>(row.pricing);

    if (pricing?.tokenPricingCoversAllUsage !== true || usage.inputTokens == null || usage.outputTokens == null) return undefined;

    const rates = [pricing.inputMicroUnitsPerMillion, pricing.outputMicroUnitsPerMillion];

    if (!rates.every(rate => Number.isSafeInteger(rate) && rate >= 0)) return undefined;

    const million = 1_000_000n;
    const rounded = (tokens: number, rate: number) => (BigInt(tokens) * BigInt(rate) + million - 1n) / million;
    // Applying full rates to cached input and reasoning included in the totals is
    // conservative. This opt-in contract excludes media or other unit-priced usage.
    const cost = rounded(usage.inputTokens, rates[0]) + rounded(usage.outputTokens, rates[1]);

    return cost <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cost) : undefined;
  }

  private assertCapacity(root: Row, budget: SubagentModelRequestBudget): void {
    if (root.legacyUsagePolicyUnknown) throw new SubagentStateError('budget_capacity_unknown');

    if (root.deadlineAt != null && Number(root.deadlineAt) <= budget.now.getTime()) throw new SubagentStateError('budget_exhausted');

    if (root.maxRequests != null && Number(root.modelRequestCount) >= Number(root.maxRequests)) throw new SubagentStateError('budget_exhausted');

    for (const [usage, reserved, cap, unknown] of dimensions) {
      if (root[cap] == null) continue;

      if (budget[usage] == null || (unknown && Number(root[unknown]) > 0))
        throw new SubagentStateError(usage === 'costMicroUnits' ? 'budget_pricing_unknown' : 'budget_capacity_unknown');

      if (Number(root[reserved]) + budget[usage]! > Number(root[cap])) throw new SubagentStateError('budget_exhausted');
    }
  }

  private assertSafeCounters(changes: Row): void {
    if (Object.values(changes).some(value => typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)))
      throw new SubagentStateError('budget_exhausted');
  }

  private validateUsage(usage: SubagentModelUsage): void {
    for (const value of Object.values(usage)) {
      if (value != null && (!Number.isSafeInteger(value) || value < 0)) throw new SubagentStateError('budget_capacity_unknown');
    }

    if ((usage.inputTokens != null && (usage.cachedInputTokens ?? 0) > usage.inputTokens)
      || (usage.outputTokens != null && (usage.reasoningOutputTokens ?? 0) > usage.outputTokens))
      throw new SubagentStateError('budget_capacity_unknown');
  }

  private assertReplay(row: Row, budget: SubagentModelRequestBudget): void {
    // Model attribution is diagnostic. A replay keeps its original attribution and budget checks.
    if (Number(row.reservedOutputTokens) !== budget.outputTokens
      || row.reservedInputTokens != (budget.inputTokens ?? null)
      || row.reservedCostMicroUnits != (budget.costMicroUnits ?? null)
      || !isDeepStrictEqual(decode(row.pricing) ?? undefined, budget.pricing)) throw new SubagentStateError('idempotency_conflict');
  }

  private async lockRoot(trx: Knex.Transaction, userId: string, rootRunId: string, requireCapturedPolicy = false): Promise<void> {
    const root = trx('subagent_roots').where({ rootRunId, userId });
    if (requireCapturedPolicy) root.where({ usagePolicyCaptured: true });
    if (!await root.increment('revision', 1)) throw new SubagentStateError('not_found');
  }

  private async lockRun(trx: Knex.Transaction, userId: string, id: string): Promise<Row | undefined> {
    await trx('runs').where({ id, userId }).update({ updatedAt: trx.ref('updatedAt') });

    return trx('runs').where({ id, userId }).first();
  }

  private active(run: Row | undefined): boolean {
    return Boolean(run && ['queued', 'running'].includes(String(run.status)) && !run.cancelRequestedAt);
  }

  private snapshot(root: Row): SubagentExecutionBudget {
    const limits: SubagentBudgetLimits = {};

    for (const key of limitKeys) {
      const value = root[key === 'maxAdmissions' ? 'maxAdmissionsPolicy' : key];

      limits[key] = value == null ? null : Number(value);
    }

    return {
      rootRunId: persistedRunId(root.rootRunId),
      revision: Number(root.budgetRevision),
      legacyUsagePolicyUnknown: Boolean(root.legacyUsagePolicyUnknown),
      limits,
      modelRequestCount: Number(root.modelRequestCount),
      admissionCount: Number(root.admissionCount),
      reservedInputTokens: Number(root.reservedInputTokens),
      reservedOutputTokens: Number(root.reservedOutputTokens),
      reservedCostMicroUnits: Number(root.reservedCostMicroUnits),
      unknownInputRequests: Number(root.unknownInputRequests),
      unknownCostRequests: Number(root.unknownCostRequests),
      unresolvedCostRequests: Number(root.unresolvedCostRequests),
      estimatedCostMicroUnits: Number(root.estimatedCostMicroUnits),
      estimatedCostRequests: Number(root.estimatedCostRequests),
    };
  }
}
