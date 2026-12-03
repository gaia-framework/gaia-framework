import { LLMInputContentItem, Message } from "../../../domain/models/messages/Message.js";
import { ChatMessageTransformer } from "../../transformers/ChatMessageTransformer.js";
import { ChatMessageMapper } from "./ChatMessageMapper.js";

export async function transformAndMapMessages<TInput, TOutput>(
  messages: readonly Message<LLMInputContentItem>[],
  transformer: ChatMessageTransformer,
  mapper: ChatMessageMapper<TInput, TOutput>,
): Promise<TInput[]> {
  const transformedMessages = await Promise.all(
    messages.map(message => transformer.transformChatMessage(message)),
  );

  return transformedMessages.map(message => mapper.convertFromMessage(message));
}
