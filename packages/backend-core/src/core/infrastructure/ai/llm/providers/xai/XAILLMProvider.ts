import { delegatedOutputCap } from '../../execution/ModelRequestPolicy.js';
import { executeProviderChat } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse as DurableLLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { inject, injectable } from "inversify";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { ChatCompletion } from "../../../../models/chat/completions/ChatCompletion.js";
import { XAIService } from "./XAIService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { ChatCompletionMessageMapper } from "../../../../mappers/chat/default/ChatCompletionMessageMapper.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { ChatCompletionMessage, ChatCompletionRoles } from "../../../../models/chat/messages/ChatCompletionMessage.js";
import { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { LoggerService } from "../../../../../../index.js";
import { ConfigService } from "@gaia-framework/config";
import {
  GaiaChatCompletionProviderMessage,
  gaiaChatCompletionMessageCodec,
} from "../../../../models/chat/completions/GaiaChatCompletionMessageCodec.js";

@injectable()
export class XAILLMProvider extends BaseLLMProvider {
  readonly id: string = 'xai';
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.XAIService) private readonly xaiService: XAIService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.ChatCompletionMessageMapper) private readonly messageMapper: ChatCompletionMessageMapper,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<DurableLLMResponse> {
    const {
      messages,
      model,
      instructions,
      abortSignal,
      toolExecutionContext,
    } = options;

    try {
      const mappedMessages: ChatCompletionMessage[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

      if (instructions) {
        mappedMessages.unshift({
          role: ChatCompletionRoles.System,
          content: instructions,
        })
      }

      if (toolExecutionContext?.executionSession) {
        return executeProviderChat({
          messages: mappedMessages,
          options,
          modelInfo: (await this.getModels()).find(info => info.id === model),
          request: (requestMessages, requestModel, requestTools, requestSettings, signal) =>
            this.xaiService.getChatCompletion(requestMessages, requestModel, requestTools, requestSettings, signal),
          codec: gaiaChatCompletionMessageCodec,
          service: this.chatCompletionService,
          toMessage: message => this.messageMapper.convertToMessage(new ChatCompletionMessage(message.content ?? '', ChatCompletionRoles.Assistant), options.conversationId ?? undefined),
        });
      }

      const chatResponse = await this.processChatWithTools(mappedMessages, options);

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
    options: LLMResponseOptions,
  ): Promise<ChatCompletionMessage> {
    const { model, userId, tools, abortSignal, toolExecutionContext } = options;
    const maxTokens = delegatedOutputCap(options.settings?.maxTokens, toolExecutionContext);
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;

    let localMessages = [...messages];

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {

      const chatCompletion: ChatCompletion = await this.chatCompletionService.getChatCompletion(
        this.xaiService.getChatCompletion.bind(this.xaiService),
        localMessages,
        model,
        tools,
        maxTokens === undefined ? undefined : { maxTokens },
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
    if (!this.configService.getBoolean('ai.llm.providers.xai.enabled')) {
      return [];
    }

    return this.xaiService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.xai.enabled')) {
      return false;
    }

    return this.xaiService.isValidModel(model);
  }
}
