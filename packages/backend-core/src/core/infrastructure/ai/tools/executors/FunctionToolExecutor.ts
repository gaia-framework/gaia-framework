import { inject, injectable, optional } from "inversify";
import type { RunApprovalRepository } from '../../../../domain/ports/repositories/runs/RunApprovalRepository.js';
import type { RunApprovalService } from '../../../../domain/services/runs/RunApprovalService.js';
import { ToolExecutionFailure } from './ToolExecutionFailure.js';
import type { ToolExecutor, ToolExecutorExecuteParams } from "../base/ToolExecutor.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import CoreTypes from "../../../di/types.js";
import { Tool } from "../base/Tool.js";
import { buildToolInvocationId } from '../../../../domain/services/tools/ToolInvocationIdentity.js';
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
  ) {
  }

  /**
   * Executes the specified tool with the given arguments.
   * @param toolName - The name of the tool to execute.
   * @param toolArguments - The arguments to pass to the tool function.
   * @returns The result of the tool function.
   */
  public async execute(params: ToolExecutorExecuteParams): Promise<any> {
    const {
      toolName,
      toolArguments,
      context,
      providerToolCallId,
    } = params;
    const tool: Tool | undefined = this.toolRegistry.findToolForFunction(toolName);

    if (!tool) {
      return { error: `No tool found to handle function: ${toolName}` };
    }

    if (context.selectedFunctionNames && !context.selectedFunctionNames.includes(toolName)) {
      throw new ToolExecutionFailure('tool_not_selected', false, 'not_executed', 'This tool was not selected for this request.');
    }

    if (tool.isAvailableForUser && !await tool.isAvailableForUser(toolName, context.userId)) {
      throw new ToolExecutionFailure(
        'integration_permission_required',
        false,
        'not_executed',
        'Connect an account and enable the required permission in Integrations.'
      );
    }

    const policy = this.toolRegistry.getApprovalPolicyForFunction(toolName);
    const callArguments = policy?.mandatoryWhen && typeof toolArguments === 'string' ? JSON.parse(toolArguments) : toolArguments;
    const mandatory = policy?.mandatory === true || policy?.mandatoryWhen?.(callArguments, context.contextScope) === true;

    if (mandatory) {
      await this.assertMandatoryApproval(params);
    }

    const executionContext = providerToolCallId
      ? {
          ...context,
          invocation: {
            providerToolCallId,
            functionName: toolName,
            ...(context.runId && params.invocationProvider ? {
              toolInvocationId: buildToolInvocationId(context.runId, params.invocationProvider, providerToolCallId),
            } : {}),
          },
        }
      : context;

    const admittedContext = mandatory ? {
      ...executionContext,
      authorizeDispatch: async () => {
        context.abortSignal?.throwIfAborted();

        if (tool.isAvailableForUser && !await tool.isAvailableForUser(toolName, context.userId)) {
          throw new ToolExecutionFailure(
            'integration_permission_required',
            false,
            'not_executed',
            'Connect an account and enable the required permission in Integrations.'
          );
        }

        await this.assertMandatoryApproval(params);
        context.abortSignal?.throwIfAborted();
      },
    } : executionContext;

    context.abortSignal?.throwIfAborted();
    return await tool.handle(
      toolName,
      callArguments,
      executionContext.userId,
      executionContext.conversation?.id,
      admittedContext,
    );
  }

  private async assertMandatoryApproval(params: ToolExecutorExecuteParams): Promise<void> {
    const { context, toolName, toolArguments } = params;
    const callId = params.providerToolCallId ?? context.invocation?.providerToolCallId;
    const fail = () => new ToolExecutionFailure(
      'tool_approval_required',
      false,
      'not_executed',
      'This action requires confirmation of its exact contents in GAIA.'
    );

    context.abortSignal?.throwIfAborted();

    if (!context.runId || !callId || !this.approvals || !this.approvalService) throw fail();

    const checkpoint = await this.approvals.getActiveCheckpointForRun(context.runId);
    if (!checkpoint?.approvalRequestId || checkpoint.status !== 'executing') throw fail();

    const request = await this.approvals.getRequestById(checkpoint.approvalRequestId);

    const call = checkpoint.toolCalls.find(item => item.providerCallId === callId && item.toolName === toolName);
    const args = typeof toolArguments === 'string' ? JSON.parse(toolArguments) : toolArguments;
    const hash = this.approvalService.hashToolArguments(args);

    if (request?.userId !== context.userId || request.runId !== context.runId
      || request.checkpointId !== checkpoint.id || checkpoint.runId !== context.runId
      || request.status !== 'approved' || request.decidedByUserId !== context.userId
      || call?.approvalStatus !== 'approved' || call.executionStatus !== 'executing'
      || call.toolArgumentsHash !== hash
      || !request.gatedToolCalls.some(item => item.providerCallId === callId && item.toolName === toolName && item.toolArgumentsHash === hash)) {
      throw fail();
    }
  }
}
