import { hasMediaRetrievalTools } from '../../context/MediaRetrievalAvailability.js';
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { modelRequestOptions } from "../../execution/ModelRequestPolicy.js";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import Anthropic from '@anthropic-ai/sdk';
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { anthropicModelInfo } from "./AnthropicConfig.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import CoreTypes from "../../../../di/types.js";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { buildAnthropicMessagesTools } from "./AnthropicMessagesToolAdapter.js";
import { resolveAnthropicMaxTokens, resolveAnthropicSummaryOutputConfig, resolveAnthropicThinkingPolicy } from "./AnthropicThinkingPolicy.js";
import { anthropicStructuredOutputConfig } from './AnthropicStructuredOutputPolicy.js';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';
import { classifyAnthropicErrorForLogging } from "./AnthropicErrorPolicy.js";
import { collectAnthropicMessageStream, type AnthropicMessageStream } from "./AnthropicMessageStream.js";

@injectable()
export class AnthropicService {
  private readonly anthropic: Anthropic;
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.anthropic = new Anthropic({
      apiKey: this.configService.getString('ai.llm.providers.anthropic.apiKey'),
    });

    this.modelMap = new Map(anthropicModelInfo.map(model => [model.id, model]));
  }

  canRetrieveContextMedia(model: LLMInfo, tools?: readonly ToolReference[] | null): boolean {
    return model.supportsTools === true && hasMediaRetrievalTools(buildAnthropicMessagesTools(this.toolProcessor, tools));
  }

  async createMessage(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: string,
    instructions?: string | null,
    maxTokens?: number | null,
    abortSignal?: AbortSignal | null,
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<Anthropic.Messages.Message> {
    try {
      const modelInfo = this.modelMap.get(model);

      if (!modelInfo) {
        throw new Error(`Model ${model} not found`);
      }

      const thinkingPolicy = resolveAnthropicThinkingPolicy(modelInfo.providerModel, maxTokens, toolExecutionContext);

      return await collectAnthropicMessageStream(this.anthropic.messages.stream(
        {
          model: modelInfo.providerModel,
          max_tokens: resolveAnthropicMaxTokens(maxTokens, modelInfo.defaultSettings?.maxTokens, thinkingPolicy.minimumMaxTokens, toolExecutionContext),
          messages: [...messages],
          system: modelInfo.supportsInstructions ? instructions ?? undefined : undefined,
          thinking: thinkingPolicy.thinking,
          output_config: anthropicStructuredOutputConfig(modelInfo.id, modelInfo.providerModel, reasoningEffort, outputSchema),
        },
        modelRequestOptions(abortSignal, toolExecutionContext),
      ));

    } catch (error) {
      this.loggerService.error("Anthropic message request failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  async summarizeContext(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    instructions: string,
    maxTokens: number,
    signal?: AbortSignal,
    _toolExecutionContext?: ToolExecutionContext,
  ): Promise<Anthropic.Messages.Message> {
    // SDK non-streaming requests reject large output ceilings even when the actual summary is short.
    const stream = this.anthropic.messages.stream({
      model: model.providerModel,
      messages: [...messages],
      system: instructions,
      max_tokens: maxTokens,
      // No thinking mode on purpose: always-on Claude models reject an explicit disabled mode.
      output_config: resolveAnthropicSummaryOutputConfig(model.providerModel),
    }, { signal, maxRetries: 0 });

    return await collectAnthropicMessageStream(stream);
  }

  async countTokens(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    signal?: AbortSignal,
  ): Promise<number> {
    const result = await this.anthropic.messages.countTokens({
      model: model.providerModel,
      messages: [...messages],
      system: model.supportsInstructions ? instructions ?? undefined : undefined,
      tools: buildAnthropicMessagesTools(this.toolProcessor, tools),
    }, { signal });

    return result.input_tokens;
  }

  async createToolMessage(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    maxTokens?: number | null,
    abortSignal?: AbortSignal | null,
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<Anthropic.Messages.Message> {
    try {
      const modelInfo = this.modelMap.get(model.id);

      if (!modelInfo) {
        throw new Error(`Model ${model.id} not found`);
      }

      const thinkingPolicy = resolveAnthropicThinkingPolicy(model.providerModel, maxTokens, toolExecutionContext);
      const maxTokensFinal = resolveAnthropicMaxTokens(maxTokens, modelInfo.defaultSettings?.maxTokens, thinkingPolicy.minimumMaxTokens, toolExecutionContext);
      const messageTools = buildAnthropicMessagesTools(this.toolProcessor, tools);

      return await collectAnthropicMessageStream(this.anthropic.messages.stream(
        {
          model: model.providerModel,
          max_tokens: maxTokensFinal,
          messages: [...messages],
          tools: messageTools,
          system: modelInfo.supportsInstructions ? instructions ?? undefined : undefined,
          thinking: thinkingPolicy.thinking,
          output_config: anthropicStructuredOutputConfig(modelInfo.id, modelInfo.providerModel, reasoningEffort, outputSchema, messageTools.length > 0),
        },
        modelRequestOptions(abortSignal, toolExecutionContext),
      ));

    } catch (error) {
      this.loggerService.error("Anthropic tool request failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  createMessageStream(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: string,
    instructions?: string | null,
    maxTokens?: number | null,
    abortSignal?: AbortSignal | null,
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
    toolExecutionContext?: ToolExecutionContext,
  ): AnthropicMessageStream {
    try {
      const modelInfo = this.modelMap.get(model);

      if (!modelInfo) {
        throw new Error(`Model ${model} not found`);
      }

      const thinkingPolicy = resolveAnthropicThinkingPolicy(modelInfo.providerModel, maxTokens, toolExecutionContext);

      return this.anthropic.messages.stream(
        {
          model: modelInfo.providerModel,
          max_tokens: resolveAnthropicMaxTokens(maxTokens, modelInfo.defaultSettings?.maxTokens, thinkingPolicy.minimumMaxTokens, toolExecutionContext),
          messages: [...messages],
          system: modelInfo.supportsInstructions ? instructions ?? undefined : undefined,
          thinking: thinkingPolicy.thinking,
          output_config: anthropicStructuredOutputConfig(modelInfo.id, modelInfo.providerModel, reasoningEffort, outputSchema),
        },
        modelRequestOptions(abortSignal, toolExecutionContext),
      );
    } catch (error) {
      this.loggerService.error("Anthropic message stream creation failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  createToolMessageStream(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    maxTokens?: number | null,
    abortSignal?: AbortSignal | null,
    reasoningEffort?: ReasoningEffort,
    outputSchema?: LLMResponseOptions['outputSchema'],
    toolExecutionContext?: ToolExecutionContext,
  ): AnthropicMessageStream {
    try {
      const modelInfo = this.modelMap.get(model.id);

      if (!modelInfo) {
        throw new Error(`Model ${model.id} not found`);
      }

      const thinkingPolicy = resolveAnthropicThinkingPolicy(model.providerModel, maxTokens, toolExecutionContext);
      const messageTools = buildAnthropicMessagesTools(this.toolProcessor, tools);

      return this.anthropic.messages.stream(
        {
          model: model.providerModel,
          max_tokens: resolveAnthropicMaxTokens(maxTokens, modelInfo.defaultSettings?.maxTokens, thinkingPolicy.minimumMaxTokens, toolExecutionContext),
          messages: [...messages],
          tools: messageTools,
          system: modelInfo.supportsInstructions ? instructions ?? undefined : undefined,
          thinking: thinkingPolicy.thinking,
          output_config: anthropicStructuredOutputConfig(modelInfo.id, modelInfo.providerModel, reasoningEffort, outputSchema, messageTools.length > 0),
        },
        modelRequestOptions(abortSignal, toolExecutionContext),
      );
    } catch (error) {
      this.loggerService.error("Anthropic tool stream creation failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });

      throw error;
    }
  }

  getModels(): LLMInfo[] {
    return anthropicModelInfo;
  }
}
