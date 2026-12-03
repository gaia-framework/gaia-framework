import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { injectable } from "inversify";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import Anthropic from "@anthropic-ai/sdk";
import { isProviderInputTextContentItem, isResolvedImageContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { parseProviderInlineImage } from "../normalizeProviderImageUrl.js";

@injectable()
export class ClaudeChatMessageMapper implements ChatMessageMapper<Anthropic.Messages.MessageParam> {
  convertFromMessage(message: Message<LLMInputContentItem>): Anthropic.Messages.MessageParam {
    let content: string | Array<Anthropic.Messages.ContentBlockParam> = [];

    let textInput = message.content.filter(isProviderInputTextContentItem);
    let imageInput = message.content.filter(isResolvedImageContentItem);

    if (textInput.length > 0) {
      for (let text of textInput) {
        content.push({ type: 'text', text: text.text! });
      }
    }

    if (imageInput.length > 0) {
      for (let image of imageInput) {
        const inlineImage = parseProviderInlineImage(image.url);
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: inlineImage.mimeType as Anthropic.Messages.Base64ImageSource["media_type"],
            data: inlineImage.data
          }
        });
      }
    }

    return {
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: content
    }
  }

  convertToMessage(message: Anthropic.Messages.MessageParam, conversationId?: string): Message<MessageContentInput> {
    let newContent: MessageContentInput[] = [];

    if (typeof message.content === 'string') {
      newContent.push({
        type: 'text',
        text: message.content
      });
    } else {
      // Use Array.prototype.reduce() to iterate through the array only once
      const results = message.content.reduce((acc, block) => {
        if (block.type === 'text' && block.text) {
          // Capture the text from TextContent
          acc.content.push({
            type: 'text',
            text: block.text
          })
        } else if (block.type === 'image') {
          if (block.source.type === 'url') {
            acc.content.push({
              type: 'image',
              url: block.source.url
            })
          } else if (block.source.type === 'base64') {
            // Handle base64 image data
            acc.content.push({
              type: 'image',
              url: `data:${block.source.media_type};base64,${block.source.data}`
            })
          } else {
            throw new Error('Anthropic file images must be resolved before mapping to GAIA messages');
          }
        }

        return acc;
      }, {
        content: [] as MessageContentInput[],
      });

      newContent = results.content;
    }

    return {
      conversationId: conversationId,
      content: newContent,
      role: message.role as any
    };
  }
}
