import { injectable } from "inversify";
import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { BasicChatMessage } from "../../../models/chat/messages/BasicChatMessage.js";
import { LLMInputContentItem, Message } from "../../../../domain/models/messages/Message.js";
import { isProviderInputTextContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { createAIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";

@injectable()
export class BasicChatMessageMapper implements ChatMessageMapper<BasicChatMessage> {
  convertFromMessage(message: Message<LLMInputContentItem>) {
    if (message.role === "user" && message.content.some(item => item.type === "image")) {
      throw createAIExecutionFailure("unsupported_media_input");
    }
    const textInput = message.content.find(isProviderInputTextContentItem);
    if (textInput) {
      const text = textInput.text ?? "";
      return new BasicChatMessage(text, message.role as any);
    }

    return new BasicChatMessage("", message.role as any);
  }
  
  convertToMessage(message: any, conversationId?: string): Message {
    if (typeof message.content === 'string') {
      return {
        role: message.role,
        content: [{
          type: 'text',
          text: message.content
        }],
        conversationId: conversationId
      }
    }

    return {
      role: message.role,
      content: message.content,
      conversationId: conversationId
    };
  }
}
