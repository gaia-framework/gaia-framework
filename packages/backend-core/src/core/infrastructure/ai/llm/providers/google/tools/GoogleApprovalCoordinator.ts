import type { Content, Part } from "@google/genai";
import type { RunApprovalContinuationProtector } from '../../../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js';
import type { ApprovalRequiredEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunToolCallCheckpoint,
  RunToolCallExecutionResult,
} from "../../../../../../domain/models/runs/RunApproval.js";
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import type { RunApprovalService } from "../../../../../../domain/services/runs/RunApprovalService.js";
import type { ToolInvocationService } from "../../../../../../domain/services/tools/ToolInvocationService.js";
import type { ToolInvocationContentItem } from "../../../../../../domain/models/messages/Message.js";
import type { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { TOOL_CORRECTION_INSTRUCTION } from "../../../../tools/executors/ToolExecutionFailure.js";
import { GEMINI_REPLAY_THOUGHT_SIGNATURE } from "../../../../../mappers/chat/google/GeminiChatMessageMapper.js";
import { developerChatRoute, type GoogleChatRoute } from '../GoogleChatRoute.js';
import { toGoogleJsonValue } from "./GoogleJsonValue.js";
import { ApprovalCheckpointToolExecutionCoordinator } from "../../../../../services/runs/approval/ApprovalCheckpointToolExecutionCoordinator.js";

export interface GoogleApprovalToolCall {
  readonly internalId: string;
  readonly providerId?: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface GoogleApprovalResolution {
  readonly contents: readonly Content[];
  readonly checkpoint: RunApprovalCheckpoint;
  readonly toolInvocations: readonly ToolInvocationContentItem[];
}

export class GoogleApprovalCoordinator {
  private readonly executionCoordinator: ApprovalCheckpointToolExecutionCoordinator;

  constructor(
    private readonly runApprovalService: RunApprovalService,
    private readonly toolExecutor: DefaultToolExecutor,
    private readonly toolInvocationService?: ToolInvocationService,
    private readonly abortSignal?: AbortSignal | null,
    private readonly model?: string,
    private readonly continuationProtector?: RunApprovalContinuationProtector,
    private readonly route: GoogleChatRoute = developerChatRoute,
  ) {
    this.executionCoordinator = new ApprovalCheckpointToolExecutionCoordinator(
      runApprovalService,
      toolExecutor,
      abortSignal,
      toGoogleJsonValue,
      route.provider,
    );
  }

  async evaluate(params: {
    readonly runId: string;
    readonly userId: string;
    readonly baseMessageCount: number;
    readonly continuationContents: readonly Content[];
    readonly calls: readonly GoogleApprovalToolCall[];
    readonly context: ToolExecutionContext;
  }): Promise<ApprovalRequiredEvent | null> {
    const durable = Boolean(params.context.executionSession);

    const protect = durable || this.route.provider === 'vertex';
    if (protect && (!this.model || !this.continuationProtector)) {
      throw new Error('Durable Google continuation protection is unavailable.');
    }

    const approval = await this.runApprovalService.evaluateToolCallBatch({
      contextScope: params.context.contextScope,
      subagentBudget: params.context.subagentBudget,
      subagentCoordination: params.context.subagentCoordination,
      executionSession: params.context.executionSession,

      voiceTaskCoordination: params.context.voiceTaskCoordination,
      runId: params.runId,
      userId: params.userId,
      provider: this.route.checkpoint,
      baseSnapshotRunId: params.runId,
      baseMessageCount: params.baseMessageCount,
      continuationProtection: protect ? this.binding : undefined,
      continuationDelta: [
        {
          kind: "google_contents",
          contents: toGoogleJsonValue((protect || params.context.subagentCoordination || params.context.subagentBudget)
            ? params.continuationContents : params.continuationContents.map(sanitizeContentForCheckpoint)),

        }
      ],
      toolCalls: params.calls.map(call => ({
        providerCallId: call.internalId,
        toolName: call.name,
        toolArguments: toGoogleJsonValue(call.args),
      })),
    });

    if (approval.kind === "allow")
      return null;

    const checkpoint = await this.executionCoordinator.executePendingSafeToolCalls(
      approval.checkpoint,
      params.context,
    );

    return {
      event: "approval.required",
      type: "approval.required",
      approvalRequestId: approval.approvalRequest.id,
      checkpointId: approval.checkpoint.id,
      summary: approval.approvalRequest.summary,
      createdAt: approval.approvalRequest.createdAt.toISOString(),
      gatedToolCalls: approval.approvalRequest.gatedToolCalls.map(call => ({
        providerCallId: call.providerCallId,
        toolName: call.toolName,
        toolArgumentsHash: call.toolArgumentsHash,
        summary: call.summary,
        approvalCategory: call.approvalCategory,
        displayArguments: call.displayArguments,
        requestedPayloadPreview: call.requestedPayloadPreview,
      })),
      completedToolCalls: this.runApprovalService.buildCompletedToolCalls(checkpoint),
    };
  }

  async resume(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<GoogleApprovalResolution> {
    if (checkpoint.provider !== this.route.checkpoint) {
      throw new Error("Approval checkpoint does not belong to Google GenerateContent.");
    }

    const protectedPayload = checkpoint.continuationDelta[0];
    const isProtected = protectedPayload && typeof protectedPayload === 'object'
      && !Array.isArray(protectedPayload) && protectedPayload.kind === 'protected_provider_continuation';

    if (this.route.provider === 'vertex' && !isProtected) throw new Error('Vertex continuation is missing its transport binding.');
    if (isProtected && (!this.continuationProtector || !this.model)) {
      throw new Error('Durable Google continuation protection is unavailable.');
    }

    let continuation = checkpoint.continuationDelta;

    if (isProtected) {
      continuation = checkpoint.durableExecution
        ? await this.runApprovalService.resolveProviderContinuation(checkpoint, this.binding)
        : this.continuationProtector!.unprotect({ checkpoint, binding: this.binding });
    }
    const continuationContents = decodeContinuationContents(continuation);
    const executing = await this.runApprovalService.markCheckpointExecuting(checkpoint.id, context.executionSession?.authority);
    const resolution = await this.executionCoordinator.resolveCheckpointToolCalls(executing, context);
    const consumed = await this.runApprovalService.markCheckpointConsumed(executing.id, context.executionSession?.authority);
    const response = toFunctionResponseContent(resolution.results, executing.toolCalls);

    if (context.voiceTaskCoordination && resolution.results.some(result => result.executionStatus !== "succeeded")) {
      response.parts?.push({ text: TOOL_CORRECTION_INSTRUCTION });
    }

    return {
      checkpoint: consumed,
      contents: [...continuationContents, response],
      toolInvocations: await this.recordTerminalInvocations(resolution.checkpoint, context),
    };
  }

  private get binding() {
    if (this.route.provider === 'vertex') return { version: 3, model: this.model!, codecVersion: 1, transportIdentity: this.route.transportIdentity } as const;
    return { version: 2, model: this.model!, codecVersion: 1 } as const;
  }

  private async recordTerminalInvocations(
    checkpoint: RunApprovalCheckpoint,
    context: ToolExecutionContext,
  ): Promise<ToolInvocationContentItem[]> {
    if (!context.runId || !this.toolInvocationService)
      return [];

    const terminalCalls = checkpoint.toolCalls.filter(call => (
      call.executionStatus === "succeeded"
      || call.executionStatus === "failed"
      || call.executionStatus === "skipped"
    ));

    return Promise.all(terminalCalls.map(call => this.toolInvocationService!.updateProviderToolInvocation({
      runId: context.runId!,
      userId: context.userId,
      conversationId: context.conversation?.id,
      provider: this.route.provider,
      providerToolCallId: call.providerCallId,
      functionName: call.toolName,
      rawArguments: call.toolArguments,
      status: toInvocationStatus(call),
      rawResult: call.output ?? call.error ?? null,
    })));
  }

}

function sanitizeContentForCheckpoint(content: Content): Content {
  return {
    role: content.role,
    parts: (content.parts ?? []).map((part): Part => (
      content.role === "model"
        ? { ...part, thoughtSignature: GEMINI_REPLAY_THOUGHT_SIGNATURE }
        : { ...part, thoughtSignature: undefined }
    )),
  };
}

function decodeContinuationContents(values: readonly RunApprovalJsonValue[]): Content[] {
  const entry = values[0];

  if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.kind !== "google_contents") {
    throw new Error("Google approval checkpoint continuation is invalid.");
  }

  const contents = entry.contents;

  if (!Array.isArray(contents)) {
    throw new Error("Google approval checkpoint content is invalid.");
  }

  return contents as unknown as Content[];
}

function toFunctionResponseContent(
  results: readonly RunToolCallExecutionResult[],
  calls: readonly RunToolCallCheckpoint[],
): Content {
  const callsById = new Map(calls.map(call => [call.providerCallId, call]));

  return {
    role: "user",
    parts: results.map(result => {
      const call = callsById.get(result.providerCallId);

      if (!call)
        throw new Error("Google approval checkpoint tool call is missing.");

      return {
        functionResponse: {
          id: result.providerCallId.includes(":call:") ? undefined : result.providerCallId,
          name: call.toolName,
          response: result.executionStatus === "succeeded"
            ? { output: result.output ?? null }
            : { error: result.output ?? result.error ?? "Tool call failed." },
        },
      };
    }),
  };
}

function toInvocationStatus(
  call: RunApprovalCheckpoint["toolCalls"][number],
): "completed" | "failed" | "rejected" {
  if (call.approvalRequired && call.approvalStatus === "rejected")
    return "rejected";

  return call.executionStatus === "succeeded" ? "completed" : "failed";
}
