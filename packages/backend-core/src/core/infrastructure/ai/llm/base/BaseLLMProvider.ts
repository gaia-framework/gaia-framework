import { LLMInfo } from "../../../../domain/models/llms/LLMInfo.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { LLMResponseOptions, LLMProvider, LLMResponse } from "../../../../domain/ports/ai/llm/LLMProvider.js";
import { ChatMessageMapper } from "../../../mappers/chat/ChatMessageMapper.js";
import { ChatMessageTransformer } from "../../../transformers/ChatMessageTransformer.js";
import { transformAndMapMessages } from "../../../mappers/chat/transformAndMapMessages.js";

export abstract class BaseLLMProvider implements LLMProvider {
  abstract id: string;

  abstract getResponse(options: LLMResponseOptions): Promise<LLMResponse>;
  abstract getModels(): Promise<Array<LLMInfo>>;
  abstract isValidModel(model: string): Promise<boolean>;

  supportsToolFreeCompletion(_model: string): boolean {
    return true;
  }

  protected async transformAndMapMessages<T>(
    messages: Message<LLMInputContentItem>[],
    transformer: ChatMessageTransformer,
    mapper: ChatMessageMapper<T, unknown>,
  ): Promise<T[]> {
    return transformAndMapMessages(messages, transformer, mapper);
  }
}
