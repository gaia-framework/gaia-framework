import { ChatMessageMapper } from "../ChatMessageMapper.js"
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import { ChatCompletionContentPart, ChatCompletionMessage } from "../../../models/chat/index.js";
import { isResolvedImageContentItem, isProviderInputTextContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { injectable } from "inversify";
import { normalizeProviderImageUrl } from "../normalizeProviderImageUrl.js";

@injectable()
export class ChatCompletionMessageMapper implements ChatMessageMapper<ChatCompletionMessage> {
  constructor(
  ) { }

  convertFromMessage(message: Message<LLMInputContentItem>): ChatCompletionMessage {
    let content: Array<ChatCompletionContentPart> = [];

    let textInput = message.content.filter(isProviderInputTextContentItem);
    let imageInput = message.content.filter(isResolvedImageContentItem);

    // only add imagesContent if the message is from the user, since assistant
    // messages don't support iamge_url content
    let imagesContent: any = [];
    if (imageInput && imageInput.length > 0 && message.role === "user") {
      imagesContent = imageInput.map((contentItem) => {
        return {
          type: 'image_url',
          image_url: {
            url: normalizeProviderImageUrl(contentItem.url),
            detail: 'high'
          }
        }
      });
    }

    content.push(
      ...(textInput && textInput.length > 0
        ? textInput.map((contentItem) => ({
          type: 'text' as const,
          text: contentItem.text
        }))
        : [{ type: 'text' as const, text: '' }]),
      ...imagesContent
    );

    return {
      content,
      role: message.role as any
    }
  }

  convertToMessage(
    message: ChatCompletionMessage,
    conversationId?: string
  ): Message<MessageContentInput> {
    let newContent: MessageContentInput[] = [];

    if (typeof message.content === 'string') {
      newContent.push({
        type: 'text',
        text: message.content
      });
    } else if (Array.isArray(message.content)) {
      const results = message.content.reduce((acc, block) => {
        if (block.type === 'text' && block.text) {
          acc.content.push({
            type: 'text',
            text: block.text
          })
        } else if (block.type === 'image_url' && block.image_url.url) {
          acc.content.push({
            type: 'image',
            url: block.image_url.url
          });
        }

        return acc;
      }, {
        content: [] as MessageContentInput[]
      });

      newContent = results.content;
    }

    return {
      content: newContent,
      role: message.role as any,
      conversationId
    }
  }
}
