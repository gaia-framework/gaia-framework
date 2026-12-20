import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { injectable, inject, optional } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import OpenAI from "openai"
import { openRouterModelInfo } from "./OpenRouterConfig.js";
import CoreTypes from "../../../../di/types.js";
import { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { accountedOutputTokens } from "../../../../../domain/services/models/ModelService.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";

@injectable()
export class OpenRouterService {
  private readonly modelMap: Map<string, LLMInfo>;

  private openai?: OpenAI;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ToolProcessor) @optional() private readonly toolProcessor?: ToolProcessor,
  ) {
    this.modelMap = new Map(openRouterModelInfo.map((model) => [model.id, model]));
  }

  private getClient(): OpenAI {
    this.openai ??= new OpenAI({
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: this.configService.getString('ai.llm.providers.openrouter.apiKey'),
      maxRetries: 0,
    });

    return this.openai;
  }

  async getChatCompletion(
    messages: readonly ChatCompletionMessageParam[],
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
    const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      messages: [...messages],
      model: modelToUse,
      tools: toolSchemas as OpenAI.Chat.ChatCompletionTool[] | undefined,
      max_tokens: accountedOutputTokens(modelInfo, settings),
      temperature: settings?.temperature,
      top_p: settings?.topP,
    };

    const chatCompletion = await this.getClient().chat.completions.create(
      params,
      abortSignal
        ? ({ signal: abortSignal } as { signal: AbortSignal })
        : undefined,
    );

    return validateChatCompletionResponse(chatCompletion);
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return openRouterModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }

    return openRouterModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
