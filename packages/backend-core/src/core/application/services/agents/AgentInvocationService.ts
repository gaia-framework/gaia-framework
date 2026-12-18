import type { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import type { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import type { LLMResponseOptions } from "../../../domain/ports/ai/llm/LLMProvider.js";

export interface AgentInvocationRequest {
  readonly userId: string;
  readonly model: string;
  readonly instructions: string;
  readonly input: string;
  readonly settings?: Readonly<LLMSettings>;
  readonly abortSignal?: AbortSignal;
  readonly outputFormat?: "json_object";
  /** Constrain capable models only. Callers must still prompt for and validate the result. */
  readonly preferredOutputSchema?: LLMResponseOptions["outputSchema"];
  /** Require a model that can run without implicit provider tools. */
  readonly requireToolFreeCompletion?: boolean;
  readonly requireCompleteOutput?: boolean;
}

export interface AgentInvocationService {
  invoke(request: AgentInvocationRequest): Promise<Message<MessageContentInput>>;
}
