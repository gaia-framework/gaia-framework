import type { ToolInvocationContentItem } from "../../models/messages/Message.js";
import type { ApprovalRequiredEvent } from "../../models/messages/MessageEvent.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
} from "../../models/runs/RunApproval.js";
import type { ToolExecutionContext } from "../../models/tools/ToolExecutionContext.js";
import type { ToolReference } from "../../models/tools/ToolReference.js";

export interface ApprovalContinuationCodec<TContinuation> {
  readonly version: number;
  encode(value: TContinuation): readonly RunApprovalJsonValue[];
  decode(value: readonly RunApprovalJsonValue[]): TContinuation;
}

export interface ProviderToolCall {
  readonly providerCallId: string;
  readonly toolName: string;
  readonly arguments: RunApprovalJsonValue;
}

export interface ProviderToolCallBatch<TContinuation> {
  readonly runId: string;
  readonly userId: string;
  readonly model: string;
  readonly baseMessageCount: number;
  readonly selectedTools: readonly ToolReference[];
  readonly calls: readonly ProviderToolCall[];
  readonly continuation: TContinuation;
  readonly context: ToolExecutionContext;
  readonly providerResponseId?: string | null;
  readonly abortSignal?: AbortSignal | null;
}

export interface ProviderToolCallResume {
  readonly checkpoint: RunApprovalCheckpoint;
  readonly model: string;
  readonly selectedTools: readonly ToolReference[];
  readonly context: ToolExecutionContext;
  readonly abortSignal?: AbortSignal | null;
}

export interface ProviderToolCallOutcome {
  readonly providerCallId: string;
  readonly status: "completed" | "failed" | "skipped";
  readonly output: RunApprovalJsonValue;
  readonly retryable: boolean;
  readonly outcome: "completed" | "not_executed" | "unknown";
}

export type ApprovalToolCallEvent<TContinuation> =
  | {
      readonly kind: "tool_invocation";
      readonly toolInvocation: ToolInvocationContentItem;
    }
  | {
      readonly kind: "approval_required";
      readonly event: ApprovalRequiredEvent;
    }
  | {
      readonly kind: "completed";
      readonly continuation: TContinuation;
      readonly outcomes: readonly ProviderToolCallOutcome[];
    };

export interface ApprovalAwareToolCallCoordinator<TContinuation> {
  execute(
    input: ProviderToolCallBatch<TContinuation>,
  ): AsyncIterable<ApprovalToolCallEvent<TContinuation>>;
  resume(
    input: ProviderToolCallResume,
  ): AsyncIterable<ApprovalToolCallEvent<TContinuation>>;
}
