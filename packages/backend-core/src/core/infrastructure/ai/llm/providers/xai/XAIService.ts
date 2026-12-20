import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { accountedOutputTokens } from '../../../../../domain/services/models/ModelService.js';
import { inject, injectable } from "inversify";
import { xaiModelInfo } from "./XAIConfig.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import CoreTypes from "../../../../di/types.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { GaiaChatCompletionProviderMessage } from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { readFetchChatCompletionResponse } from "../../../../models/chat/completions/FetchChatCompletionResponse.js";

@injectable()
export class XAIService {
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.modelMap = new Map(xaiModelInfo.map(model => [model.id, model]));
  }

  async getChatCompletion(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    const modelInfo = this.modelMap.get(model);

    if (!modelInfo) {
      throw new Error(`Model ${model} not found`);
    }

    const modelToUse = modelInfo?.providerModel ?? xaiModelInfo[0].providerModel;
    const toolSchemas = this.toolProcessor.toTools(tools);
    const body = {
      model: modelToUse,
      messages: messages,
      temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature,
      top_p: settings?.topP,
      max_tokens: accountedOutputTokens(modelInfo, settings),
      ...(toolSchemas.length ? { tools: toolSchemas, tool_choice: "auto" } : {}),
    };

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.xai.apiKey')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    const url = `https://api.x.ai/v1/chat/completions`;

    return readFetchChatCompletionResponse(await fetch(url, options));
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return xaiModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }

    return xaiModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
