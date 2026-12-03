import type { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import type { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";

export interface AgentInvocationRequest {
  readonly userId: string;
  readonly model: string;
  readonly instructions: string;
  readonly input: string;
  readonly settings?: Readonly<LLMSettings>;
  readonly abortSignal?: AbortSignal;
  readonly outputFormat?: "json_object";
  readonly requireCompleteOutput?: boolean;
}

export interface AgentInvocationService {
  invoke(request: AgentInvocationRequest): Promise<Message<MessageContentInput>>;
}
