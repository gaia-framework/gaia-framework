import { LLMInputContentItem, Message } from "../../../../../../domain/models/messages/Message.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import { LLMExecutionEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import { ChatMessageMapper } from "../../../../../mappers/chat/ChatMessageMapper.js";
import { ChatMessageTransformer } from "../../../../../transformers/ChatMessageTransformer.js";
import { transformAndMapMessages } from "../../../../../mappers/chat/transformAndMapMessages.js";

export abstract class BaseAzureModelHandler {
  protected async transformAndMapMessages<T>(
    messages: Message<LLMInputContentItem>[],
    transformer: ChatMessageTransformer,
    mapper: ChatMessageMapper<T, unknown>,
  ): Promise<T[]> {
    return transformAndMapMessages(messages, transformer, mapper);
  }

  abstract getResponse(options: LLMResponseOptions): Promise<LLMResponse>;

  getResponseStream?(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent>;

  getResponseEvents?(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent>;
}
