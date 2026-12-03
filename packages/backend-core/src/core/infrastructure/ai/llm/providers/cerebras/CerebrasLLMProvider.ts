import { executeProviderChat } from '../../execution/ProviderChatExecution.js';
import type { LLMResponse as DurableLLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { getToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { inject, injectable } from "inversify";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { CerebrasChatCompletionMessageParam, CerebrasService } from "./CerebrasService.js";
import CoreTypes from "../../../../di/types.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { ChatCompletionMessageMapper } from "../../../../mappers/chat/default/ChatCompletionMessageMapper.js";
import Cerebras from "@cerebras/cerebras_cloud_sdk";
import { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { createOpenAICompatibleMessageCodec } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";
import { ChatCompletionMessage, ChatCompletionRoles } from "../../../../models/chat/messages/ChatCompletionMessage.js";

const cerebrasChatCodec = createOpenAICompatibleMessageCodec<CerebrasChatCompletionMessageParam>();

@injectable()
export class CerebrasLLMProvider extends BaseLLMProvider {
  readonly id: string = 'cerebras';
  supportsBoundedSubagentExecution = (_model: string) => true;



  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.CerebrasService) private readonly cerebrasService: CerebrasService,
    @inject(CoreTypes.ChatCompletionService) private readonly chatCompletionService: ChatCompletionService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.ChatCompletionMessageMapper) private readonly messageMapper: ChatCompletionMessageMapper,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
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
      const mappedMessages = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper) as unknown as CerebrasChatCompletionMessageParam[];

      if (instructions) {
        mappedMessages.unshift({
          role: 'system',
          content: instructions,
        })
      }

      if (toolExecutionContext?.executionSession) {
        return executeProviderChat({
          messages: mappedMessages,
          options,
          modelInfo: (await this.getModels()).find(info => info.id === model),
          request: (requestMessages, requestModel, requestTools, requestSettings, signal) =>
            this.cerebrasService.getChatCompletion(requestMessages, requestModel, requestTools, requestSettings, signal),
          codec: cerebrasChatCodec,
          service: this.chatCompletionService,
          toMessage: message => this.messageMapper.convertToMessage(new ChatCompletionMessage(message.content ?? '', ChatCompletionRoles.Assistant)),
        });
      }

      const chatResponse = await this.processChatWithTools(mappedMessages, model, userId, tools, abortSignal, toolExecutionContext);

      return this.messageMapper.convertToMessage(
        new ChatCompletionMessage(
          chatResponse.content ?? "",
          ChatCompletionRoles.Assistant,
        ),
      );
    } catch (error) {
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      throw error;
    }
  }

  private async processChatWithTools(
    messages: readonly CerebrasChatCompletionMessageParam[],
    model: string,
    userId: string,
    tools?: ToolReference[] | null,
    abortSignal?: AbortSignal | null,
    toolExecutionContext?: LLMResponseOptions['toolExecutionContext'],
  ): Promise<Cerebras.Chat.ChatCompletionCreateParams.AssistantMessageRequest> {
    const maxToolIterations = this.configService.getNumber('ai.llm.options.maxToolCallIterations');
    let attempts = 0;
    let localMessages = [...messages];

    const budget = getToolRoundBudget(maxToolIterations, toolExecutionContext, attempts);

    while (true) {

      const chatCompletion = await this.chatCompletionService.getChatCompletion(
        this.cerebrasService.getChatCompletion.bind(this.cerebrasService),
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
          role: 'assistant',
          content: chatCompletion.choices[0].message.content,
        }
      }

      budget.consume();

      let toolResponses = await this.chatCompletionService.handleToolCompletionResponse(
        chatCompletion,
        model,
        cerebrasChatCodec,
        userId,
        undefined,
        abortSignal,
        toolExecutionContext,
      );

      localMessages.push(...toolResponses);
    }

  }

  async isValidModel(model: string) {
    if (!this.configService.getBoolean('ai.llm.providers.cerebras.enabled')) {
      return false;
    }
    return this.cerebrasService.isValidModel(model);
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.cerebras.enabled')) {
      return [];
    }
    return this.cerebrasService.getModels();
  }
}
