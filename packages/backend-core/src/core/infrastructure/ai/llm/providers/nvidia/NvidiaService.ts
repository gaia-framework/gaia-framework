import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { ConfigService } from "@gaia-framework/config";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { NvidiaCatalog } from "./NvidiaCatalog.js";
import { injectable, inject, optional } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { accountedOutputTokens } from "../../../../../domain/services/models/ModelService.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { GaiaChatCompletionProviderMessage } from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { readFetchChatCompletionResponse } from "../../../../models/chat/completions/FetchChatCompletionResponse.js";

@injectable()
export class NvidiaService {
  private readonly catalog = new NvidiaCatalog();

  private readonly endpoint: string = "https://integrate.api.nvidia.com/v1/chat/completions";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor) @optional() private readonly toolProcessor?: ToolProcessor,
  ) {}

  async getChatCompletion(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    if (tools?.length && !this.toolProcessor) throw new Error('Tool schema processing is unavailable.');

    const toolSchemas = tools?.length ? this.toolProcessor!.toTools(tools) : undefined;
    const modelInfo = (await this.catalog.list()).get(model);

    if (!modelInfo) {
      throw new Error(`Model ${model} not found`);
    }

    const modelToUse = modelInfo.providerModel;
    const body = {
      model: modelToUse,
      tools: toolSchemas,
      messages: messages,
      temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature,
      top_p: settings?.topP,
      max_tokens: accountedOutputTokens(modelInfo, settings),
    }

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.nvidia.apiKey')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    return readFetchChatCompletionResponse(await fetch(this.endpoint, options));
  }

  async getModels(filter?: string): Promise<LLMInfo[]> {
    const models = Array.from((await this.catalog.list()).values());
    return filter ? models.filter(model => model.id.toLowerCase().startsWith(filter.toLowerCase())) : models;
  }

  async isValidModel(model: string): Promise<boolean> {
    return model.startsWith("nvidia/") && (await this.catalog.list()).has(model);
  }
}
