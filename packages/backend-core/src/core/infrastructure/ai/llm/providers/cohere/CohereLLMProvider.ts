import { executeCompatibleToolChat } from '../../execution/CompatibleToolChat.js';
import { ChatCompletionService } from '../../../../services/chat/ChatCompletionService.js';
import { providerOutputTokens, reserveContextSummary } from '../../execution/ModelRequestPolicy.js';
import { cohereUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { CONTEXT_SUMMARY_INSTRUCTIONS } from '../../context/PortableContextAdapter.js';
import { prepareProviderSingleCall } from '../../execution/ProviderChatExecution.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { inject, injectable } from "inversify";
import { CohereService } from "./CohereService.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { ChatCompletionMessageMapper } from "../../../../mappers/chat/default/ChatCompletionMessageMapper.js";
import type { ChatCompletionMessage } from "../../../../models/chat/messages/ChatCompletionMessage.js";
import type { Cohere } from "cohere-ai";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { LLMResponseOptions, type LLMResponse } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";

function nativeMessage({ role, content }: ChatCompletionMessage): Cohere.ChatMessageV2 {
  if (role === 'user') {
    return {
      role,
      content: typeof content === 'string' ? content : content.map(part => part.type === 'text'
        ? part
        : { type: 'image_url', imageUrl: { url: part.image_url.url, detail: 'high' } }),
    };
  }

  if (role !== 'system' && role !== 'assistant') throw createAIExecutionFailure('provider_request_rejected');
  const text = typeof content === 'string' ? content : content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
  return { role, content: text };
}

function assistantText(message: Cohere.AssistantMessageResponse): string {
  const text = message.content?.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  if (!text?.trim()) throw createAIExecutionFailure('llm_response_incomplete');

  return text;
}

@injectable()
export class CohereLLMProvider extends BaseLLMProvider {
  readonly id: string = 'cohere';

  supportsBoundedSubagentExecution(_model: string): boolean {
    return true;
  }

  constructor(
    @inject(CoreTypes.CohereService) private readonly cohereService: CohereService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.ChatCompletionMessageMapper) private readonly messageMapper: ChatCompletionMessageMapper,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ChatCompletionService) private readonly chat: ChatCompletionService,
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    const {
      messages,
      model,
      abortSignal,
    } = options;

    const mapped = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);
    const modelInfo = (await this.getModels()).find(info => info.id === model);
    if (modelInfo?.supportsTools && options.runId && (options.tools?.length || options.approvalResumeCheckpoint)) {
      return executeCompatibleToolChat(options, modelInfo, mapped, this.chat,
        'https://api.cohere.ai/compatibility/v1/chat/completions', this.configService.getString('ai.llm.providers.cohere.apiKey'));
    }

    const mappedMessages = await prepareProviderSingleCall<Cohere.ChatMessages[number]>({
      messages: mapped.map(nativeMessage),
      options,
      modelInfo,
      summaryMessage: text => ({ role: 'assistant', content: text }),
      summarize: async (history, maxTokens, signal) => {
        const settle = await reserveContextSummary(maxTokens, options.toolExecutionContext);
        const result = await this.cohereService.performRequest([
          { role: 'system', content: CONTEXT_SUMMARY_INSTRUCTIONS }, ...history,
        ], model, undefined, signal, { ...options.settings, maxTokens });

        await settle?.(cohereUsage(result));

        return assistantText(result.message);
      },
    });
    const response = await this.cohereService.performRequest(mappedMessages, model, undefined, abortSignal, {
      ...options.settings,
      maxTokens: providerOutputTokens(modelInfo, options.settings?.maxTokens, options.toolExecutionContext),
    });

    await options.toolExecutionContext?.onModelUsage?.(cohereUsage(response));
    return {
      role: 'assistant',
      content: [{ type: 'text', text: assistantText(response.message) }],
    };
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.cohere.enabled')) {
      return [];
    }
    return this.cohereService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.cohere.enabled')) {
      return false;
    }
    return this.cohereService.isValidModel(model);
  }
}
