import { createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import type { LLMInfo } from '../../../../domain/models/llms/LLMInfo.js';
import type { LLMResponseOptions } from '../../../../domain/ports/ai/llm/LLMProvider.js';
import { ChatCompletionMessage, ChatCompletionRoles } from '../../../models/chat/messages/ChatCompletionMessage.js';
import { gaiaChatCompletionMessageCodec, type GaiaChatCompletionProviderMessage } from '../../../models/chat/completions/GaiaChatCompletionMessageCodec.js';
import { readFetchChatCompletionResponse } from '../../../models/chat/completions/FetchChatCompletionResponse.js';
import type { ChatCompletionService } from '../../../services/chat/ChatCompletionService.js';
import { executeProviderChat } from './ProviderChatExecution.js';

export function executeCompatibleToolChat(
  options: LLMResponseOptions,
  model: LLMInfo,
  mappedMessages: readonly GaiaChatCompletionProviderMessage[],
  service: ChatCompletionService,
  endpoint: string,
  apiKey: string,
) {
  const messages = options.instructions
    ? [new ChatCompletionMessage(options.instructions, ChatCompletionRoles.System), ...mappedMessages]
    : [...mappedMessages];

  return executeProviderChat<GaiaChatCompletionProviderMessage>({
    options,
    messages,
    modelInfo: model,
    service,
    codec: gaiaChatCompletionMessageCodec,
    request: async (history, _model, tools, settings, signal) => {
      const definitions = service.getToolDefinitions(tools);
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.providerModel,
          messages: history,
          tools: definitions.length ? definitions : undefined,
          max_tokens: settings?.maxTokens,
          temperature: settings?.temperature,
          top_p: settings?.topP,
        }),
        signal,
      });

      return readFetchChatCompletionResponse(response);
    },
    toMessage: message => {
      if (!message.content?.trim()) throw createAIExecutionFailure('llm_response_incomplete');

      return {
        role: 'assistant',
        content: [{ type: 'text', text: message.content }],
        conversationId: options.conversationId ?? undefined,
      };
    },
  });
}
