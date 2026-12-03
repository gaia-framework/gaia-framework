import { hasMediaRetrievalTools } from '../../context/MediaRetrievalAvailability.js';
import { chatCompletionUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { contextSummaryOutputCap, delegatedOutputCap, modelRequestOptions, reserveContextSummary } from "../../execution/ModelRequestPolicy.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { groqModelInfo } from "./GroqConfig.js";
import { inject, injectable } from "inversify";
import Groq from "groq-sdk";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import CoreTypes from "../../../../di/types.js";
import { ChatCompletionCreateParamsNonStreaming, ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { Stream } from "groq-sdk/lib/streaming.mjs";
import { ConfigService } from "@gaia-framework/config";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../context/PortableContextAdapter.js';
import { createChatContextCodec } from '../../context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../../context/counting/ChatContextTokenEstimator.js';
import { RunContextManagementError } from '../../../../../domain/errors/RunContextManagementError.js';

@injectable()
export class GroqService {
  private readonly groq: Groq;
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.modelMap = new Map(groqModelInfo.map(model => [model.id, model]));
    this.groq = new Groq({ apiKey: this.configService.getString('ai.llm.providers.groq.apiKey') });
  }

  async getChatCompletion(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<ChatCompletion> {
    const isGroqModel = (model.startsWith('groq/'));
    if (!isGroqModel) {
      throw new Error(`Model ${model} is not a Groq model`);
    }

    const isLlavaModel = (model.startsWith('groq/llava'));
    const modelToUse = groqModelInfo.find((m) => m.id === model)?.providerModel ?? 'mixtral-8x7b-32768';
    const apiMessages = isLlavaModel ? [messages[messages.length - 1]] : messages;

    const params: ChatCompletionCreateParamsNonStreaming = {
      messages: [...apiMessages],
      model: modelToUse,
      max_completion_tokens: delegatedOutputCap(settings?.maxTokens, toolExecutionContext),

    };

    if (!isLlavaModel) {
      params.tools = this.toolProcessor.toTools(tools) as Groq.Chat.Completions.ChatCompletionTool[];
    }

    const chatCompletion: Groq.Chat.ChatCompletion = await this.groq.chat.completions.create(
      params,
      modelRequestOptions(abortSignal, toolExecutionContext),
    );
    return validateChatCompletionResponse(chatCompletion);
  }

  async getChatCompletionStream(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<Stream<Groq.Chat.Completions.ChatCompletionChunk>> {
    const isGroqModel = (model.startsWith('groq/'));
    if (!isGroqModel) {
      throw new Error(`Model ${model} is not a Groq model`);
    }

    const isLlavaModel = (model.startsWith('groq/llava'));
    const modelToUse = groqModelInfo.find((m) => m.id === model)?.providerModel ?? 'mixtral-8x7b-32768';
    const apiMessages = isLlavaModel ? [messages[messages.length - 1]] : messages;

    const params: ChatCompletionCreateParamsStreaming = {
      messages: [...apiMessages],
      model: modelToUse,
      max_completion_tokens: delegatedOutputCap(settings?.maxTokens, toolExecutionContext),
      stream: true

    };

    if (!isLlavaModel) {
      params.tools = this.toolProcessor.toTools(tools) as Groq.Chat.Completions.ChatCompletionTool[];
    }

    const chatCompletionStream = this.groq.chat.completions.create(
      params,
      modelRequestOptions(abortSignal, toolExecutionContext),
    );
    return chatCompletionStream;
  }

  createContextAdapter(model: string, tools?: readonly ToolReference[] | null, context?: ToolExecutionContext, settings?: LLMSettings | null) {
    const info = this.modelMap.get(model);
    const maxTokens = delegatedOutputCap(settings?.maxTokens, context)
      ?? Math.min(info?.maxOutputTokens ?? 8192, info?.defaultSettings?.maxTokens ?? 8192);
    const summaryInput = (history: readonly ChatCompletionMessageParam[]): ChatCompletionMessageParam[] => [
      { role: 'system', content: CONTEXT_SUMMARY_INSTRUCTIONS },
      ...history,
      { role: 'user', content: 'Return the historical summary JSON now.' },
    ];

    return new PortableContextAdapter<ChatCompletionMessageParam>(
      info?.maxContextLength,
      maxTokens,
      createChatContextCodec<ChatCompletionMessageParam>(text => ({ role: 'assistant', content: text })),
      {
        mediaRetrievalAvailable: hasMediaRetrievalTools(this.toolProcessor.toTools(tools)),
        countTokens: messages => Promise.resolve(estimateChatRequestTokens({ messages, model: info?.providerModel, tools: this.toolProcessor.toTools(tools) })),
        maxSummaryOutputTokens: contextSummaryOutputCap(info?.maxOutputTokens, maxTokens, context),
        countSummaryTokens: history => Promise.resolve(estimateChatRequestTokens({
          messages: summaryInput(history),
          model: info?.providerModel,
          max_completion_tokens: info?.maxOutputTokens,
        })),
        summarize: async (history, maxTokens, signal) => {
          const settle = await reserveContextSummary(maxTokens, context);
          const response = await this.getChatCompletion(summaryInput(history), model, [], { maxTokens }, signal, context);

          await settle?.(chatCompletionUsage(response.usage));
          const choice = response.choices[0];

          if (choice?.finish_reason !== 'stop' || choice.message.tool_calls?.length) {
            throw new RunContextManagementError('invalid_compaction');
          }

          return choice.message.content ?? '';
        },
      },
    );
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return groqModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }

    return groqModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
