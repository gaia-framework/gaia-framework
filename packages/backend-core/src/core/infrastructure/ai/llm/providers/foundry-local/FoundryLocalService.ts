import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { injectable, inject, optional } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { GaiaChatCompletionProviderMessage } from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { readFetchChatCompletionResponse } from "../../../../models/chat/completions/FetchChatCompletionResponse.js";

@injectable()
export class FoundryLocalService {
  private readonly baseUrl: string;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor) @optional() private readonly toolProcessor?: ToolProcessor,
  ) {
    this.baseUrl = this.configService.getString('ai.llm.providers.foundry-local.endpoint').replace(/\/$/, '');
  }

  private async request(path: string, signal?: AbortSignal | null): Promise<Response> {
    const response = await fetch(this.baseUrl + path, { signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Foundry Local request failed with HTTP ${response.status}.`);
    }
    return response;
  }

  private async requestJson<T>(path: string, signal?: AbortSignal | null): Promise<T> {
    return (await this.request(path, signal)).json() as Promise<T>;
  }

  private async getRuntimeModels(signal?: AbortSignal | null): Promise<{ legacy: boolean; names: string[] }> {
    const response = await fetch(this.baseUrl + '/models/loaded', { signal });
    if (response.ok) return { legacy: false, names: await response.json() as string[] };

    await response.body?.cancel();
    if (response.status !== 404 && response.status !== 405) {
      throw new Error(`Foundry Local model discovery failed with HTTP ${response.status}.`);
    }
    return { legacy: true, names: await this.requestJson<string[]>('/openai/loadedmodels', signal) };
  }

  async getChatCompletion(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    try {
      return await this.performRequest(messages, model, tools, settings, abortSignal);
    } catch (error: any) {
      this.loggerService.error(`Error getting chat completion: ${error.message}`);

      throw new Error(`Failed to get chat completion: ${error.message}`, { cause: error });
    }
  }

  private async performRequest(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    if (tools?.length && !this.toolProcessor) throw new Error('Tool schema processing is unavailable.');

    const toolSchemas = tools?.length ? this.toolProcessor!.toTools(tools) : undefined;
    const loadedModels = await this.getModels(abortSignal);
    const matchedModel = loadedModels.find(m => m.id === model);

    if (!matchedModel) {
      throw new Error(`Model ${model} is not currently loaded.`);
    }

    const body = {
      model: matchedModel.providerModel,
      tools: toolSchemas,
      messages,
      max_tokens: settings?.maxTokens,
      temperature: settings?.temperature,
      top_p: settings?.topP,
    };

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    });

    return readFetchChatCompletionResponse(response);
  }

  async listLocalModels(): Promise<LLMInfo[]> {
    try {
      const { legacy } = await this.getRuntimeModels();
      const models = legacy
        ? await this.requestJson<{ name: string; displayName?: string }[]>('/foundry/list')
        : (await this.requestJson<{ data: { id: string }[] }>('/v1/models')).data.map(({ id }) => ({ name: id, displayName: id }));
      return models.map(model => ({
        id: `foundry-local/${model.name}`,
        providerModel: model.name,
        displayName: model.displayName || model.name,
        provider: 'Foundry Local',
        type: 'llm'
      }));
    } catch (error: any) {
      this.loggerService.error(`Error listing Foundry Local models: ${error.message}`);
      return [];
    }
  }

  async getModels(abortSignal?: AbortSignal | null): Promise<LLMInfo[]> {
    const foundryEnabled = this.configService.getBoolean('ai.llm.providers.foundry-local.enabled');
    if (!foundryEnabled) {
      this.loggerService.warn('Foundry Local provider is disabled in the configuration.');
      return [];
    }

    try {
      const { names: loadedModelNames } = await this.getRuntimeModels(abortSignal);
      return loadedModelNames.map(name => ({
        id: `foundry-local/${name}`,
        providerModel: name,
        displayName: `${name} (Foundry Local)`,
        provider: 'Foundry Local',
        type: 'llm'
      }));
    } catch (error: any) {
      abortSignal?.throwIfAborted();
      this.loggerService.error(`Error getting Foundry Local models: ${error.message}`);
      return [];
    }
  }

  async loadModel(model: string): Promise<void> {
    try {
      const modelName = model.replace("foundry-local/", "");
      const { legacy } = await this.getRuntimeModels();
      const prefix = legacy ? '/openai' : '/models';
      const response = await this.request(`${prefix}/load/${encodeURIComponent(modelName)}?ttl=3600`);
      await response.body?.cancel();
    } catch (error: any) {
      this.loggerService.error(`Error loading Foundry Local model: ${error.message}`);
      throw new Error(`Failed to load model: ${error.message}`, { cause: error });
    }
  }

  async unloadModel(model: string): Promise<void> {
    try {
      const modelName = model.replace("foundry-local/", "");
      const { legacy } = await this.getRuntimeModels();
      const prefix = legacy ? '/openai' : '/models';
      const response = await this.request(`${prefix}/unload/${encodeURIComponent(modelName)}?force=true`);
      await response.body?.cancel();
    } catch (error: any) {
      this.loggerService.error(`Error unloading Foundry Local model: ${error.message}`);
      throw new Error(`Failed to unload model: ${error.message}`, { cause: error });
    }
  }

  async isValidModel(model: string): Promise<boolean> {
    const models = await this.getModels();
    return models.some(m => m.id === model);
  }
}
