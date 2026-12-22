import type { VoiceResourceReader } from '../../../../domain/models/voice/VoiceToolReceipt.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ToolArgumentDisplayPolicy } from "../../../../domain/models/tools/ToolArgumentDisplay.js";
import { ToolApprovalPolicy } from "../../../../domain/services/runs/RunApprovalService.js";
import { ToolFunctionSpec, type ToolResultDisplayProjector } from "./ToolSpec.js";
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";

/** User-bound capability snapshots for one catalog resolution, never invocation authorization. */
export interface ToolAvailabilityRequest {
  readonly userId: string;
  readonly conversationId?: string;
  readonly contextScope?: ContextScope;
  /** The service identity must identify the same capability lookup for every caller. */
  snapshot<T>(service: object, read: () => Promise<T>): Promise<T>;
}

/**
 * Represents a tool that provides a set of functionalities with corresponding handlers.
 */
export interface Tool {
  id: string;
  description: string;
  /** Requires trusted durable Run context; unavailable on legacy direct realtime. */
  requiresDurableRun?: boolean;
  /** Listed for discovery, but excluded from implicit tool selections. */
  requiresExplicitSelection?: boolean;

  voiceResource?: VoiceResourceReader;
  getFunctions?(): ToolFunctionSpec[];

  isAvailableForUser?(functionName: string, userId: string, request?: ToolAvailabilityRequest): Promise<boolean>;

  /** Bind mutable defaults before checkpointing. Only the coordinator supplies the trusted, non-worker run ID. */
  prepareArguments?(functionName: string, args: unknown, userId: string, scope?: ContextScope, runId?: string): Promise<unknown>;

  /** Resolve a workflow's explicit principal through this integration's owned grants. */
  workflowAccountSource?(functionName: string): "github-installation" | "spotify-account" | "mcp-connection" | undefined;
  resolveWorkflowAccount?(functionName: string, userId: string, accountId: string): Promise<{ argument: string; id: string } | undefined>;

  /** Non-secret revision of the external grant used to authorize these exact workflow arguments. */
  workflowGrantIdentity?(functionName: string, userId: string, args: Record<string, unknown>): Promise<string | undefined>;

  getFunctionMappings(): { [functionName: string]: (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) => Promise<any> };

  /**
   * Retrieves the schemas associated with the tool.
   * @returns An array of FunctionToolSchema objects.
   */
  getSchemas(): FunctionToolSchema[];

  getApprovalPolicy?(): Record<string, ToolApprovalPolicy>;

  getArgumentDisplayPolicy?(): Record<string, ToolArgumentDisplayPolicy>;
  getResultDisplayProjectors?(): Record<string, ToolResultDisplayProjector>;

  handle(
    functionName: string,
    args: any,
    userId: string,
    conversationId?: string | null,
    context?: ToolExecutionContext,
  ): Promise<any>;

  /**
   * Optional enablement override.
   *
   * If this returns true/false, ToolRegistry will respect it.
   * If this returns undefined, ToolRegistry will fall back to configuration-based enablement.
   */
  getEnabledOverride?(): boolean | undefined;
}
