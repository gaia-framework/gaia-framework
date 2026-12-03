import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { injectable } from "inversify";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import { ChatCompletionContentPart, ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";
import { isResolvedImageContentItem, isProviderInputTextContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { normalizeProviderImageUrl } from "../normalizeProviderImageUrl.js";

@injectable()
export class GroqChatMessageMapper implements ChatMessageMapper<ChatCompletionMessageParam> {

  convertFromMessage(message: Message<LLMInputContentItem>): ChatCompletionMessageParam {
    let content: string | Array<ChatCompletionContentPart> = [];

    // With current version of Groq SDK, assistant message's content is string or null
    // and user message's content is a string or an array of content parts
    if (message.role === "assistant" && typeof message.content === "string") {
      return {
        content: message.content,
        role: message.role as any
      }
    }

    let textInput = message.content.filter(isProviderInputTextContentItem);
    let imageInput = message.content.filter(isResolvedImageContentItem);

    if (message.role === "assistant" && textInput.length > 0) {
      return {
        content: textInput[0].text,
        role: message.role as any
      }
    }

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
    message: ChatCompletionMessageParam,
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
