import { injectable } from "inversify";
import { ChatMessageTransformer } from "../ChatMessageTransformer.js";
import { LLMInputContentItem, Message } from "../../../domain/models/messages/Message.js";

@injectable()
export class DefaultChatMessageTransformer implements ChatMessageTransformer {
  constructor(
  ) { }

  async transformChatMessage(
    message: Message<LLMInputContentItem>,
  ): Promise<Message<LLMInputContentItem>> {
    return message;
  }
}
