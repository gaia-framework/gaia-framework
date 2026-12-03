import { z } from 'zod';
import type { RunApprovalJsonValue, RunToolCallExecutionResult, RunToolResultDelivery } from '../../models/runs/RunApproval.js';
import type { ToolInvocationDisplayValue, ToolInvocationStatus } from '../../models/messages/Message.js';

const started = z.object({
  version: z.literal(1),
  runId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  status: z.enum(['queued', 'starting', 'running', 'retained', 'deleting', 'deleted', 'completed', 'failed', 'cancelled', 'timeout']),
}).strict();

const withheld = Object.freeze({
  kind: 'tool_result_withheld',
  code: 'sensitive_tool_result_withheld',
  message: 'GUI connection credential results are withheld from this delivery surface.',
});

type ResultValue = Pick<RunToolCallExecutionResult, 'output' | 'error'>;

function isGuiResult(toolName: string): boolean {
  return toolName === 'workspace_gui_run_start' || toolName === 'workspace_gui_get_vnc_password';
}

function canDeliver(toolName: string, result: { output?: unknown; error?: unknown }): boolean {
  if (!isGuiResult(toolName)) return true;
  return toolName === 'workspace_gui_run_start' && result.error === undefined && started.safeParse(result.output).success;
}

/** Read projection only. Never pass this value back to checkpoint persistence. */
export function projectWorkspaceGuiToolResult(toolName: string, result: RunToolCallExecutionResult): RunToolResultDelivery {
  if (canDeliver(toolName, result)) return { kind: 'original', result };
  return { kind: 'withheld', result: {
    providerCallId: result.providerCallId, executionStatus: result.executionStatus, output: withheld,
  } };
}

export function projectWorkspaceGuiToolResultValue(toolName: string, result: ResultValue): RunApprovalJsonValue {
  return canDeliver(toolName, result) ? result.output ?? result.error ?? null : withheld;
}

/** Presentation only: discard legacy result metadata without altering the stored display. */
export function projectWorkspaceGuiDisplayResult(
  functionName: string,
  status: ToolInvocationStatus,
  display: ToolInvocationDisplayValue | undefined,
): ToolInvocationDisplayValue | undefined {
  if (!display || !isGuiResult(functionName)) return display;
  const eligible = status === 'completed' && canDeliver(functionName, { output: display.value });
  return { value: eligible ? display.value : withheld };
}
