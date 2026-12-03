import { resolveAnthropicThinkingPolicy } from '../anthropic/AnthropicThinkingPolicy.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { resolveAzureModelBaseModel } from './AzureConfig.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { LLMResponse, LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { AzureModelRouter } from "./routing/AzureModelRouter.js";
import { ConfigService } from "@gaia-framework/config";
import { getAzureModelInfo, resolveAzureModelApi, type AzureAIModelInfo } from "./AzureConfig.js";
import { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import type { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { resolveOpenAIResponseSettings } from "../openai/responses/OpenAIResponseSettingsPolicy.js";

@injectable()
export class AzureLLMProvider extends BaseLLMProvider {
  readonly id: string = 'azure';

  supportsBoundedSubagentExecution(_model: string): boolean {
    return true;
  }

  private readonly modelMap: Map<string, AzureAIModelInfo>;

  override supportsToolFreeCompletion(model: string): boolean {
    const info = this.modelMap.get(model);

    return !!info && resolveAzureModelApi(info) !== 'chat_completions'
      && !model.includes('deep-research') && !info.providerModel.includes('deep-research');
  }

  supportsStructuredOutput(model: string): boolean {
    const info = this.modelMap.get(model);
    return info?.supportsStructuredOutputs === true && this.supportsToolFreeCompletion(model)
      && resolveAzureModelApi(info) === 'responses';
  }

  private validateOutputSchema(options: LLMResponseOptions): void {
    if (!options.outputSchema) return;
    if (!this.supportsStructuredOutput(options.model) || options.tools?.length)
      throw new Error('Structured output requires a supported tool-free Azure Responses request');
  }

  supportsFinalCandidatePolicy(model: string): boolean {
    const info = this.modelMap.get(model);

    if (!info || model.includes("deep-research") || info.providerModel.includes("deep-research"))
      return false;

    const api = resolveAzureModelApi(info);

    return api === "responses" || (api === "messages" && info.supportsTools === true);
  }


  supportsVoiceFirstTool(model: string): boolean {
    const info = this.modelMap.get(model);
    return !!info && resolveAzureModelApi(info) === 'responses' && info.supportsTools === true;
  }
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.AzureModelRouter) private readonly router: AzureModelRouter,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    super();
    const azureModelInfo = getAzureModelInfo(this.configService);

    this.modelMap = new Map(azureModelInfo.map(model => [model.id, model]));
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    this.validateOutputSchema(options);
    await this.validateSettings(options.model, options.settings);
    const modelInfo = this.modelMap.get(options.model);

    if (!modelInfo) {
      throw new Error(`Model ${options.model} is not supported by Azure LLM Provider`);
    }

    const handler = this.router.resolve(modelInfo);

    return handler.getResponse(options);
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateOutputSchema(options);
    await this.validateSettings(options.model, options.settings);
    const modelInfo = this.modelMap.get(options.model);

    if (!modelInfo) {
      throw new Error(`Model ${options.model} is not supported by Azure LLM Provider`);
    }

    const handler = this.router.resolve(modelInfo);

    if (typeof handler.getResponseStream === "function") {
      let lastSequenceNumber = 0;

      for await (const event of handler.getResponseStream(options)) {
        if (event.sequence_number === undefined) {
          lastSequenceNumber += 1;
          event.sequence_number = lastSequenceNumber;
        } else {
          lastSequenceNumber = event.sequence_number;
        }
        yield event;
      }

      return;
    }

    const message = await handler.getResponse(options);

    if (!("role" in message)) {
      yield message;
      return;
    }

    yield {
      event: "message.completed",
      type: "message.completed",
      message,
      sequence_number: 1,
    };
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    this.validateOutputSchema(options);
    await this.validateSettings(options.model, options.settings);
    const modelInfo = this.modelMap.get(options.model);

    if (!modelInfo) {
      throw new Error(`Model ${options.model} is not supported by Azure LLM Provider`);
    }

    const handler = this.router.resolve(modelInfo);

    if (typeof handler.getResponseEvents === "function") {
      let lastSequenceNumber = 0;

      for await (const event of handler.getResponseEvents(options)) {
        if (event.sequence_number === undefined) {
          lastSequenceNumber += 1;
          event.sequence_number = lastSequenceNumber;
        } else {
          lastSequenceNumber = event.sequence_number;
        }
        yield event;
      }

      return;
    }

    const message = await handler.getResponse(options);

    if (!("role" in message)) {
      yield message;
      return;
    }

    yield {
      event: "message.completed",
      type: "message.completed",
      message,
      sequence_number: 1,
    };
  }

  resolveRequestSettings(model: string, settings?: LLMSettings | null): LLMSettings {
    const info = this.modelMap.get(model);

    if (!info) throw createAIExecutionFailure('provider_request_rejected');

    const messages = resolveAzureModelApi(info) === 'messages';
    const thinkingPolicy = messages ? resolveAnthropicThinkingPolicy(resolveAzureModelBaseModel(this.configService, model)) : undefined;
    const minimum = thinkingPolicy?.minimumMaxTokens ?? 1;
    const minimumRequested = thinkingPolicy?.thinking?.type === 'enabled' ? 1025 : minimum;
    const requested = settings?.maxTokens;

    if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < minimumRequested)) throw createAIExecutionFailure('provider_request_rejected');

    const maxTokens = requested ?? Math.max(info.defaultSettings?.maxTokens ?? (messages ? 2000 : info.maxOutputTokens ?? 8192), minimum);

    if (info.maxOutputTokens !== undefined && maxTokens > info.maxOutputTokens) throw createAIExecutionFailure('provider_request_rejected');

    return { ...settings, maxTokens };
  }

  async validateSettings(model: string, settings?: LLMSettings | null): Promise<void> {
    const modelInfo = this.modelMap.get(model);
    if (modelInfo?.supportedReasoningEfforts) {
      resolveOpenAIResponseSettings(modelInfo, settings);
    }
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.azure.enabled')) {
      return [];
    }

    const azureModelInfo = getAzureModelInfo(this.configService);

    return azureModelInfo.filter(hasValidRoute);
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.azure.enabled')) {
      return false;
    }

    const info = this.modelMap.get(model);
    return !!info && hasValidRoute(info);
  }
}

function hasValidRoute(info: AzureAIModelInfo): boolean {
  try {
    return ['responses', 'chat_completions', 'messages'].includes(resolveAzureModelApi(info));
  } catch {
    return false;
  }
}
