import type { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import sharp from "sharp";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import type { LLMInputContentItem, Message } from "../../../../../domain/models/messages/Message.js";
import { normalizeProviderImageUrl, parseProviderInlineImage } from "../../../../mappers/chat/normalizeProviderImageUrl.js";
import { readNormalizedReasoning } from "../local/LocalLLMChatProviderService.js";

export async function validateZaiImage(value: string) {
  if (/^https?:\/\//i.test(value) && URL.canParse(value)) return;
  const { mimeType, data } = parseProviderInlineImage(value);
  if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/jpg")
    throw createAIExecutionFailure("unsupported_media_input");
  if (Buffer.byteLength(data, "base64") >= 5 * 1024 * 1024)
    throw createAIExecutionFailure("media_input_too_large");

  const metadata = await sharp(Buffer.from(data, "base64")).metadata().catch(() => undefined);
  if (!metadata || !["png", "jpeg"].includes(metadata.format)) throw createAIExecutionFailure("unsupported_media_input");
  if (metadata.width > 6000 || metadata.height > 6000) throw createAIExecutionFailure("media_input_too_large");
}

function videoUrl(value: string | Uint8Array | undefined) {
  if (value instanceof Uint8Array && value.byteLength) return "data:video/mp4;base64," + Buffer.from(value).toString("base64");
  if (typeof value === "string" && /^data:video\/mp4;base64,.+/i.test(value)) return value;
  throw createAIExecutionFailure("unsupported_media_input");
}

type ZaiPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } };

export class ZaiChatMessageMapper extends OpenAIChatMessageMapper {
  override convertFromMessage(message: Message<LLMInputContentItem>): ChatCompletionMessageParam {
    if (message.role !== "user") return super.convertFromMessage(message);

    // Preserve interleaved instructions, images and clips. The SDK lacks the video_url extension.
    const content: ZaiPart[] = [];
    for (const part of message.content) {
      if (part.type === "text") content.push({ type: "text", text: part.text });
      if (part.type === "image") content.push({ type: "image_url", image_url: { url: normalizeProviderImageUrl(part.url) } });
      if (part.type === "video") content.push({ type: "video_url", video_url: { url: videoUrl(part.url) } });
    }
    if (content.every(part => part.type === "text")) {
      return { role: "user", content: content.map(part => part.text).join("\n") };
    }
    return { role: "user", content } as ChatCompletionMessageParam;
  }
}

export function toZaiMessage(message: ChatCompletionMessageParam): ChatCompletionMessageParam {
  if (message.role !== "assistant" && message.role !== "system") return message;
  const content = Array.isArray(message.content)
    ? message.content.map(part => part.type === "text" ? part.text : "").join("\n")
    : message.content;

  if (message.role === "system") return { role: "system", content: content ?? "" };
  // Only the active GAIA tool continuation carries provider reasoning.
  const reasoning = readNormalizedReasoning(message);
  const { reasoning: _reasoning, ...base } = message as typeof message & { reasoning?: string };
  return { ...base, content, ...(reasoning && { reasoning_content: reasoning }) };
}
