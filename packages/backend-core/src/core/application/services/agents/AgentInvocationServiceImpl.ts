import { inject, injectable } from "inversify";
import { CoreApplicationTypes } from "../../di/types.js";
import type { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import type { LLMProviderRegistry } from "../../../domain/ports/ai/llm/LLMProviderRegistry.js";
import type { AgentInvocationRequest, AgentInvocationService } from "./AgentInvocationService.js";

@injectable()
export class AgentInvocationServiceImpl implements AgentInvocationService {
  constructor(
    @inject(CoreApplicationTypes.LLMProviderRegistry)
    private readonly providers: LLMProviderRegistry,
  ) {}

  async invoke(request: AgentInvocationRequest): Promise<Message<MessageContentInput>> {
    const provider = await this.providers.getLlmProviderForModel(request.model);
    if (request.requireToolFreeCompletion && !provider.supportsToolFreeCompletion?.(request.model)) {
      throw new Error("Agent invocation requires a tool-free model");
    }
    const schema = request.preferredOutputSchema;
    const response = await provider.getResponse({
      model: request.model,
      userId: request.userId,
      instructions: request.instructions,
      settings: request.settings,
      messages: [{
        role: "user",
        content: [{ type: "text", text: request.input }],
      }],
      tools: request.requireToolFreeCompletion ? [] : null,
      conversationId: null,
      abortSignal: request.abortSignal,
      ...(schema && provider.supportsStructuredOutput?.(request.model)
        ? { outputSchema: schema, requireCompleteOutput: true }
        : { outputFormat: request.outputFormat, requireCompleteOutput: request.requireCompleteOutput }),
    });
    if (!("role" in response)) throw new Error("Agent invocation cannot pause for tool approval");
    return response;
  }
}
