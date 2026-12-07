import { DeviceTypes } from '../../../devices/infrastructure/di/types.js';
import { createHash } from 'node:crypto';
import type { Container } from 'inversify';
import type { Knex } from 'knex';
import { z, ZodError } from 'zod';
import { v5 as uuid } from 'uuid';
import type { ToolExecutor } from '../../../../core/infrastructure/ai/tools/base/ToolExecutor.js';
import type { ToolRegistry } from '../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { ToolExecutionFailure } from '../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js';
import { createToolExecutionContext } from '../../../../core/domain/services/tools/ToolExecutionContextPolicy.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type {
  WorkflowEffectCommand,
  WorkflowEffectResult,
  WorkflowEffects,
} from '../../application/WorkflowEffects.js';
import type { WorkflowNode } from '../../domain/Workflow.js';
import type { NotificationAppService } from '../../../notifications/application/services/notifications/NotificationAppService.js';
import NotificationTypes from '../../../notifications/infrastructure/di/types.js';
import { canonicalJson } from '../../domain/WorkflowInterpreter.js';
import { WorkflowAgentRuns } from './WorkflowAgentRuns.js';
import { WorkflowCapabilityAccess, type CapabilityServices } from './WorkflowCapabilityAccess.js';
import { WorkflowOperationJournal, uncertainResult, type OperationRow } from './WorkflowOperationJournal.js';

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
type Prepared = Awaited<ReturnType<WorkflowCapabilityAccess['prepare']>>;

export class GaiaWorkflowEffects implements WorkflowEffects {
  constructor(
    private readonly access: WorkflowCapabilityAccess,
    private readonly agents: WorkflowAgentRuns,
    private readonly operations: WorkflowOperationJournal,
    private readonly executor: ToolExecutor,
    private readonly notifications: Pick<NotificationAppService, 'createNotificationOnce'>,
  ) {}

  async availableFunctions(owner: string, projectId?: string, conversationId?: string) {
    const captured = projectId ? await this.access.services.scopes.forProject(owner, projectId) : undefined;
    const scope = await this.access.services.scopes.resolve(owner, conversationId, captured);
    return this.access.availableFunctions(owner, scope, undefined, conversationId);
  }

  captureScope(ownerId: string, projectId?: string, conversationId?: string) {
    return this.access.captureScope(ownerId, projectId, conversationId);
  }

  validateNode(ownerId: string, projectId: string | null, node: WorkflowNode) {
    return this.access.validateNode(ownerId, projectId, node);
  }

  async execute(command: WorkflowEffectCommand, signal?: AbortSignal): Promise<WorkflowEffectResult> {
    try {
      const scope = await this.access.scope(command);
      signal?.throwIfAborted();
      if (command.kind === 'agent') return await this.agents.execute(command, scope, signal);
      if (command.kind === 'notification') return await this.notify(command);
      return await this.fixedEffect(command, scope, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof AppError || error instanceof ZodError)
        return {
          status: 'needs_attention',
          code:
            error instanceof AppError
              ? (error.code ?? 'workflow_capability_unavailable')
              : 'workflow_effect_input_invalid',
          message: error instanceof AppError ? error.message : 'The resolved step input is invalid.',
        };
      throw error;
    }
  }

  reconcile(command: WorkflowEffectCommand, signal?: AbortSignal) {
    return this.execute(command, signal);
  }

  async cancel(command: WorkflowEffectCommand): Promise<void> {
    if (command.kind === 'agent')
      return this.agents.cancel(command, command.contextScope ?? (await this.access.scope(command)));
    await this.operations.cancel(command.ownerId, command.operationId);
  }

  async getApproval(ownerId: string, operationId: string) {
    const row = await this.operations.get(ownerId, operationId);
    await this.authorizeScope(row);
    return {
      id: row.id,
      workflowRunId: row.executionId,
      stepId: row.stepId,
      status: row.status,
      name: row.name,
      argumentsPreview: JSON.parse(row.argumentsPreview),
      requestHash: row.requestHash,
      expiresAt: await this.operations.expiresAt(row),
      target: row.reviewTarget ? JSON.parse(row.reviewTarget) : null,
      decisionReceiptId: row.decisionReceiptId ?? null,
    };
  }

  async decideApproval(
    ownerId: string,
    operationId: string,
    decision: 'approve' | 'reject',
    requestHash: string,
    key?: string,
  ) {
    await this.authorizeScope(await this.operations.get(ownerId, operationId));
    await this.operations.decide(ownerId, operationId, decision, requestHash, key);
    return this.getApproval(ownerId, operationId);
  }

  async assertApprovedTool(
    operationId: string,
    ownerId: string,
    name: string,
    args: unknown,
    grantIdentity?: string,
  ): Promise<void> {
    const row = await this.operations.get(ownerId, operationId);
    if (
      row.status !== 'executing' ||
      row.decidedBy !== ownerId ||
      row.name !== name ||
      (grantIdentity !== undefined && row.argsHash !== digest([args, grantIdentity])) ||
      row.argsHash !== (await this.argumentReceipt(ownerId, name, args)).argsHash
    ) {
      throw new ToolExecutionFailure(
        'tool_approval_required',
        false,
        'not_executed',
        'Confirm this exact workflow action in GAIA.',
      );
    }
    await this.operations.assertAuthority(row);
    await this.authorizeScope(row);
  }

  private async argumentReceipt(ownerId: string, name: string, args: unknown) {
    const identity = await this.access.grantIdentity(ownerId, name, args);
    return {
      argsHash: digest(identity === undefined ? args : [args, identity]),
      grantFingerprint: identity === undefined ? undefined : digest(identity),
    };
  }

  private async authorizeScope(row: OperationRow) {
    const { scope, conversationId } = await this.operations.scope(row);
    return this.access.services.scopes.resolve(row.userId, conversationId, scope);
  }

  private async notify(command: WorkflowEffectCommand): Promise<WorkflowEffectResult> {
    const input = z
      .object({ title: z.string().trim().min(1).max(160), body: z.string().trim().min(1).max(4000) })
      .parse(command.input);
    if (command.supersedesOccurrenceId) {
      const hash = digest([command.ownerId, command.stepId, command.supersedesOccurrenceId, input]);
      const row = await this.operations.register(command, {
        name: 'workflow.notification',
        argsHash: hash,
        requestHash: hash,
        commandHash: hash,
        preview: input,
        approvalRequired: true,
      });
      if (row.status === 'pending') return { status: 'waiting', reference: row.id };
      if (row.status === 'rejected' || row.status === 'cancelled')
        return {
          status: 'failed',
          code: 'workflow_effect_rejected',
          message: 'The repeated notification was declined',
        };
      await this.operations.assertAuthority(row);
      // The notification destination enforces the derived operation ID even across lost acknowledgments.
      if (row.status === 'approved' && !(await this.operations.claim(row)))
        return { status: 'waiting', reference: row.id };
    }
    const id = uuid(command.operationId, '879190ae-04e9-48e0-85fc-56541d0464c3');
    this.access.assertWritesEnabled();
    const notice = await this.notifications.createNotificationOnce(id, {
      ...input,
      userId: command.ownerId,
      type: 'workflow.notification',
      preview: input.body.slice(0, 240),
      sourceType: 'workflow_run',
      sourceId: command.workflowRunId,
      action: {
        type: 'open_workflow_run',
        targetId: command.workflowRunId,
        label: 'View workflow run',
        href: '/workflow-executions/' + encodeURIComponent(command.workflowRunId),
      },
      metadata: { stepId: command.stepId },
    });
    const result = { status: 'completed' as const, output: { notificationId: notice.id } };
    if (command.supersedesOccurrenceId)
      await this.operations.settle(await this.operations.get(command.ownerId, command.operationId), result);
    return result;
  }

  private async fixedEffect(
    command: WorkflowEffectCommand,
    scope: ContextScope,
    signal?: AbortSignal,
  ): Promise<WorkflowEffectResult> {
    const commandHash = digest([
      command.ownerId,
      command.workflowRunId,
      command.stepId,
      command.kind,
      command.input,
      scope,
      command.conversationId ?? null,
    ]);
    const prior = await this.operations.find(command.ownerId, command.operationId);
    if (prior && prior.commandHash !== commandHash) throw new AppError(409, 'Workflow operation identity conflict.');
    if (prior?.result) return JSON.parse(prior.result) as WorkflowEffectResult;
    const prepared = await this.access.prepare(command, scope);
    const { argsHash, grantFingerprint } = await this.argumentReceipt(command.ownerId, prepared.name, prepared.args);
    const requestHash = digest([
      command.ownerId,
      command.workflowRunId,
      command.stepId,
      scope,
      command.conversationId ?? null,
      prepared.registration,
      prepared.name,
      prepared.schema,
      argsHash,
    ]);
    const row = await this.operations.register(command, {
      ...prepared,
      reviewTarget: { ...prepared.reviewTarget, grantFingerprint },
      argsHash,
      requestHash,
      commandHash,
    });
    const recorded = this.recordedResult(row);
    if (recorded) return recorded;
    signal?.throwIfAborted();
    this.access.assertWritesEnabled();
    if (!(await this.operations.claim(row))) return { status: 'waiting', reference: row.id };
    return this.dispatch(command, scope, row, prepared, signal);
  }

  private recordedResult(row: OperationRow): WorkflowEffectResult | undefined {
    if (row.status === 'settled' && row.result) return JSON.parse(row.result) as WorkflowEffectResult;
    if (row.status === 'executing' && Date.now() - Date.parse(row.updatedAt) > 125_000) return uncertainResult;
    if (row.status === 'pending' || row.status === 'executing') return { status: 'waiting', reference: row.id };
    if (row.status === 'cancelled' || row.status === 'rejected') {
      return {
        status: 'failed',
        code: 'workflow_effect_' + row.status,
        message: 'The workflow action was ' + row.status + '.',
      };
    }
    return undefined;
  }

  private async dispatch(
    command: WorkflowEffectCommand,
    scope: ContextScope,
    row: OperationRow,
    prepared: Prepared,
    signal?: AbortSignal,
  ): Promise<WorkflowEffectResult> {
    const deadline = AbortSignal.timeout(120_000);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const context = createToolExecutionContext({
      userId: command.ownerId,
      conversationId: command.conversationId,
      contextScope: scope,
      selectedFunctionNames: [prepared.name],
      abortSignal: abort,
    });
    let result: WorkflowEffectResult;
    try {
      const output: unknown = await this.executor.execute({
        toolName: prepared.name,
        toolArguments: prepared.args,
        context: { ...context, workflowOperationId: row.id },
        providerToolCallId: row.id,
      });
      result = this.result(output);
    } catch (error) {
      if (error instanceof ToolExecutionFailure && error.outcome === 'not_executed' && error.retryable) {
        await this.operations.releaseUndispatched(row);
        return { status: 'retryable', code: error.code, message: error.publicMessage };
      }
      result =
        error instanceof ToolExecutionFailure && error.outcome === 'not_executed'
          ? { status: 'failed', code: error.code, message: error.publicMessage }
          : uncertainResult;
    }
    return this.operations.settle(row, result);
  }

  private result(output: unknown): WorkflowEffectResult {
    if (Buffer.byteLength(JSON.stringify(output ?? null)) > 256 * 1024) {
      return {
        status: 'needs_attention',
        code: 'workflow_result_too_large',
        message: 'Action completed with a result exceeding the workflow payload limit.',
      };
    }
    return { status: 'completed', output: output ?? null };
  }
}

export function createGaiaWorkflowEffects(container: Container): GaiaWorkflowEffects {
  const access = new WorkflowCapabilityAccess({
    get devices() {
      return container.get<NonNullable<CapabilityServices['devices']>>(DeviceTypes.ConnectedDeviceAppService);
    },
    get config() {
      return container.get<CapabilityServices['config']>(CoreTypes.ConfigService);
    },
    get scopes() {
      return container.get<CapabilityServices['scopes']>(CoreTypes.ContextScopeResolver);
    },
    get conversations() {
      return container.get<CapabilityServices['conversations']>(CoreTypes.ConversationAppService);
    },
    get assistants() {
      return container.get<CapabilityServices['assistants']>(CoreTypes.AssistantService);
    },
    get models() {
      return container.get<CapabilityServices['models']>(CoreTypes.ModelService);
    },
    get registry() {
      return container.get<ToolRegistry>(CoreTypes.ToolRegistry);
    },
  });
  return new GaiaWorkflowEffects(
    access,
    new WorkflowAgentRuns(access, () => container.get(CoreTypes.RunAppService)),
    new WorkflowOperationJournal(container.get<Knex>(CoreTypes.KnexClient)),
    {
      execute: (params) => container.get<ToolExecutor>(CoreTypes.ToolExecutor).execute(params),
    },
    {
      createNotificationOnce: (id, input) =>
        container
          .get<NotificationAppService>(NotificationTypes.NotificationAppService)
          .createNotificationOnce(id, input),
    },
  );
}
