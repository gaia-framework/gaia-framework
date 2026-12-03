import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { injectable } from "inversify";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import {
  EasyInputMessage,
  ResponseInputImage,
  ResponseInputMessageContentList,
  ResponseInputText,
  ResponseOutputItem,
} from "openai/resources/responses/responses.js";
import { isResolvedImageContentItem, isProviderInputTextContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { normalizeProviderImageUrl } from "../normalizeProviderImageUrl.js";

@injectable()
export class OpenAIResponsesApiMessageMapper implements ChatMessageMapper<EasyInputMessage, ResponseOutputItem> {
  convertFromMessage(message: Message<LLMInputContentItem>): EasyInputMessage {
    const textInput = message.content.filter(isProviderInputTextContentItem);
    const imageInput = message.content.filter(isResolvedImageContentItem);

    if (message.role !== 'user') {
      return {
        content: textInput.map(contentItem => contentItem.text).join('\n'),
        role: message.role,
        type: 'message',
      };
    }

    const imagesContent: ResponseInputImage[] = imageInput
      .map((contentItem): ResponseInputImage => {
        return {
          type: 'input_image',
          detail: 'high',
          image_url: normalizeProviderImageUrl(contentItem.url)
        };
      });

    const textContent: ResponseInputText[] = textInput.length > 0
      ? textInput.map((contentItem): ResponseInputText => ({
          type: 'input_text',
          text: contentItem.text
        }))
      : [{
          type: 'input_text',
          text: ""
        }];

    const content: ResponseInputMessageContentList = [...textContent, ...imagesContent];

    return {
      content,
      role: 'user',
      type: 'message',
    };
  }

  convertToMessage(
    output: Array<ResponseOutputItem>,
    conversationId?: string
  ): Message<MessageContentInput> {
    let newContent: MessageContentInput[] = [];

    for (const item of output) {
      if (item.type === 'message' && Array.isArray(item.content)) {
        if (item.phase === 'commentary') {
          continue;
        }

        // Dealing with ResponseOutputMessage
        const results = item.content.reduce((acc, block) => {
          if (block.type === 'output_text' && block.text) {
            acc.push({
              type: 'text',
              text: block.text
            });
          }
          return acc;
        }, [] as MessageContentInput[]);

        newContent.push(...results);
      }

      if (item.type === 'reasoning' && Array.isArray(item.summary)) {
        // Dealing with ResponseOutputReasoning
        const summaryContent = item.summary.reduce((acc, block) => {
          if (block.type === 'summary_text' && block.text) {
            acc.push({
              type: 'reasoning_text',
              text: block.text
            });
          }
          return acc;
        }, [] as MessageContentInput[]);

        newContent.push(...summaryContent);
      }
    }

    if (newContent.length === 0) {
      // If no content was added, return a default message  
      return {
        content: [{
          type: 'text',
          text: "No response content from OpenAI."
        }],
        role: 'assistant',
        conversationId
      }
    }

    return {
      content: newContent,
      role: 'assistant',
      conversationId
    }
  }
}
