import { observeChatCompletion, observeChatStream } from '../../../../../services/chat/InferenceObservation.js';
import { hasMediaRetrievalTools } from '../../../context/MediaRetrievalAvailability.js';
import { chatCompletionUsage } from '../../../../../services/chat/ProviderRequestUsage.js';
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import { contextSummaryOutputCap, providerOutputTokens, modelRequestOptions, reserveContextSummary } from "../../../execution/ModelRequestPolicy.js";
import { inject, injectable } from "inversify";
import { openaiModelInfo } from "../OpenAIConfig.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { LLMInfo } from "../../../../../../domain/models/llms/LLMInfo.js";
import { LLMSettings } from "../../../../../../domain/models/llms/LLMSettings.js";
import { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import CoreTypes from "../../../../../di/types.js";
import OpenAI from "openai";
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../context/PortableContextAdapter.js';
import { chatContextCodec } from '../../../context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../../../context/counting/ChatContextTokenEstimator.js';
import { RunContextManagementError } from '../../../../../../domain/errors/RunContextManagementError.js';
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { ChatCompletion } from "../../../../../models/chat/completions/ChatCompletion.js";
import { readFetchChatCompletionResponse } from "../../../../../models/chat/completions/FetchChatCompletionResponse.js";

@injectable()
export class OpenAIChatCompletionsService {
  private readonly API_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.OpenAI) private readonly client: OpenAI,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.modelMap = new Map(openaiModelInfo.map(model => [model.id, model]));
  }

  async getChatCompletion(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<ChatCompletion> {
    const chatCompletion = await this.getResponse(
      messages,
      model,
      tools,
      settings,
      abortSignal,
      toolExecutionContext,
    );
    return chatCompletion;
  }

  createContextAdapter(model: string, tools?: readonly ToolReference[] | null, settings?: LLMSettings | null, context?: ToolExecutionContext) {
    const info = this.modelMap.get(model);
    const maxTokens = providerOutputTokens(info, settings?.maxTokens, context);
    const summaryInput = (history: readonly ChatCompletionMessageParam[]): ChatCompletionMessageParam[] => [
      { role: 'system', content: CONTEXT_SUMMARY_INSTRUCTIONS },
      ...history,
      { role: 'user', content: 'Return the historical summary JSON now.' },
    ];

    return new PortableContextAdapter(
      info?.maxContextLength,
      maxTokens,
      chatContextCodec,
      {
        mediaRetrievalAvailable: hasMediaRetrievalTools(this.getRequestBody([], model, tools, settings).tools),
        countTokens: items => Promise.resolve(estimateChatRequestTokens(this.getRequestBody(items, model, tools, settings), info?.providerModel)),
        maxSummaryOutputTokens: contextSummaryOutputCap(info?.maxOutputTokens, maxTokens, context),
        countSummaryTokens: history => Promise.resolve(estimateChatRequestTokens(
          this.getRequestBody(summaryInput(history), model, [], { maxTokens: info?.maxOutputTokens }),
          info?.providerModel,
        )),
        summarize: async (history, maxTokens, signal) => {
          const settle = await reserveContextSummary(maxTokens, context);
          const result = await observeChatCompletion(model,
            () => this.getChatCompletion(summaryInput(history), model, [], { maxTokens }, signal, context), signal);

          await settle?.(chatCompletionUsage(result.usage));
          const choice = result.choices[0];

          if (choice?.finish_reason !== 'stop' || choice.message.tool_calls?.length) {
            throw new RunContextManagementError('invalid_compaction');
          }

          return choice.message.content ?? '';
        },
      },
    );
  }

  async getChatCompletionStream(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ) {
    const body = this.getRequestBody(messages, model, tools, { ...settings, maxTokens: providerOutputTokens(this.modelMap.get(model), settings?.maxTokens, toolExecutionContext) });
    return observeChatStream(model, () => this.client.chat.completions.create(
      { ...body, stream: true, stream_options: { include_usage: true } } as OpenAI.Chat.ChatCompletionCreateParamsStreaming,
      modelRequestOptions(abortSignal, toolExecutionContext),
    ), abortSignal);
  }

  private async getResponse(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<ChatCompletion> {
    this.loggerService.info('Sending OpenAI chat request.');

    const body = this.getRequestBody(messages, model, tools, { ...settings, maxTokens: providerOutputTokens(this.modelMap.get(model), settings?.maxTokens, toolExecutionContext) });

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.configService.getString('ai.llm.providers.openai.apiKey')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    return readFetchChatCompletionResponse(await fetch(this.API_ENDPOINT, options));
  }

  private getRequestBody(
    messages: readonly ChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
  ) {
    const modelInfo = this.modelMap.get(model);
    if (!modelInfo?.providerModel) {
      throw new Error(`Model ${model} not found`);
    }

    const modelToUse = modelInfo.providerModel;

    let messagesToUse = messages;
    if (modelToUse.startsWith('o1-preview') || modelToUse.startsWith('o1-mini')) {
      // O1 models don't support tools, overriding penalties, n, or temperature
      // Neither supports system messages
      const messagesToUse = messages.filter((message) => message.role !== 'system');
      return {
        model: modelToUse,
        messages: messagesToUse,
        max_completion_tokens: settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens
      }
    }

    if (modelToUse.startsWith('chatgpt')) {
      // ChatGPT models don't support tools
      return {
        model: modelToUse,
        messages,
        max_completion_tokens: settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens,
        n: 1,
        frequency_penalty: settings?.frequencyPenalty ?? 0.0,
        presence_penalty: settings?.presencePenalty ?? 0.6,
        temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature
      }
    }

    if (modelToUse.startsWith('o1-2024')) {
      // Replace the system message, if any, with role Developer for o1 models
      messagesToUse = messages.map((message) => {
        if (message.role === 'system') {
          return { ...message, role: 'developer' as const };
        }
        return message;
      });

      const reasoningEffort = settings?.reasoningEffort
        ?? modelInfo.defaultSettings?.reasoningEffort
        ?? undefined;

      return {
        model: modelToUse,
        messages: messagesToUse,
        max_completion_tokens: settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens,
        tools: this.toolProcessor.toTools(tools),
        tool_choice: "auto",
        ...(reasoningEffort !== undefined && { reasoning_effort: reasoningEffort })
      }
    }

    if (modelToUse.includes('gpt-5')) {
      return {
        model: modelToUse,
        messages: messagesToUse,
        max_completion_tokens: settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens,
        n: 1,
        frequency_penalty: settings?.frequencyPenalty ?? 0.0,
        temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature,
        tools: this.toolProcessor.toTools(tools),
        tool_choice: "auto"
      }
    }

    return {
      model: modelToUse,
      messages: messagesToUse,
      max_completion_tokens: settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens,
      n: 1,
      frequency_penalty: settings?.frequencyPenalty ?? 0.0,
      presence_penalty: settings?.presencePenalty ?? 0.6,
      temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature,
      tools: this.toolProcessor.toTools(tools),
      tool_choice: "auto"
    }
  }

  async getModels(): Promise<LLMInfo[]> {
    return Promise.resolve(openaiModelInfo);
  }

  isValidModel(model: string) {
    return this.modelMap.has(model);
  }
}
