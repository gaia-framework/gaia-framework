import { inject, injectable } from 'inversify';
import { isCancelledToolCall } from '../../../../domain/models/runs/RunToolCallCancellation.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { v5 as uuidv5 } from 'uuid';
import type { RunToolInvocationLifecycle } from '../../../../domain/services/runs/RunToolInvocationLifecycle.js';
import type { ToolInvocationRepository } from '../../../../domain/ports/repositories/tools/ToolInvocationRepository.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunApprovalRepository } from '../../../../domain/ports/repositories/runs/RunApprovalRepository.js';
import type { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventBus } from '../../../../domain/services/runs/RunEventBus.js';
import type { RunEventSequenceGenerator } from '../../../../domain/services/runs/RunEventSequenceGenerator.js';
import type { RunRecoveryProjectionService } from '../../../../domain/services/runs/RunRecoveryProjectionService.js';
import type { RunRecoverySnapshot } from '../../../../domain/models/runs/RunRecoverySnapshot.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import type { RunApprovalCheckpointToolCalls, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { ToolInvocationContentItem, ToolInvocationStatus } from '../../../../domain/models/messages/Message.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { ToolArgumentDisplayService } from '../../../../domain/services/tools/ToolArgumentDisplayService.js';
import { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';
import { toToolInvocationContentItem, type ToolInvocation } from '../../../../domain/models/tools/ToolInvocation.js';
import { mergeToolInvocationContent } from '../../../../domain/models/tools/ToolInvocationStatusPolicy.js';
import { projectWorkspaceGuiToolResultValue } from '../../../../domain/services/tools/WorkspaceGuiToolResultProjection.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class RunToolInvocationLifecycleImpl implements RunToolInvocationLifecycle {
  private readonly displayService = new ToolArgumentDisplayService();

  constructor(
    @inject(CoreTypes.ToolInvocationRepository) private readonly invocations: ToolInvocationRepository,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.RunApprovalRepository) private readonly approvals: RunApprovalRepository,
    @inject(CoreTypes.RunEventRepository) private readonly events: RunEventRepository,
    @inject(CoreTypes.RunEventSequenceGenerator) private readonly sequences: RunEventSequenceGenerator,
    @inject(CoreTypes.RunEventBus) private readonly bus: RunEventBus,
    @inject(CoreTypes.RunRecoveryProjectionService) private readonly projections: RunRecoveryProjectionService,
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async publish(runId: string, providerCallIds: readonly string[], status: 'approved' | 'rejected' | 'executing'): Promise<void> {
    if (providerCallIds.length === 0) return;

    const [run, stored] = await Promise.all([
      this.runs.getById(runId),
      this.invocations.getByRunId(runId)
    ]);

    if (!run || ['completed', 'failed', 'cancelled'].includes(run.status)) return;

    for (const id of new Set(providerCallIds)) {
      const invocation = findInvocation(stored, id);

      if (!invocation) continue;

      const saved = this.invocations.updateStatus
        ? await this.invocations.updateStatus(runId, invocation.id, status)
        : await this.invocations.upsert({ ...invocation, status });

      await this.appendAndNotify(run, saved);
    }
  }

  async publishCheckpointResults(checkpoint: RunApprovalCheckpointToolCalls, providerCallIds: readonly string[]): Promise<void> {
    const [run, stored] = await Promise.all([
      this.runs.getById(checkpoint.runId),
      this.invocations.getByRunId(checkpoint.runId)
    ]);

    if (!run) return;

    for (const id of new Set(providerCallIds)) {
      const invocation = findInvocation(stored, id, checkpoint.provider);

      if (!invocation) continue;

      const call = findCheckpointCall(invocation, [checkpoint]);
      if (!call || !isTerminalCall(call) || call.toolName !== invocation.functionName)
        throw new Error('Approval checkpoint tool call has no matching terminal result.');
      const content = this.mergeCheckpointCall(toToolInvocationContentItem(invocation), call);
      const saved = await this.invocations.upsert({
        ...invocation, status: content.status, displayResult: content.displayResult,
      });
      await this.appendAndNotify(run, saved, uuidv5(
        `checkpoint-terminal:${checkpoint.id}:${saved.id}:${saved.status}`, uuidv5.URL,
      ));
    }
  }

  async recover(snapshot: RunRecoverySnapshot): Promise<RunRecoverySnapshot> {
    const stored = await this.invocations.getByRunId(snapshot.runId);

    if (stored.length === 0) return snapshot;

    const checkpoints = await this.approvals.getToolCallCheckpointsForRun(snapshot.runId);
    const contentItems = [...(snapshot.partialMessage?.contentItems ?? [])];

    for (const invocation of stored) {
      let content = toToolInvocationContentItem(invocation);
      const call = findCheckpointCall(invocation, checkpoints);

      if (call) {
        // Reject a checkpoint identity that also identifies another canonical invocation.
        const checkpoint = checkpoints.find(item => item.toolCalls.includes(call))!;

        findInvocation(stored, call.providerCallId, checkpoint.provider);
        content = this.mergeCheckpointCall(content, call);
      }

      const index = contentItems.findIndex(item => item.type === 'tool_invocation' && item.toolInvocationId === content.toolInvocationId);
      const current = contentItems[index];

      if (current?.type === 'tool_invocation') contentItems[index] = mergeToolInvocationContent(current, content);
      else contentItems.push(content);
    }

    return { ...snapshot, partialMessage: { ...snapshot.partialMessage, contentItems } };
  }

  private mergeCheckpointCall(content: ToolInvocationContentItem, call: RunToolCallCheckpoint): ToolInvocationContentItem {
    const status = checkpointStatus(call);

    if (!status) return content;

    const rawResult = call.output === undefined && call.error === undefined ? undefined
      : projectWorkspaceGuiToolResultValue(call.toolName, call);
    const projector = this.toolRegistry.getResultDisplayProjectorForFunction?.(content.functionName);
    const displayResult = isTerminalCall(call) && rawResult !== undefined
      ? this.displayService.buildDisplayArguments({
        rawArguments: projector ? projector(rawResult) : rawResult,
        displayPolicy: this.toolRegistry.getArgumentDisplayPolicyForFunction(content.functionName),
      })
      : undefined;

    return mergeToolInvocationContent(content, {
      ...content, status, ...(displayResult ? { displayResult } : {}),
    });
  }

  private async appendAndNotify(run: Run, invocation: ToolInvocation, terminalEventId?: string): Promise<void> {
    const payload = { toolInvocation: toToolInvocationContentItem(invocation) };
    if (terminalEventId) {
      const existing = await this.findTerminalEvent(run.id, terminalEventId);
      if (existing) {
        this.assertSameTerminalEvent(existing, run.id, payload);
        return;
      }
    }
    const event: RunEvent = {
      id: terminalEventId ?? randomUUID(), runId: run.id, sequence: await this.sequences.next(run.id),
      type: 'message.tool_invocation.updated',
      payload,
      createdAt: new Date(),
    };
    // Persistence is the execution gate. Projection and fan-out can recover from this durable event.
    try {
      await this.events.append(event);
    } catch (error) {
      if (!terminalEventId) throw error;
      const existing = await this.findTerminalEvent(run.id, terminalEventId);
      if (!existing) throw error;
      this.assertSameTerminalEvent(existing, run.id, payload);
      // The original durable event owns its sequence. Never emit an old event
      // again after newer live events or allocate another terminal projection.
      return;
    }
    try {
      await this.projections.applyEvent(run, event);
    } catch {
      this.warnNotificationFailure(event, 'projection');
    }

    try {
      await this.bus.publish(event);
    } catch {
      this.warnNotificationFailure(event, 'event_bus');
    }
  }

  private async findTerminalEvent(runId: string, eventId: string): Promise<RunEvent | null> {
    if (this.events.findById) return this.events.findById(runId, eventId);
    return (await this.events.list(runId)).find(event => event.id === eventId) ?? null;
  }

  private assertSameTerminalEvent(existing: RunEvent, runId: string, payload: unknown): void {
    if (existing.runId !== runId || existing.type !== 'message.tool_invocation.updated' || !isDeepStrictEqual(existing.payload, payload))
      throw new Error('Conflicting terminal tool event.');
  }

  private warnNotificationFailure(event: RunEvent, stage: 'projection' | 'event_bus'): void {
    this.logger.warn('[RunToolInvocationLifecycle] Durable tool event requires replay after notification failure', {
      runId: event.runId, sequence: event.sequence, eventId: event.id, stage,
      code: 'tool_lifecycle_notification_failed',
    });
  }
}

function hasProviderCall(invocation: ToolInvocation, providerCallId: string, provider?: string): boolean {
  return invocation.providerRefs?.some(ref => ref.providerToolCallId === providerCallId
    && (provider === undefined || checkpointProvider(ref.provider) === provider)) ?? false;
}

function findInvocation(stored: ToolInvocation[], providerCallId: string, provider?: string): ToolInvocation | undefined {
  const matches = stored.filter(invocation => hasProviderCall(invocation, providerCallId, provider));

  if (matches.length > 1) throw new Error('Ambiguous approval tool invocation identity.');

  return matches[0];
}

function findCheckpointCall(invocation: ToolInvocation, checkpoints: RunApprovalCheckpointToolCalls[]): RunToolCallCheckpoint | undefined {
  const calls = checkpoints.filter(checkpoint => checkpoint.runId === invocation.runId)
    .flatMap(checkpoint => checkpoint.toolCalls.filter(call => hasProviderCall(invocation, call.providerCallId, checkpoint.provider)));

  if (calls.length > 1) throw new Error('Ambiguous approval checkpoint tool call identity.');

  return calls[0];
}

function checkpointProvider(provider: string): string {
  switch (provider) {
    case 'google': return 'google_generate_content';
    case 'vertex': return 'vertex_generate_content';
    case 'anthropic':
    case 'azure_anthropic': return 'anthropic_messages';
    default: return provider;
  }
}

function isTerminalCall(call: RunToolCallCheckpoint): boolean {
  return ['succeeded', 'failed', 'skipped'].includes(call.executionStatus);
}

function checkpointStatus(call: RunToolCallCheckpoint): ToolInvocationStatus | undefined {
  if (call.approvalRequired && call.approvalStatus === 'rejected') return 'rejected';

  if (isCancelledToolCall(call))
    return 'cancelled';

  if (call.executionStatus === 'succeeded') return 'completed';

  if (call.executionStatus === 'failed' || call.executionStatus === 'skipped') return 'failed';

  if (call.executionStatus === 'executing') return 'executing';

  if (call.approvalRequired && call.approvalStatus === 'approved' && call.executionStatus === 'pending') return 'approved';

  return undefined;
}
