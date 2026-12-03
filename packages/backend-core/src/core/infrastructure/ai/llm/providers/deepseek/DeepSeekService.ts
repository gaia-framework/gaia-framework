import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { injectable, inject, optional } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { deepSeekModelInfo } from "./DeepSeekConfig.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import CoreTypes from "../../../../di/types.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { GaiaChatCompletionProviderMessage } from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { readFetchChatCompletionResponse } from "../../../../models/chat/completions/FetchChatCompletionResponse.js";
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { delegatedOutputCap } from '../../execution/ModelRequestPolicy.js';

@injectable()
export class DeepSeekService {
  private readonly modelMap: Map<string, LLMInfo>;

  private readonly API_BASE_URL: string = "https://api.deepseek.com";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor) @optional() private readonly toolProcessor?: ToolProcessor,
  ) {
    this.modelMap = new Map(deepSeekModelInfo.map(model => [model.id, model]));
  }

  async getChatCompletion(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: ToolExecutionContext,
  ): Promise<ChatCompletion> {
    if (tools?.length && !this.toolProcessor) throw new Error('Tool schema processing is unavailable.');

    const toolSchemas = tools?.length ? this.toolProcessor!.toTools(tools) : undefined;
    const modelInfo = deepSeekModelInfo.find(m => m.id === model);

    if (!modelInfo) {
      throw new Error(`Model ${model} not found in DeepSeek model info`);
    }

    const modelToUse = modelInfo.providerModel;

    const body = {
      model: modelToUse,
      tools: toolSchemas,
      messages: messages,
      temperature: settings?.temperature ?? modelInfo.defaultSettings?.temperature,
      top_p: settings?.topP,
      max_tokens: toolExecutionContext?.subagentBudget || toolExecutionContext?.subagentCoordination
        ? delegatedOutputCap(settings?.maxTokens, toolExecutionContext) : settings?.maxTokens ?? modelInfo.defaultSettings?.maxTokens
    }

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.deepseek.apiKey')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    const url = `${this.API_BASE_URL}/chat/completions`;

    return readFetchChatCompletionResponse(await fetch(url, options));
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return deepSeekModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }
    
    return deepSeekModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
