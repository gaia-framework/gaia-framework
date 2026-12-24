import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { SubagentProgressRepository } from '../../../domain/ports/repositories/subagents/SubagentProgressRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventSequenceGenerator } from '../../../domain/services/runs/RunEventSequenceGenerator.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';
import type { RunRecoveryProjectionService } from '../../../domain/services/runs/RunRecoveryProjectionService.js';
import type { SubagentReport } from '../../../domain/models/subagents/SubagentProgress.js';
import type { RunEvent } from '../../../domain/models/runs/RunEvent.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

/** Reports are task data. They neither grant authority nor complete either Run. */
@injectable()
export class SubagentProgressService {
  private readonly wakeListeners = new Set<() => void>();

  /** A local hint only. The durable sweep also handles other processes and missed hints. */
  onDispatchRequested(listener: () => void): () => void {
    this.wakeListeners.add(listener);
    return () => this.wakeListeners.delete(listener);
  }

  requestDispatch(): void {
    for (const listener of this.wakeListeners) listener();
  }

  constructor(
    @inject(CoreTypes.SubagentProgressRepository) private readonly repository: SubagentProgressRepository,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.RunEventRepository) private readonly events: RunEventRepository,
    @inject(CoreTypes.RunEventSequenceGenerator) private readonly sequences: RunEventSequenceGenerator,
    @inject(CoreTypes.RunEventBus) private readonly bus: RunEventBus,
    @inject(CoreTypes.RunRecoveryProjectionService) private readonly projections: RunRecoveryProjectionService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async report(userId: string, childRunId: string, invocationId: string, message: string): Promise<SubagentReport> {
    const report = await this.repository.append(userId, childRunId, invocationId, message, {
      maxReportsPerRun: this.config.getOptional<number | null>('runs.subagents.progress.maxReportsPerRun') ?? null,
      maxPendingReportsPerRun: this.config.getOptional<number>('runs.subagents.progress.maxPendingReportsPerRun') ?? 256,
      minIntervalMs: this.config.getOptional<number>('runs.subagents.progress.minIntervalMs') ?? 2000,
    }, new Date());
    // The report itself is the outbox. A failed live publication is reconciled by the dispatch host.
    await this.publishReport(userId, report);
    this.requestDispatch();

    return report;
  }

  list(userId: string, subagentId: string, limit = 64): Promise<SubagentReport[]> {
    return this.repository.list(userId, subagentId, limit);
  }

  hasPending(userId: string, parentRunId: string, childRunIds: readonly string[]): Promise<boolean> {
    return this.repository.hasPending(userId, parentRunId, childRunIds);
  }

  take(userId: string, parentRunId: string, childRunIds: readonly string[], receiptId: string): Promise<SubagentReport[]> {
    return this.repository.take(userId, parentRunId, childRunIds, receiptId);
  }

  async reconcile(): Promise<void> {
    for (const pending of await this.repository.listUnpublished(50))
      await this.publishReport(pending.userId, pending.report);
  }

  async updateParent(userId: string, runId: string, invocationId: string, message: string): Promise<{ published: true }> {
    const run = await this.runs.getById(runId);
    if (run?.userId !== userId || run.subagentId || !['queued', 'running'].includes(run.status) || run.cancelRequestedAt)
      throw new AppError(409, 'The parent task is no longer active.', { code: 'parent_run_closed' });
    const id = stableEventId(`${runId}:update:${invocationId}`);
    await this.publishOnce(runId, id, 'message.intermediate.delta', {
      event: 'message.intermediate.delta', type: 'message.intermediate.delta',
      contentItemId: `subagent_update_${id}`, text: message, delta: message,
    });
    return { published: true };
  }

  private async publishReport(userId: string, report: SubagentReport): Promise<void> {
    const parent = await this.runs.getById(report.parentRunId);
    if (parent?.userId !== userId) return;
    await this.publishOnce(report.parentRunId, report.id, 'subagent.progress', { subagentId: report.subagentId, report });
    await this.repository.markPublished(report.id);
  }

  private async publishOnce(runId: string, id: string, type: string, payload: RunEvent['payload']): Promise<void> {
    const draft = { runId, id, type, payload, createdAt: new Date() };
    const event = this.events.appendOnce ? await this.events.appendOnce(draft) : await this.appendLegacy(draft);
    if (event.type !== type || !samePersistedPayload(event.payload, payload))
      throw new AppError(409, 'The progress invocation has already been used.', { code: 'idempotency_conflict' });
    const run = await this.runs.getById(runId);
    if (run) await this.projections.applyEvent(run, event);
    await this.bus.publish(event);
  }

  // External event stores may implement only the original replay and append contract.
  private async appendLegacy(draft: Omit<RunEvent, 'sequence'>): Promise<RunEvent> {
    const { runId, id } = draft;
    const previous = await this.events.list(runId);
    const existing = previous.find(item => item.id === id);
    if (existing) return existing;

    await this.sequences.initialize(runId, previous.reduce((max, item) => Math.max(max, item.sequence), 0));
    const event = { ...draft, sequence: await this.sequences.next(runId) };
    try {
      await this.events.append(event);
      return event;
    } catch (error) {
      const saved = (await this.events.list(runId)).find(item => item.id === id);
      if (!saved) throw error;
      return saved;
    }
  }
}

function samePersistedPayload(left: unknown, right: unknown): boolean {
  // JSONB can reorder keys; JSON serialization also normalizes Dates to stored strings.
  return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)));
}

function stableEventId(value: string): string {
  const hash = createHash('sha256').update(value).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
