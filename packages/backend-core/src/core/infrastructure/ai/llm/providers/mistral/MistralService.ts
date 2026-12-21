import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { injectable, inject, optional } from "inversify";
import { mistralModelInfo } from "./MistralConfig.js";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../di/types.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { GaiaChatCompletionProviderMessage } from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";
import { InvalidChatCompletionResponseError } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";
import { readFetchChatCompletionResponse } from "../../../../models/chat/completions/FetchChatCompletionResponse.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { accountedOutputTokens } from '../../../../../domain/services/models/ModelService.js';

function decodeMistralContent(parts: unknown[]): string | null {
  const text: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object' || !('type' in part)) throw new InvalidChatCompletionResponseError();
    if (part.type === 'thinking') continue;
    if (part.type !== 'text' || !('text' in part) || typeof part.text !== 'string') {
      throw new InvalidChatCompletionResponseError();
    }
    text.push(part.text);
  }
  return text.join('') || null;
}

@injectable()
export class MistralService {
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor) @optional() private readonly toolProcessor?: ToolProcessor,
  ) {
    this.modelMap = new Map(mistralModelInfo.map(model => [model.id, model]));
  }

  async performRequest(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    if (tools?.length && !this.toolProcessor) throw new Error('Tool schema processing is unavailable.');

    const toolSchemas = tools?.length ? this.toolProcessor!.toTools(tools) : undefined;
    const modelInfo = this.modelMap.get(model);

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
      max_tokens: accountedOutputTokens(modelInfo, settings)
    }

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.mistral.apiKey')}`
      },
      body: JSON.stringify(body),
      signal: abortSignal ?? undefined,
    };

    const url = `https://api.mistral.ai/v1/chat/completions`;

    return readFetchChatCompletionResponse(await fetch(url, options), decodeMistralContent);
  }
  
  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return mistralModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }
    
    return mistralModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
