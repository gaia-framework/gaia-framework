import type { ContentBlock, ImageFormat, Message, SystemContentBlock } from '@aws-sdk/client-bedrock-runtime';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import type { BedrockModel } from './BedrockCatalog.js';

function textBlocks(content: ChatCompletionMessageParam['content'], model: BedrockModel): ContentBlock[] {
  if (typeof content === 'string') return content.trim() ? [{ text: content }] : [];

  return (content ?? []).flatMap((part): ContentBlock[] => {
    if (part.type === 'text') return part.text.trim() ? [{ text: part.text }] : [];
    if (part.type !== 'image_url') throw createAIExecutionFailure('provider_request_rejected');

    const match = /^data:image\/(jpeg|png|gif|webp);base64,([a-z\d+/=]+)$/i.exec(part.image_url.url);
    if (!match || !model.imageFormats.includes(match[1].toLowerCase())) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    return [
      {
        image: {
          format: match[1].toLowerCase() as ImageFormat,
          source: { bytes: Buffer.from(match[2], 'base64') },
        },
      },
    ];
  });
}

export function bedrockMessages(history: readonly ChatCompletionMessageParam[], model: BedrockModel) {
  const messages: Message[] = [];
  const system: SystemContentBlock[] = [];

  for (const message of history) {
    if (message.role === 'system' || message.role === 'developer') {
      const parts = textBlocks(message.content, model);

      for (const part of parts) if (part.text) system.push({ text: part.text });

      continue;
    }
    if (message.role === 'function') throw createAIExecutionFailure('provider_request_rejected');

    const role = message.role === 'assistant' ? 'assistant' : 'user';
    let blocks = textBlocks(message.content, model);
    if (message.role === 'tool') {
      blocks = [
        {
          toolResult: {
            toolUseId: message.tool_call_id,
            content: [{ text: blocks.map((b) => b.text).join('\n') || 'null' }],
          },
        },
      ];
    }
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) {
        if (call.type !== 'function') throw createAIExecutionFailure('provider_request_rejected');

        blocks.push({
          toolUse: {
            toolUseId: call.id,
            name: call.function.name,
            input: JSON.parse(call.function.arguments),
          },
        });
      }
    }
    if (!blocks.length) continue;

    const previous = messages.at(-1);
    if (previous?.role === role) previous.content!.push(...blocks);
    else messages.push({ role, content: blocks });
  }

  return { messages, ...(system.length && { system }) };
}
