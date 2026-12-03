import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";

export interface ToolExecutorExecuteParams {
  toolName: string;
  toolArguments: any;
  context: ToolExecutionContext;
  providerToolCallId?: string;
  /** Trusted adapter identity used to reproduce the canonical invocation ID. */
  invocationProvider?: string;
  /** Observe the arguments actually dispatched after a fresh successful operation. Stored replays omit this signal. */
  onFreshToolResult?: (args: Readonly<Record<string, unknown>>) => void;
  imageData?: any;
}

/**
 * Interface for tool execution.
 */
export interface ToolExecutor {
  execute(params: ToolExecutorExecuteParams): Promise<any>;
}
