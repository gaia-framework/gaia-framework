import { openAnthropicStream } from '../../anthropic/AnthropicInference.js';
import { trimTrailingSlashes } from "../../../../../../../shared/utils/trimSlashes.js";
import { hasMediaRetrievalTools } from '../../../context/MediaRetrievalAvailability.js';
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import type { ReasoningEffort } from "../../../../../../domain/models/llms/LLMSettings.js";
import { modelRequestOptions } from "../../../execution/ModelRequestPolicy.js";
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { LLMInfo } from "../../../../../../domain/models/llms/LLMInfo.js";
import CoreTypes from "../../../../../di/types.js";
import { AnthropicFoundry } from '@anthropic-ai/foundry-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { resolveAzureConnection, getAzureModelInfo, resolveAzureModelBaseModel } from "../AzureConfig.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { buildAnthropicMessagesTools } from "../../anthropic/AnthropicMessagesToolAdapter.js";
import { resolveAnthropicRequestBudget, resolveAnthropicOutputConfig, resolveAnthropicSummaryOutputConfig } from "../../anthropic/AnthropicThinkingPolicy.js";
import { classifyAnthropicErrorForLogging } from "../../anthropic/AnthropicErrorPolicy.js";
import { collectAnthropicMessageStream, type AnthropicMessageStream } from "../../anthropic/AnthropicMessageStream.js";

@injectable()
export class AzureAnthropicService {
  private modelMap?: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private getModelMap(): Map<string, LLMInfo> {
    if (!this.modelMap) {
      const azureModelInfo = getAzureModelInfo(this.configService);
      this.modelMap = new Map(azureModelInfo.map((model) => [model.id, model]));
    }

    return this.modelMap;
  }

  private getAnthropicClient(modelId: string): AnthropicFoundry {
    const { endpoint, apiKey } = resolveAzureConnection(this.configService, modelId);
    return new AnthropicFoundry({ apiKey, baseURL: toAnthropicFoundryBaseURL(endpoint) });
  }

  private openStream(
    modelId: string, body: Anthropic.Messages.MessageStreamParams,
    options?: ReturnType<typeof modelRequestOptions>, onIncompleteUsage?: ToolExecutionContext['onModelUsage'],
  ) {
    const baseModel = resolveAzureModelBaseModel(this.configService, modelId);

    return openAnthropicStream(modelId, this.getAnthropicClient(modelId), body, options, onIncompleteUsage, baseModel);
  }

  private requireModelInfo(modelId: string): LLMInfo {
    const modelInfo = this.getModelMap().get(modelId);
    if (!modelInfo) {
      throw new Error(`Model ${modelId} not found`);
    }
    return modelInfo;
  }

  private buildMessageRequest(
    messages: readonly Anthropic.Messages.MessageParam[],
    modelInfo: LLMInfo,
    instructions: string | null | undefined,
    maxTokens: number | null | undefined,
    includeTools: boolean,
    tools?: readonly ToolReference[] | null,
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): Anthropic.Messages.MessageCreateParamsNonStreaming {
    const policyModel = resolveAzureModelBaseModel(this.configService, modelInfo.id);

    return {
      model: modelInfo.providerModel,
      ...resolveAnthropicRequestBudget(modelInfo, maxTokens, toolExecutionContext, policyModel),
      messages: [...messages],
      tools: includeTools
        ? buildAnthropicMessagesTools(this.toolProcessor, tools)
        : undefined,
      system: modelInfo.supportsInstructions ? instructions ?? undefined : undefined,
      output_config: resolveAnthropicOutputConfig(policyModel, reasoningEffort),
    };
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
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): Promise<Anthropic.Messages.Message> {
    try {
      return await collectAnthropicMessageStream(this.openStream(model,
        this.buildMessageRequest(
          messages,
          this.requireModelInfo(model),
          instructions,
          maxTokens,
          false,
          undefined,
          toolExecutionContext,
          reasoningEffort,
        ),
        modelRequestOptions(abortSignal, toolExecutionContext),
        toolExecutionContext?.onModelUsage,
      ));

    } catch (error) {
      this.loggerService.error("Azure Anthropic message request failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });
      throw error;
    }
  }

  async summarizeContext(messages: readonly Anthropic.Messages.MessageParam[], model: LLMInfo,
    instructions: string, maxTokens: number, signal?: AbortSignal): Promise<Anthropic.Messages.Message> {
    return collectAnthropicMessageStream(this.openStream(model.id, {
      model: model.providerModel,
      messages: [...messages],
      system: instructions,
      max_tokens: maxTokens,
      // No thinking mode on purpose: always-on Claude models reject an explicit disabled mode.
      output_config: resolveAnthropicSummaryOutputConfig(resolveAzureModelBaseModel(this.configService, model.id)),
    }, { signal, maxRetries: 0 }));
  }

  async createToolMessage(
    messages: readonly Anthropic.Messages.MessageParam[],
    model: LLMInfo,
    tools?: readonly ToolReference[] | null,
    instructions?: string | null,
    maxTokens?: number | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): Promise<Anthropic.Messages.Message> {
    try {
      return await collectAnthropicMessageStream(this.openStream(model.id,
        this.buildMessageRequest(
          messages,
          this.requireModelInfo(model.id),
          instructions,
          maxTokens,
          true,
          tools,
          toolExecutionContext,
          reasoningEffort,
        ),
        modelRequestOptions(abortSignal, toolExecutionContext),
        toolExecutionContext?.onModelUsage,
      ));

    } catch (error) {
      this.loggerService.error("Azure Anthropic tool request failed.", {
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
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): AnthropicMessageStream {
    try {
      return this.openStream(model,
        this.buildMessageRequest(
          messages,
          this.requireModelInfo(model),
          instructions,
          maxTokens,
          false,
          undefined,
          toolExecutionContext,
          reasoningEffort,
        ),
        modelRequestOptions(abortSignal, toolExecutionContext),
        toolExecutionContext?.onModelUsage,
      );
    } catch (error) {
      this.loggerService.error("Azure Anthropic message stream creation failed.", {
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
    toolExecutionContext?: ToolExecutionContext,
    reasoningEffort?: ReasoningEffort,
  ): AnthropicMessageStream {
    try {
      return this.openStream(model.id,
        this.buildMessageRequest(
          messages,
          this.requireModelInfo(model.id),
          instructions,
          maxTokens,
          true,
          tools,
          toolExecutionContext,
          reasoningEffort,
        ),
        modelRequestOptions(abortSignal, toolExecutionContext),
        toolExecutionContext?.onModelUsage,
      );
    } catch (error) {
      this.loggerService.error("Azure Anthropic tool stream creation failed.", {
        category: classifyAnthropicErrorForLogging(error),
      });
      throw error;
    }
  }
}

export function toAnthropicFoundryBaseURL(endpoint: string): string {
  const normalized = trimTrailingSlashes(endpoint.trim());
  const projectRoot = normalized.replace(/(?:\/anthropic)+$/i, "");
  return `${projectRoot}/anthropic/`;
}
