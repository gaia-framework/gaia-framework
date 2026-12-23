import { PERSONAL_CONTEXT_SCOPE, sameContextScope, type ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { SubagentBudgetAdmissionSuspended, isSubagentBudgetStateError } from '../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import type { TeamOperation } from '../../../domain/models/subagents/AgentTeam.js';
import type { SubagentActivityReader } from './SubagentActivityReader.js';
import { SubagentProgressService } from './SubagentProgressService.js';
import { createHash, randomUUID } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../infrastructure/di/types.js';
import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import type { SubagentAdmissionResult, SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import type { AssistantService } from '../../../domain/services/assistants/AssistantService.js';
import { SubagentStateError, type Subagent, type SubagentConfiguration } from '../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { ContentItem } from '../../../domain/models/messages/Message.js';
import type { SubagentRunAdmission } from '../../ports/subagents/SubagentRunAdmission.js';
import { resolveSubagentBudgetLimits } from '../../policies/subagents/ResolveSubagentBudgetLimits.js';
import { SubagentPolicyResolver } from '../../policies/subagents/SubagentPolicyResolver.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { RunRecoveryProjectionService } from '../../../domain/services/runs/RunRecoveryProjectionService.js';
import type { RunEvent } from '../../../domain/models/runs/RunEvent.js';
import { latestRunEventSequence, type RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventSequenceGenerator } from '../../../domain/services/runs/RunEventSequenceGenerator.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { isValidSubagentName } from '../../../domain/models/subagents/SubagentName.js';

export interface SpawnSubagentRequest {
  name: string;
  task: string;
  assistantId?: string;
}

export function isTerminalRun(run: Run): boolean {
  return ['completed', 'failed', 'cancelled'].includes(run.status);
}

/** Owner-scoped view; server authorization rules remain internal. */
export function projectSubagent(worker: Subagent, activity?: {
  task?: string;
  latestUpdate?: { text: string; at: Date };
  currentRun?: Run;
  latestRun?: Run;
}) {
  return {
    id: worker.id,
    name: worker.name,
    parentRunId: worker.parentRunId,
    parentConversationId: worker.parentConversationId,
    rootRunId: worker.rootRunId,
    conversationId: worker.conversationId,
    assistantId: worker.assistantId,
    task: activity?.task,
    latestUpdate: activity?.latestUpdate?.text,
    currentRunStatus: activity?.currentRun?.status,
    currentRunStatusDetail: activity?.currentRun?.statusDetail,
    latestRunStatus: activity?.latestRun?.status,
    latestRunStatusDetail: activity?.latestRun?.statusDetail,
    lastActivityAt: activity?.latestUpdate?.at ?? activity?.currentRun?.updatedAt ?? activity?.latestRun?.updatedAt ?? worker.updatedAt,
    model: worker.configuration.model,
    instructions: worker.configuration.instructions,
    sharedContext: 'assignment' as const,
    state: worker.lifecycle,
    currentRunId: worker.currentRunId,
    latestRunId: worker.latestRunId,
    revision: worker.revision,
    createdAt: worker.createdAt,
    updatedAt: worker.updatedAt,
    closedAt: worker.closedAt,
  };
}

@injectable()
export class SubagentAppService {
  constructor(
    @inject(CoreTypes.SubagentRepository) private readonly workers: SubagentRepository,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly snapshots: RunExecutionSnapshotRepository,
    @inject(CoreTypes.AssistantService) private readonly assistants: AssistantService,
    @inject(CoreTypes.SubagentRunAdmission) private readonly admission: SubagentRunAdmission,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RunEventRepository) private readonly events: RunEventRepository,
    @inject(CoreTypes.RunEventSequenceGenerator) private readonly sequences: RunEventSequenceGenerator,
    @inject(CoreTypes.RunEventBus) private readonly bus: RunEventBus,
    @inject(CoreTypes.SubagentPolicyResolver) private readonly policy: SubagentPolicyResolver,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
    @inject(CoreTypes.SubagentActivityReader) @optional() private readonly activityReader?: SubagentActivityReader,
    @inject(CoreTypes.SubagentProgressService) @optional() private readonly progress?: SubagentProgressService,
    @inject(CoreTypes.RunRecoveryProjectionService) @optional() private readonly projections?: RunRecoveryProjectionService,
  ) {}

  async spawn(userId: string, parentRunId: string, request: SpawnSubagentRequest, idempotencyKey: string) {
    const accepted = await this.admitWorker(userId, parentRunId, request, idempotencyKey);
    return this.projectActivity(accepted.subagent);
  }

  async admitWorker(userId: string, parentRunId: string, request: SpawnSubagentRequest, idempotencyKey: string, teamOperation?: TeamOperation, messaging = false, attachments: ContentItem[] = [], teamRequestLimit?: number) {
    const name = typeof request.name === 'string' ? request.name.trim() : '';

    if (!isValidSubagentName(name)) {
      throw new AppError(400, 'A subagent name must contain 1–80 characters on a single line.', { code: 'invalid_subagent_name' });
    }

    const requestHash = this.hash({ name, task: request.task, assistantId: request.assistantId ?? null, ...(attachments.length && { attachments }) });
    const replay = await this.workers.findSpawnReplay(userId, parentRunId, idempotencyKey, requestHash);

    if (replay) {
      this.recordAdmission('spawn', true);

      return replay;
    }

    if (this.config.getOptional<boolean>('runs.subagents.enabled') === false
      || this.config.getOptional<boolean>('tools.capabilities.subagents.enabled') === false) {
      throw new AppError(409, 'New delegation is disabled by server policy.', { code: 'delegation_disabled' });
    }

    const parent = await this.requireActiveParent(userId, parentRunId);
    const snapshot = await this.snapshots.getByRunId(parent.id);

    if (!snapshot?.input.subagentCoordination) {
      throw new AppError(409, 'Delegation is not enabled for this Run.', { code: 'delegation_disabled' });
    }

    if (!!snapshot.input.agentTeam !== !!teamOperation) {
      throw new AppError(409, 'Use the coordination mode selected for this Run.', { code: 'team_mode_conflict' });
    }

    const configuration = await this.resolveConfiguration(userId, snapshot.input, request.assistantId);
    if (messaging) configuration.teamMessaging = true;
    if (teamOperation) {
      configuration.teamWorkspace = true;
      const policy = teamOperation.assignmentPolicy;
      if (policy?.claimCount) configuration.teamClaimCount = policy.claimCount;
      if (policy?.model) {
        configuration.model = policy.model;
        configuration.settings = undefined;
      }
      const reserve = snapshot.input.agentTeam?.limits.leadRequestReserve;
      if (reserve) configuration.teamLeadRequestReserve = reserve;
    }
    if (teamRequestLimit) configuration.teamRequestLimit = teamRequestLimit;
    const now = new Date();
    const id = randomUUID();
    const accepted = await this.admitBudgetedAssignment(() => this.workers.create({
      id,
      name,
      userId,
      parentRunId,
      parentConversationId: parent.conversationId,
      rootRunId: parent.rootRunId ?? parent.id,
      conversationId: randomUUID(),
      assistantId: request.assistantId,
      configuration,
      lifecycle: 'open',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }, {
      userId,
      subagentId: id,
      runId: randomUUID(),
      content: [{ type: 'text', text: request.task }, ...attachments],
      idempotencyKey,
      ...(teamOperation && { teamOperation }),
      requestHash,
      now,
    }, {
      ...this.policy.resolveWorkerLimits(userId),
      ...resolveSubagentBudgetLimits(this.config, snapshot.input.execution),
      maxTaskDurationMs: this.config.getOptional<number | null>('runs.subagents.maxTaskDurationMs') ?? null,
      maxDepth: this.limit('maxDepth', 1),
    }));

    if (!accepted.replayed) await this.publish(accepted.subagent, 'subagent.created');
    this.recordAdmission('spawn', accepted.replayed);
    return accepted;
  }

  async createRun(userId: string, subagentId: string, content: ContentItem[], idempotencyKey: string, parentRunId?: string) {
    const accepted = await this.admitFollowUp(userId, subagentId, content, idempotencyKey, parentRunId);
    return this.requireRun(userId, accepted.admission.runId);
  }

  async admitFollowUp(userId: string, subagentId: string, content: ContentItem[], idempotencyKey: string, parentRunId?: string, teamOperation?: TeamOperation, messaging = false, teamRequestLimit?: number) {
    const requestHash = this.hash(parentRunId ? { content, parentRunId } : content);
    const replay = await this.workers.findAdmissionReplay(userId, subagentId, idempotencyKey, requestHash);

    if (replay) {
      this.recordAdmission('follow_up', true);

      return replay;
    }

    if (this.config.getOptional<boolean>('runs.subagents.enabled') === false
      || this.config.getOptional<boolean>('tools.capabilities.subagents.enabled') === false) {
      throw new AppError(409, 'New delegation is disabled by server policy.', { code: 'delegation_disabled' });
    }

    const worker = await this.requireWorker(userId, subagentId);
    const parent = await this.requireWorkerParent(userId, worker, parentRunId ?? worker.parentRunId);
    const snapshot = await this.snapshots.getByRunId(parent.id);

    if (!snapshot?.input.subagentCoordination)
      throw new AppError(409, 'Delegation is not enabled for this Run.', { code: 'delegation_disabled' });

    if (!!snapshot.input.agentTeam !== !!teamOperation) {
      throw new AppError(409, 'Use the coordination mode selected for this Run.', { code: 'team_mode_conflict' });
    }

    const configuration = await this.resolveConfiguration(userId, snapshot.input, worker.assistantId);
    if (messaging) configuration.teamMessaging = true;
    if (teamOperation) {
      configuration.teamWorkspace = true;
      const policy = teamOperation.assignmentPolicy;
      if (policy?.claimCount) configuration.teamClaimCount = policy.claimCount;
      if (policy?.model) {
        configuration.model = policy.model;
        configuration.settings = undefined;
      }
      const reserve = snapshot.input.agentTeam?.limits.leadRequestReserve;
      if (reserve) configuration.teamLeadRequestReserve = reserve;
    }
    if (teamRequestLimit) configuration.teamRequestLimit = teamRequestLimit;

    if (!sameContextScope(worker.configuration.contextScope ?? PERSONAL_CONTEXT_SCOPE, configuration.contextScope!)) {
      throw new AppError(409, 'This worker belongs to a different context scope. Create a new worker.');
    }

    const accepted = await this.admitBudgetedAssignment(() => this.workers.admit({
      userId,
      subagentId,
      parentRunId: parent.id,
      rootRunId: parent.rootRunId ?? parent.id,
      configuration,
      limits: {
        ...this.policy.resolveWorkerLimits(userId),
        maxDepth: this.limit('maxDepth', 1),
        ...resolveSubagentBudgetLimits(this.config, snapshot.input.execution),
        maxTaskDurationMs: this.config.getOptional<number | null>('runs.subagents.maxTaskDurationMs') ?? null,
      },
      runId: randomUUID(),
      content,
      idempotencyKey,
      ...(teamOperation && { teamOperation }),
      requestHash,
      now: new Date(),
    }));

    if (!accepted.replayed) await this.publish(accepted.subagent, 'subagent.updated', parent.id);
    this.recordAdmission('follow_up', accepted.replayed);
    return accepted;
  }

  private recordAdmission(operation: 'spawn' | 'follow_up', replayed: boolean) {
    recordTelemetry(() => this.metrics.incrementCounter('gaia.subagents.admissions', 1, {
      operation, result: replayed ? 'replayed' : 'accepted',
    }));
  }

  private async admitBudgetedAssignment(operation: () => Promise<SubagentAdmissionResult>) {
    try {
      const result = await operation();
      if (!result.replayed) this.progress?.requestDispatch?.();
      return result;
    }
    catch (error) {
      // These repository operations are atomic local admission transactions. A
      // rejected budget proves that no assignment or external effect was admitted.
      if (isSubagentBudgetStateError(error)) throw new SubagentBudgetAdmissionSuspended(error.code);

      throw error;
    }
  }

  async get(userId: string, subagentId: string) {
    return this.projectActivity(await this.requireWorker(userId, subagentId), true);
  }

  async list(userId: string, parentRunId: string, limit = 50, cursor?: string) {
    await this.requireRun(userId, parentRunId);
    const page = await this.workers.list({ userId, parentRunId, limit, cursor });

    return { subagents: await Promise.all(page.items.map(worker => this.projectActivity(worker))), nextCursor: page.nextCursor };
  }

  async listRetained(userId: string, parentRunId: string, limit = 50, cursor?: string) {
    const parent = await this.requireActiveParent(userId, parentRunId);
    const snapshot = await this.snapshots.getByRunId(parent.id);
    if (!snapshot?.input.subagentCoordination)
      throw new AppError(409, 'Delegation is not enabled for this Run.', { code: 'delegation_disabled' });
    const page = await this.workers.list({ userId, parentConversationId: parent.conversationId, limit, cursor });
    return { subagents: await Promise.all(page.items.map(worker => this.projectActivity(worker))), nextCursor: page.nextCursor };
  }

  async requireWorkerParent(userId: string, worker: Subagent, parentRunId: string): Promise<Run> {
    const parent = await this.requireActiveParent(userId, parentRunId);
    const origin = worker.parentConversationId ? undefined : await this.requireRun(userId, worker.parentRunId);
    if (parent.conversationId !== (worker.parentConversationId ?? origin?.conversationId) || parent.subagentId)
      throw new AppError(404, 'Subagent not found.', { code: 'subagent_not_found' });
    return parent;
  }

  async listRuns(userId: string, subagentId: string, limit = 50, cursor?: string) {
    const worker = await this.requireWorker(userId, subagentId);
    let page;

    try {
      page = await this.workers.listAdmissionPage({ userId, subagentId: worker.id, cursor, limit });
    } catch (error) {
      if (error instanceof SubagentStateError && error.code === 'not_found')
        throw new AppError(400, 'Invalid Run cursor.', { code: 'invalid_cursor' });

      throw error;
    }

    const runs = await Promise.all(page.items.map(item => this.requireRun(userId, item.runId)));

    return { runs, nextCursor: page.nextCursor };
  }

  async inspect(userId: string, subagentId: string, options: { limit?: number; beforeSequence?: number } = {}) {
    const worker = await this.requireWorker(userId, subagentId);
    if (!this.activityReader) throw new AppError(503, 'Subagent activity is unavailable.', { code: 'subagent_activity_unavailable' });
    return { subagent: await this.projectActivity(worker, true),
      activity: await this.activityReader.read(worker, options) };
  }

  async stopCurrent(userId: string, subagentId: string, expectedRunId?: string, parentRunId?: string) {
    const worker = await this.requireWorker(userId, subagentId);
    const current = worker.currentRunId ? await this.workers.getAdmission(userId, worker.currentRunId) : undefined;
    const pending = await this.workers.listAdmissionPage({ userId, subagentId: worker.id, parentRunId, pendingOnly: true, limit: 1 });
    const runId = current && (!parentRunId || current.parentRunId === parentRunId) ? current.runId : pending.items[0]?.runId;

    if (expectedRunId && expectedRunId !== runId)
      throw new AppError(409, 'The current child Run changed. Inspect the worker again.', { code: 'subagent_current_run_changed' });

    if (!runId) return { subagentId, workerState: worker.lifecycle, status: 'idle' as const };

    const run = await this.requireRun(userId, runId);

    await this.requireActiveParent(userId, run.parentRunId ?? worker.parentRunId);

    if (run.subagentId !== worker.id) throw new AppError(404, 'Subagent Run not found.', { code: 'run_not_found' });

    await this.admission.cancel(run.id, userId);
    const currentRun = await this.requireRun(userId, run.id);

    if (isTerminalRun(currentRun)) await this.workers.settleRun(userId, run.id, new Date());

    const refreshed = await this.requireWorker(userId, worker.id);

    await this.publishState(refreshed, run.parentRunId ?? current?.parentRunId ?? parentRunId);

    return {
      subagentId,
      stoppedRunId: run.id,
      workerState: refreshed.lifecycle,
      status: currentRun.status,
      cancellationRequested: Boolean(currentRun.cancelRequestedAt) || currentRun.status === 'cancelled'
    };
  }

  async cancelAssignments(userId: string, parentRunId: string): Promise<void> {
    let cursor: string | undefined;
    do {
      const page = await this.workers.listAdmissionPage({ userId, parentRunId, pendingOnly: true, limit: 100, cursor });

      for (const item of page.items) {
        await this.admission.cancel(item.runId, userId);
        const run = await this.requireRun(userId, item.runId);

        if (isTerminalRun(run)) await this.workers.settleRun(userId, run.id, new Date());

        await this.publishState(await this.requireWorker(userId, item.subagentId), parentRunId);
      }

      cursor = page.nextCursor;
    } while (cursor);
  }

  async close(userId: string, subagentId: string) {
    const worker = await this.workers.close(userId, subagentId, new Date());

    if (!worker) {
      throw new AppError(404, 'Subagent not found.', { code: 'subagent_not_found' });
    }

    if (worker.currentRunId) {
      await this.admission.cancel(worker.currentRunId, userId);
      const run = await this.requireRun(userId, worker.currentRunId);

      if (isTerminalRun(run)) {
        await this.workers.settleRun(userId, run.id, new Date());
      }
    }

    const result = await this.requireWorker(userId, worker.id);
    const assignmentId = worker.currentRunId ?? result.latestRunId;
    const assignment = assignmentId ? await this.workers.getAdmission(userId, assignmentId) : undefined;
    await this.publishState(result, assignment?.parentRunId);
    recordTelemetry(() => this.metrics.incrementCounter('gaia.subagents.closures', 1, { state: result.lifecycle }));
    return this.projectActivity(result);
  }

  async closeForConversation(userId: string, conversationId: string): Promise<string[]> {
    const descendantConversationIds = new Set<string>();
    const parents = await this.runs.listByConversation(conversationId);
    for (const parent of parents) {
      if (parent.userId !== userId) continue;
      if (!isTerminalRun(parent)) await this.admission.cancel(parent.id, userId);
      await this.closeRetainedWorkers(userId, { parentRunId: parent.id }, descendantConversationIds);

      const currentParent = await this.runs.getById(parent.id);
      if (currentParent && !isTerminalRun(currentParent)) {
        throw new AppError(409, 'The task is still closing. Retry deletion after it settles.', { code: 'subagent_cleanup_pending' });
      }
      await this.workers.clearWait(userId, parent.id);
    }
    await this.closeRetainedWorkers(userId, { parentConversationId: conversationId }, descendantConversationIds);
    return [...descendantConversationIds];
  }

  private async projectActivity(worker: Subagent, includeAssignment = false) {
    const [firstPage, currentAdmission, currentRun, latestRun, activity] = await Promise.all([
      this.workers.listAdmissionPage({ userId: worker.userId, subagentId: worker.id, limit: 1 }),
      (worker.currentRunId ?? worker.latestRunId) ? this.workers.getAdmission(worker.userId, (worker.currentRunId ?? worker.latestRunId)!) : undefined,
      worker.currentRunId ? this.requireRun(worker.userId, worker.currentRunId) : undefined,
      worker.latestRunId ? this.requireRun(worker.userId, worker.latestRunId) : undefined,
      this.activityReader?.read(worker, { limit: 1 }),
    ]);
    const assignment = this.assignmentText(firstPage.items[0]?.content);
    const task = this.assignmentText((currentAdmission ?? firstPage.items[0])?.content)?.replace(/\s+/g, ' ').trim().slice(0, 240);

    const reports = await this.progress?.list(worker.userId, worker.id, includeAssignment ? 64 : 1) ?? [];
    const report = reports.at(-1);
    const latestUpdate = report && (!activity?.latestUpdate || report.createdAt > activity.latestUpdate.at)
      ? { text: report.message.slice(0, 240), at: report.createdAt } : activity?.latestUpdate;
    const configuration = currentAdmission?.configuration ?? worker.configuration;

    return {
      ...projectSubagent({ ...worker, configuration }, { task, currentRun, latestRun, latestUpdate }),
      ...(includeAssignment ? { reports } : {}),
      ...(includeAssignment && assignment !== undefined ? { assignment } : {})
    };
  }

  private assignmentText(content?: ContentItem[]): string | undefined {
    return content?.flatMap(item => item.type === 'text' && 'text' in item ? [item.text] : [])
      .join('\n').slice(0, 32_000);
  }

  private async closeRetainedWorkers(userId: string, scope: { parentRunId?: string; parentConversationId?: string }, conversations: Set<string>): Promise<void> {
    let cursor: string | undefined;
    do {
      const page = await this.workers.list({ userId, ...scope, cursor, limit: 100 });
      for (const child of page.items) {
        if (conversations.has(child.conversationId)) continue;
        await this.closeForRetention(userId, child);
        conversations.add(child.conversationId);
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

  private async closeForRetention(userId: string, child: Subagent): Promise<void> {
    if (child.lifecycle !== 'closed') await this.close(userId, child.id);

    const current = await this.workers.get(userId, child.id);

    if (current?.lifecycle !== 'closed') {
      throw new AppError(409, 'Child tasks are still closing. Retry deletion after they settle.', { code: 'subagent_cleanup_pending' });
    }
  }

  async requireWorker(userId: string, subagentId: string): Promise<Subagent> {
    const worker = await this.workers.get(userId, subagentId);

    if (!worker) {
      throw new AppError(404, 'Subagent not found.', { code: 'subagent_not_found' });
    }

    return worker;
  }

  private async requireRun(userId: string, runId: string): Promise<Run> {
    const run = await this.runs.getById(runId);

    if (run?.userId !== userId) {
      throw new AppError(404, 'Run not found.', { code: 'run_not_found' });
    }

    return run;
  }

  private async requireActiveParent(userId: string, runId: string): Promise<Run> {
    const run = await this.requireRun(userId, runId);

    if (isTerminalRun(run) || run.cancelRequestedAt) {
      throw new AppError(409, 'The parent task is no longer accepting work.', { code: 'parent_run_closed' });
    }

    return run;
  }

  private async resolveConfiguration(
    userId: string,
    parent: { contextScope?: ContextScope; model: string; settings?: NonNullable<SubagentConfiguration['settings']>; tools?: NonNullable<SubagentConfiguration['tools']>; delegationTools?: NonNullable<SubagentConfiguration['tools']> },
    assistantId?: string,
  ): Promise<SubagentConfiguration> {
    const specialist = assistantId ? await this.assistants.getAssistantForUser(assistantId, userId) : null;

    if (assistantId && !specialist) {
      throw new AppError(404, 'Assistant not found.', { code: 'assistant_not_found' });
    }

    return { ...this.policy.resolveConfiguration(parent, specialist), contextScope: parent.contextScope ?? PERSONAL_CONTEXT_SCOPE };
  }

  private hash(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  private limit(name: string, fallback: number): number {
    const value = this.config.getOptional<number>(`runs.subagents.${name}`) ?? fallback;

    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`Invalid subagent limit: ${name}`);
    }

    return value;
  }

  async publishState(worker: Subagent, parentRunId?: string): Promise<void> {
    await this.publish(worker, 'subagent.updated', parentRunId);
  }

  private async appendAndPublish(event: RunEvent): Promise<void> {
    await this.events.append(event);

    // Lifecycle events share the parent stream with model deltas and must advance the same recovery cursor.
    if (this.projections) {
      const parent = await this.runs.getById(event.runId);
      if (parent) await this.projections.applyEvent(parent, event);
    }

    await this.bus.publish(event);
  }

  async publishTeamUpdate(runId: string, revision: number): Promise<void> {
    await this.sequences.initialize(runId, await latestRunEventSequence(this.events, runId));
    const event = {
      id: randomUUID(), runId, sequence: await this.sequences.next(runId),
      type: 'subagent.team.updated', payload: { revision }, createdAt: new Date(),
    };

    await this.appendAndPublish(event);
  }

  private async publish(worker: Subagent, type: string, parentRunId = worker.parentRunId): Promise<void> {
    await this.sequences.initialize(parentRunId, await latestRunEventSequence(this.events, parentRunId));
    const event = {
      id: randomUUID(),
      runId: parentRunId,
      sequence: await this.sequences.next(parentRunId),
      type,
      payload: { subagent: await this.projectActivity(worker) },
      createdAt: new Date(),
    };

    await this.appendAndPublish(event);
  }
}
