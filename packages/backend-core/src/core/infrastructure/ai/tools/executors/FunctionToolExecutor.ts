import { takeTrackingApproval } from '../registry/TrackingDecision.js';
import { inject, injectable, optional } from "inversify";
import type { ConfigService } from '@gaia-framework/config';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunApprovalRepository } from '../../../../domain/ports/repositories/runs/RunApprovalRepository.js';
import type { RunApprovalService } from '../../../../domain/services/runs/RunApprovalService.js';
import type { RunApprovalCheckpoint, RunApprovalRequest } from '../../../../domain/models/runs/RunApproval.js';
import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';
import { ToolExecutionFailure } from './ToolExecutionFailure.js';
import type { ToolExecutor, ToolExecutorExecuteParams } from "../base/ToolExecutor.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import CoreTypes from "../../../di/types.js";
import { Tool } from "../base/Tool.js";
import { createAvailabilityRequest } from '../base/ToolAvailabilityRequest.js';
import { buildToolInvocationId } from '../../../../domain/services/tools/ToolInvocationIdentity.js';
import { requiresWorkflowRestoreHold } from '../../../../domain/services/runs/WorkflowRunLineage.js';
import { workflowToolApprovalAuthorityType, type WorkflowToolApprovalAuthority } from '../../../../../shared/application/services/WorkflowToolApprovalAuthority.js';

function approvalRequired(): ToolExecutionFailure {
  return new ToolExecutionFailure(
    'tool_approval_required', false, 'not_executed', 'This action requires confirmation of its exact contents in GAIA.'
  );
}

function approvedRequestForRun(
  request: RunApprovalRequest | null, checkpoint: RunApprovalCheckpoint, runId: string, userId: string,
): request is RunApprovalRequest {
  return request?.userId === userId && request.runId === runId && request.checkpointId === checkpoint.id
    && checkpoint.runId === runId && request.status === 'approved' && request.decidedByUserId === userId;
}

function approvedCallMatches(
  request: RunApprovalRequest, checkpoint: RunApprovalCheckpoint, callId: string, toolName: string, hash: string,
): boolean {
  const call = checkpoint.toolCalls.find(item => item.providerCallId === callId && item.toolName === toolName);
  return call?.approvalStatus === 'approved' && call.executionStatus === 'executing' && call.toolArgumentsHash === hash
    && request.gatedToolCalls.some(item =>
      item.providerCallId === callId && item.toolName === toolName && item.toolArgumentsHash === hash);
}

function invocationContext(params: ToolExecutorExecuteParams): ToolExecutionContext {
  const { context, providerToolCallId, toolName, invocationProvider } = params;
  if (!providerToolCallId) return context;
  const invocation = { providerToolCallId, functionName: toolName };
  if (!context.runId || !invocationProvider) return { ...context, invocation };
  const toolInvocationId = buildToolInvocationId(context.runId, invocationProvider, providerToolCallId);
  return { ...context, invocation: { ...invocation, toolInvocationId } };
}

async function assertAvailableForUser(tool: Tool, toolName: string, context: ToolExecutionContext): Promise<void> {
  const { userId, conversation, contextScope } = context;
  const request = createAvailabilityRequest(userId, conversation?.id, contextScope);
  if (tool.isAvailableForUser && !await tool.isAvailableForUser(toolName, userId, request)) {
    throw new ToolExecutionFailure(
      'integration_permission_required', false, 'not_executed',
      'Connect an account and enable the required permission in Integrations.'
    );
  }
}

/**
 * Service for coordinating and executing various tools by calling their corresponding function mapping.
 */
@injectable()
export class FunctionToolExecutor implements ToolExecutor {
  /**
   * Initializes the function mappings for supported tools.
   */
  constructor(
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.RunApprovalRepository) @optional() private readonly approvals?: RunApprovalRepository,
    @inject(CoreTypes.RunApprovalService) @optional() private readonly approvalService?: RunApprovalService,
    @inject(workflowToolApprovalAuthorityType) @optional() private readonly workflowAuthority?: WorkflowToolApprovalAuthority,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
    @inject(CoreTypes.RunRepository) @optional() private readonly runs?: RunRepository,
  ) {
  }

  /**
   * Executes the specified tool with the given arguments.
   * @param toolName - The name of the tool to execute.
   * @param toolArguments - The arguments to pass to the tool function.
   * @returns The result of the tool function.
   */
  public async execute(params: ToolExecutorExecuteParams): Promise<any> {
    const { toolName, context } = params;
    const tool: Tool | undefined = this.toolRegistry.findToolForFunction(toolName);

    if (!tool) {
      if (context.workflowOperationId) {
        throw new ToolExecutionFailure('workflow_function_unavailable', false, 'not_executed', 'The registered workflow function is unavailable.');
      }
      return { error: `No tool found to handle function: ${toolName}` };
    }

    if ((tool.requiresExplicitSelection || context.selectedFunctionNames) && !context.selectedFunctionNames?.includes(toolName)) {
      throw new ToolExecutionFailure('tool_not_selected', false, 'not_executed', 'This tool was not selected for this request.');
    }

    await assertAvailableForUser(tool, toolName, context);
    const { mandatory, callArguments } = this.resolveApprovalPolicy(params);

    const nativeTracking = mandatory ? takeTrackingApproval(params) : undefined;
    if (mandatory && !nativeTracking) await this.assertMandatoryApproval(params);

    const executionContext = invocationContext(params);

    const admittedContext = mandatory ? {
      ...executionContext,
      authorizeDispatch: async (grantIdentity?: string) => {
        context.abortSignal?.throwIfAborted();
        await this.assertWorkflowWritesEnabled(params);

        await assertAvailableForUser(tool, toolName, context);
        if (nativeTracking) nativeTracking();
        else await this.assertMandatoryApproval(params, grantIdentity);
        context.abortSignal?.throwIfAborted();
      },
    } : executionContext;

    context.abortSignal?.throwIfAborted();
    await this.assertWorkflowWritesEnabled(params);
    return await tool.handle(
      toolName,
      callArguments,
      executionContext.userId,
      executionContext.conversation?.id,
      admittedContext,
    );
  }

  private resolveApprovalPolicy({ toolName, toolArguments, context }: ToolExecutorExecuteParams) {
    const policy = this.toolRegistry.getApprovalPolicyForFunction(toolName);
    const callArguments = policy?.mandatoryWhen && typeof toolArguments === 'string' ? JSON.parse(toolArguments) : toolArguments;
    const mandatory = policy?.mandatory === true || policy?.mandatoryWhen?.(callArguments, context.contextScope) === true;
    return { mandatory, callArguments };
  }

  private async assertWorkflowWritesEnabled(params: ToolExecutorExecuteParams): Promise<void> {
    if (this.config?.getOptionalBoolean('workflows.suspendExternalWrites') !== true) return;
    const { context } = params;
    if (!context.workflowOperationId && !context.runId) return;
    if (!context.workflowOperationId && context.runId && this.runs) {
      const run = await this.runs.getById(context.runId);
      if (run?.userId === context.userId && !await requiresWorkflowRestoreHold(run, this.runs)) return;
    }
    throw new ToolExecutionFailure('workflow_external_writes_suspended', false, 'not_executed',
      'Workflow actions are suspended by the operator.');
  }

  private async assertMandatoryApproval(params: ToolExecutorExecuteParams, grantIdentity?: string): Promise<void> {
    const { context, toolName, toolArguments } = params;
    context.abortSignal?.throwIfAborted();

    if (!context.runId) {
      if (!context.workflowOperationId || !this.workflowAuthority) throw approvalRequired();
      await this.workflowAuthority.assertApprovedTool(context.workflowOperationId, context.userId, toolName, toolArguments, grantIdentity);
      return;
    }
    await this.assertRunApproval(context.runId, params);
  }

  private async assertRunApproval(runId: string, params: ToolExecutorExecuteParams): Promise<void> {
    const { context, toolName, toolArguments } = params;
    const callId = params.providerToolCallId ?? context.invocation?.providerToolCallId;
    if (!callId || !this.approvals || !this.approvalService) throw approvalRequired();

    const checkpoint = await this.approvals.getActiveCheckpointForRun(runId);
    if (!checkpoint?.approvalRequestId || checkpoint.status !== 'executing') throw approvalRequired();

    const request = await this.approvals.getRequestById(checkpoint.approvalRequestId);

    const args = typeof toolArguments === 'string' ? JSON.parse(toolArguments) : toolArguments;
    const hash = this.approvalService.hashToolArguments(args);

    if (!approvedRequestForRun(request, checkpoint, runId, context.userId)
      || !approvedCallMatches(request, checkpoint, callId, toolName, hash)) {
      throw approvalRequired();
    }
  }
}
