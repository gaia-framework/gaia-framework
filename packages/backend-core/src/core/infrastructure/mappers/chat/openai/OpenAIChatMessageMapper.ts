import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { injectable } from "inversify";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import {
  ChatCompletionAssistantMessageParam,
  ChatCompletionContentPartImage,
  ChatCompletionContentPartText,
  ChatCompletionMessageParam,
} from "openai/resources/index.mjs";
import { isResolvedImageContentItem, isProviderInputTextContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { normalizeProviderImageUrl } from "../normalizeProviderImageUrl.js";

@injectable()
export class OpenAIChatMessageMapper implements ChatMessageMapper<ChatCompletionMessageParam, ChatCompletionAssistantMessageParam> {

  convertFromMessage(message: Message<LLMInputContentItem>): ChatCompletionMessageParam {
    const textInput = message.content.filter(isProviderInputTextContentItem);
    const imageInput = message.content.filter(isResolvedImageContentItem);

    // only add imagesContent if the message is from the user, since assistant
    // messages don't support iamge_url content
    const imagesContent: ChatCompletionContentPartImage[] = message.role === "user"
      ? imageInput.map((contentItem): ChatCompletionContentPartImage => {
        return {
          type: 'image_url',
          image_url: {
            url: normalizeProviderImageUrl(contentItem.url),
            detail: 'high'
          }
        };
      })
      : [];

    const textContent: ChatCompletionContentPartText[] = textInput.length > 0
      ? textInput.map((contentItem): ChatCompletionContentPartText => ({
            type: 'text' as const,
            text: contentItem.text
          }))
      : [{ type: 'text', text: '' }];

    if (message.role === 'user') {
      return { role: 'user', content: [...textContent, ...imagesContent] };
    }

    if (message.role === 'system') {
      return { role: 'system', content: textContent };
    }

    return { role: 'assistant', content: textContent };
  }

  convertToMessage(
    message: ChatCompletionAssistantMessageParam,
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
        }

        return acc;
      }, {
        content: [] as MessageContentInput[]
      });

      newContent = results.content;
    }

    return {
      content: newContent,
      role: 'assistant',
      conversationId
    }
  }
}
