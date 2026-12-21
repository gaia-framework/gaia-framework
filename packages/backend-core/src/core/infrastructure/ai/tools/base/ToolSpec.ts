import type { VoiceResourceReader } from '../../../../domain/models/voice/VoiceToolReceipt.js';
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ToolArgumentDisplayPolicy } from "../../../../domain/models/tools/ToolArgumentDisplay.js";
import { ToolApprovalPolicy } from "../../../../domain/services/runs/RunApprovalService.js";
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";
import type { RunApprovalJsonValue } from "../../../../domain/models/runs/RunApproval.js";

export type ToolResultDisplayProjector = (result: unknown) => RunApprovalJsonValue;

export type ToolFunctionHandler<TArgs = any, TResult = any> = (
  args: TArgs,
  userId: string,
  conversationId?: string,
  context?: ToolExecutionContext,
) => Promise<TResult> | TResult;

export interface SchemaToolFunctionSpec<TArgs = any, TResult = any> {
  schema: FunctionToolSchema;
  /** Optional JSON Schema for results available to workflow field mapping. */
  outputSchema?: Record<string, unknown>;
  handler: ToolFunctionHandler<TArgs, TResult>;
  approval?: ToolApprovalPolicy;
  argumentDisplay?: ToolArgumentDisplayPolicy;
  /** Optional compact activity projection; full results remain available to the model. */
  resultDisplay?: ToolResultDisplayProjector;
  /** A successful display result contains a public resourceId, monotonic revision and spoken confirmation. */
  voiceReceipt?: true | {
    /** Facts the successful public confirmation always provides. The ordinary voice planner can finish with it. */
    coverage: string;
  };
  /** Bounded supporting facts for a spoken follow-up, never a replacement answer or an approval. */
  voiceEvidence?: (value: unknown) => string | undefined;
  /** A complete spoken answer derived only from a successful, visible tool result. */
  voiceAnswer?: (value: unknown) => string | undefined;
  /** Facts the projected answer covers when an ordinary voice Run chooses this function. */
  voiceAnswerCoverage?: string;
  isEnabled?: boolean | (() => boolean);
}

export type ToolFunctionSpec<TArgs = any, TResult = any> = SchemaToolFunctionSpec<TArgs, TResult>;

export interface ToolSpec {
  /** Read-only snapshot for this user and conversation. Handlers must still validate writes against current state. */
  voiceResource?: VoiceResourceReader;
  id: string;
  description: string;
  /** Keep this tool discoverable but require selection by tool ID or function name. */
  requiresExplicitSelection?: boolean;
  isEnabled?: boolean | (() => boolean);
  functions: ToolFunctionSpec[];
}
