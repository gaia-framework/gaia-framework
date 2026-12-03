import { executeProviderChat } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse as DurableLLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { inject, injectable } from "inversify";
import { MistralService } from "./MistralService.js";
import { ChatCompletionMessage, ChatCompletionRoles } from "../../../../models/chat/messages/ChatCompletionMessage.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { ChatCompletionMessageMapper } from "../../../../mappers/chat/default/ChatCompletionMessageMapper.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { LoggerService } from "../../../../../../index.js";
import {
  GaiaChatCompletionProviderMessage,
  gaiaChatCompletionMessageCodec,
} from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";

@injectable()
export class MistralLLMProvider extends BaseLLMProvider {
  readonly id: string = 'mistral';
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.MistralService) private mistralService: MistralService,
    @inject(CoreTypes.ChatCompletionService) private chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.ChatCompletionMessageMapper) private messageMapper: ChatCompletionMessageMapper,
    @inject(CoreTypes.LoggerService) private loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private configService: ConfigService
  ) {
    super();
   }

  async getResponse(options: LLMResponseOptions): Promise<DurableLLMResponse> {
    const {
      messages,
      model,
      userId,
      tools,
      instructions,
      abortSignal,
      toolExecutionContext,
    } = options;

    try {
      const mappedMessages: ChatCompletionMessage[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

      if (instructions) {
        mappedMessages.unshift({
          role: ChatCompletionRoles.Assistant,
          content: instructions,
        });
      }

      if (toolExecutionContext?.executionSession) {
        return executeProviderChat({
          messages: mappedMessages,
          options,
          modelInfo: (await this.getModels()).find(info => info.id === model),
          request: (requestMessages, requestModel, requestTools, requestSettings, signal) =>
            this.mistralService.performRequest(requestMessages, requestModel, requestTools, requestSettings, signal),
          codec: gaiaChatCompletionMessageCodec,
          service: this.chatCompletionService,
          toMessage: message => this.messageMapper.convertToMessage(new ChatCompletionMessage(message.content ?? '', ChatCompletionRoles.Assistant)),
        });
      }

      const chatResponse = await this.processChatWithTools(mappedMessages, model, userId, tools, abortSignal, toolExecutionContext);

      return this.messageMapper.convertToMessage(chatResponse);
    } catch (error) {
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      throw error;
    }
  }

  private async processChatWithTools(
    messages: readonly GaiaChatCompletionProviderMessage[],
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
  ): Promise<ChatCompletionMessage> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;

    let localMessages = [...messages];

    this.loggerService.info(`Number of tools for Mistral request: ${tools?.length}`);

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {

      const chatCompletion = await this.chatCompletionService.getChatCompletion(
        this.mistralService.performRequest.bind(this.mistralService),
        localMessages,
        model,
        tools,
        undefined,
        abortSignal,
        toolExecutionContext,
      );

      const toolCalls = chatCompletion.choices[0].message.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        return {
          role: ChatCompletionRoles.Assistant,
          content: (chatCompletion.choices[0].message.content ?? "").trim(),
        }
      }

      budget.consume();

      let toolResponses = await this.chatCompletionService.handleToolCompletionResponse(
        chatCompletion,
        model,
        gaiaChatCompletionMessageCodec,
        userId,
        undefined,
        abortSignal,
        toolExecutionContext,
      );

      localMessages.push(...toolResponses);
    }

  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.mistral.enabled')) {
      return [];
    }
    return this.mistralService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.mistral.enabled')) {
      return false;
    }
    return this.mistralService.isValidModel(model);
  }
}
