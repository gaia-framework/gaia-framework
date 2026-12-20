import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { accountedOutputTokens } from '../../../../../domain/services/models/ModelService.js';
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { cerebrasModelInfo } from "./CerebrasConfig.js";
import Cerebras from '@cerebras/cerebras_cloud_sdk';
import { ChatCompletionCreateParams, ChatCompletionCreateParamsNonStreaming } from "@cerebras/cerebras_cloud_sdk/resources/chat/completions";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import CoreTypes from "../../../../di/types.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LLMSettings } from "../../../../../domain/models/llms/LLMSettings.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";

export type CerebrasChatCompletionMessageParam =
  | ChatCompletionCreateParams.SystemMessageRequest
  | ChatCompletionCreateParams.UserMessageRequest
  | ChatCompletionCreateParams.AssistantMessageRequest
  | ChatCompletionCreateParams.ToolMessageRequest;

@injectable()
export class CerebrasService {
  private readonly cerebras: Cerebras;
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.ToolProcessor) private readonly toolProcessor: ToolProcessor,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.modelMap = new Map(cerebrasModelInfo.map(model => [model.id, model]));
    this.cerebras = new Cerebras({
      apiKey: this.configService.getString('ai.llm.providers.cerebras.apiKey'),
      maxRetries: 0,
    });
  }

  async getChatCompletion(
    messages: readonly CerebrasChatCompletionMessageParam[],
    model: string,
    tools?: readonly ToolReference[] | null,
    settings?: LLMSettings | null,
    abortSignal?: AbortSignal | null,
  ): Promise<ChatCompletion> {
    try {
      const modelInfo = this.modelMap.get(model);

      if (!modelInfo) throw new Error(`Unknown Cerebras model: ${model}`);
      const llmTools = this.toolProcessor.toTools(tools) as ChatCompletionCreateParams.Tool[];
      const params: ChatCompletionCreateParamsNonStreaming = {
        messages: [...messages],
        model: modelInfo.providerModel,
        tools: llmTools,
        max_completion_tokens: accountedOutputTokens(modelInfo, settings),
        temperature: settings?.temperature,
        top_p: settings?.topP,
      };

      const chatCompletion: Cerebras.Chat.ChatCompletion = await this.cerebras.chat.completions.create(
        params,
        abortSignal
          ? ({ signal: abortSignal } as any)
          : undefined,
      );

      return validateChatCompletionResponse(chatCompletion);
    } catch (error) {
      if (error instanceof Cerebras.APIError) {
        throw new Error("Cerebras chat completion request failed", { cause: error });
      } else {
        throw error;
      }
    }
  }

  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return cerebrasModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }

    return cerebrasModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }

}
