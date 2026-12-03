import type {
  ApprovalAwareToolCallCoordinator,
  ApprovalRequiredEvent,
  LLMExecutionEvent,
  LLMInfo,
  LLMProvider,
  LLMResponse,
  LLMResponseOptions,
  Message,
  MessageContentInput,
  ProviderToolCall,
  ProviderToolCallOutcome,
  RunApprovalJsonValue,
} from "@gaia-framework/backend-core";

export interface AcmeContinuation {
  readonly responseId: string;
}

export const acmeContinuationCodec = {
  version: 1,
  encode(value: AcmeContinuation): readonly RunApprovalJsonValue[] {
    return [{ responseId: value.responseId }];
  },
  decode(values: readonly RunApprovalJsonValue[]): AcmeContinuation {
    const value = values[0];
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.responseId !== "string") {
      throw new TypeError("Acme approval continuation is invalid.");
    }
    return { responseId: value.responseId };
  },
};

export class AcmeApprovalProvider implements LLMProvider {
  readonly id = "acme";

  constructor(
    private readonly toolCalls: ApprovalAwareToolCallCoordinator<AcmeContinuation>,
  ) {}

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.event === "approval.required") return event as ApprovalRequiredEvent;
      if (event.event === "message.completed" && "message" in event && event.message) {
        return event.message;
      }
    }
    throw new Error("Acme provider did not produce a terminal response.");
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    if (!options.runId || !options.toolExecutionContext) {
      yield completedMessage(options, "The Acme fixture requires a GAIA Run context.", 1);
      return;
    }

    const source = options.approvalResumeCheckpoint
      ? this.toolCalls.resume({
          checkpoint: options.approvalResumeCheckpoint,
          model: options.model,
          selectedTools: options.tools ?? [],
          context: options.toolExecutionContext,
          abortSignal: options.abortSignal,
        })
      : this.toolCalls.execute({
          runId: options.runId,
          userId: options.userId,
          model: options.model,
          baseMessageCount: options.messages.length,
          selectedTools: options.tools ?? [],
          calls: selectedFixtureCalls(options),
          continuation: { responseId: `acme-${options.runId}` },
          context: options.toolExecutionContext,
          abortSignal: options.abortSignal,
        });

    let sequence = 1;
    for await (const event of source) {
      if (event.kind === "tool_invocation") {
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: event.toolInvocation,
          sequence_number: sequence++,
        };
      } else if (event.kind === "approval_required") {
        yield { ...event.event, sequence_number: sequence++ };
        return;
      } else {
        yield completedMessage(options, formatOutcomes(event.outcomes), sequence++);
        return;
      }
    }
  }

  supportsAssistantMediaContext(): boolean {
    return false;
  }

  async getModels(): Promise<LLMInfo[]> {
    return [{
      id: "acme/approval-fixture",
      providerModel: "approval-fixture",
      displayName: "Acme Approval Fixture",
      provider: this.id,
      type: "llm",
      supportsTools: true,
    }];
  }

  async isValidModel(model: string): Promise<boolean> {
    return model === "acme/approval-fixture";
  }
}

function selectedFixtureCalls(options: LLMResponseOptions): ProviderToolCall[] {
  const selected = new Set((options.tools ?? []).map(tool => tool.name));
  const calls: ProviderToolCall[] = [{
    providerCallId: "acme-safe-1",
    toolName: "approval_safe_context_lookup",
    arguments: { query: "approval runtime status" },
  }, {
    providerCallId: "acme-gated-1",
    toolName: "approval_required_send_message",
    arguments: { recipient: "demo@example.test", body: "Approval-aware hello" },
  }];
  const available = selected.has("external-approval-example")
    ? calls
    : calls.filter(call => selected.has(call.toolName));
  if (available.length === 0) {
    throw new TypeError("Select at least one Acme fixture tool for this example.");
  }
  return available;
}

function completedMessage(
  options: LLMResponseOptions,
  text: string,
  sequence: number,
): LLMExecutionEvent {
  const message: Message<MessageContentInput> = {
    role: "assistant",
    conversationId: options.conversationId ?? undefined,
    content: [{ type: "text", text }],
  };
  return {
    event: "message.completed",
    type: "message.completed",
    sequence_number: sequence,
    message,
  };
}

function formatOutcomes(outcomes: readonly ProviderToolCallOutcome[]): string {
  return outcomes.map(outcome => (
    `${outcome.providerCallId}: ${outcome.status} (${outcome.outcome})`
  )).join("\n");
}
