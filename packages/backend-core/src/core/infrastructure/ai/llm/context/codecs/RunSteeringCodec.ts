import type Anthropic from '@anthropic-ai/sdk';
import type { Content } from '@google/genai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import type { LLMInputContentItem, Message } from '../../../../../domain/models/messages/Message.js';
import type { RunApprovalProvider } from '../../../../../domain/models/runs/RunApproval.js';

/** Encode only user text. Never place a direction inside a tool result or a system message. */
export function steeringUserMessage(provider: RunApprovalProvider, text: string) {
  switch (provider) {
    case 'google_generate_content':
    case 'vertex_generate_content':
      return { role: 'user', parts: [{ text }] } satisfies Content;
    case 'openai_responses':
      return { type: 'message', role: 'user', content: text } satisfies ResponseInputItem;
    case 'anthropic_messages':
      return { role: 'user', content: text } satisfies Anthropic.Messages.MessageParam;
    case 'chat_completions':
      return { role: 'user', content: text } satisfies ChatCompletionMessageParam;
    default: {
      // Only the canonical adapter entry point uses GAIA messages for external providers.
      const external: `external:${string}` = provider;
      if (!external.startsWith('external:')) throw new TypeError('Unknown steering provider');
      return { role: 'user', content: [{ type: 'text', text }] } satisfies Message<LLMInputContentItem>;
    }
  }
}
