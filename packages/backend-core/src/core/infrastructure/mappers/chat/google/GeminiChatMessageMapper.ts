import { ChatMessageMapper } from "../ChatMessageMapper.js";
import { injectable } from "inversify";
import { LLMInputContentItem, Message, MessageContentInput } from "../../../../domain/models/messages/Message.js";
import { Content, Part } from "@google/genai";
import { isProviderInputTextContentItem, isResolvedImageContentItem } from "../../../../domain/models/messages/ContentItemGuards.js";
import { parseProviderInlineImage } from "../normalizeProviderImageUrl.js";

export const GEMINI_REPLAY_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

@injectable()
export class GeminiChatMessageMapper implements ChatMessageMapper<Content> {
  convertFromMessage(message: Message<LLMInputContentItem>): Content {
    let parts: Part[] = [];

    let textInput = message.content.filter(isProviderInputTextContentItem);
    let imageInput = message.content.filter(isResolvedImageContentItem);

    const role = message.role === "user" ? "user" : "model";
    const replaySignature = role === "model"
      ? GEMINI_REPLAY_THOUGHT_SIGNATURE
      : undefined;

    if (textInput.length > 0) {
      for (let text of textInput) {
        parts.push({
          text: text.text!,
          ...(replaySignature ? { thoughtSignature: replaySignature } : {}),
        });
      }
    }

    if (imageInput.length > 0) {
      for (let image of imageInput) {
        const inlineImage = parseProviderInlineImage(image.url);
        parts.push({
          inlineData: {
            mimeType: inlineImage.mimeType,
            data: inlineImage.data
          },
          ...(replaySignature ? { thoughtSignature: replaySignature } : {}),
        });
      }
    }

    for (const item of message.content) {
      if (item.type !== 'video') continue;
      if (!item.mediaId || typeof item.url !== 'string' || !item.url.startsWith('data:video/mp4;base64,')) {
        throw new Error('Gemini video input requires an owned MP4 attachment.');
      }

      parts.push({ inlineData: { mimeType: 'video/mp4', displayName: item.mediaId,
        data: item.url.slice('data:video/mp4;base64,'.length) } });
    }

    return {
      parts: parts,
      role: role
    }
  }

  convertToMessage(message: Content, conversationId?: string): Message<MessageContentInput> {
    // Grab text from message object and add images if they exist
    const results = message.parts?.reduce((acc, block) => {
      if (block.thought) {
        acc.content.push({
          type: 'reasoning_text',
          text: block.text || '',
        });
      } else if (block.text) {
        acc.content.push({
          type: 'text',
          text: block.text
        })
      } else if (block.inlineData && block.inlineData.data) {
        acc.content.push({
          type: 'image',
          url: `data:${block.inlineData.mimeType ?? "image/png"};base64,${block.inlineData.data}`
        })
      }
      return acc;
    }, {
      content: [] as MessageContentInput[]
    });

    const role: Message<MessageContentInput>["role"] = message.role === "model"
      ? "assistant"
      : "user";
    return {
      conversationId: conversationId,
      content: results?.content || [],
      role,
    };
  }
}
