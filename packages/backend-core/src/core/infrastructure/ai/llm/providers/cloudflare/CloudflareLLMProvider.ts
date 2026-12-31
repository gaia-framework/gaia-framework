import { executeCompatibleToolChat } from '../../execution/CompatibleToolChat.js';
import { ChatCompletionService } from '../../../../services/chat/ChatCompletionService.js';
import { providerOutputTokens, reserveContextSummary } from '../../execution/ModelRequestPolicy.js';
import { cloudflareUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { CONTEXT_SUMMARY_INSTRUCTIONS } from '../../context/PortableContextAdapter.js';
import { prepareProviderSingleCall } from '../../execution/ProviderChatExecution.js';
import { BasicChatMessage, BasicRoles } from "../../../../models/chat/messages/BasicChatMessage.js";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { inject, injectable } from "inversify";
import { CloudflareService } from "./CloudflareService.js";
import CoreTypes from "../../../../di/types.js";
import { BasicChatMessageMapper } from "../../../../mappers/chat/default/BasicChatMessageMapper.js";
import { BaseLLMProvider } from "../../base/BaseLLMProvider.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { LLMResponseOptions, type LLMResponse } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { LoggerService } from "../../../../../../index.js";
import { ConfigService } from "@gaia-framework/config";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";

function codeReplyOptions(options: LLMResponseOptions): LLMResponseOptions {
  if (options.model !== 'cloudflare/@cf/openai/gpt-oss-20b' ||
      !options.tools?.some(tool => tool.name === 'code_workspace')) return options;

  // Workers AI can return only reasoning after a successful report. Ask for
  // visible text up front so an empty completion still fails validation.
  const instruction = 'After the report tool succeeds, send a nonempty final assistant message with the exact reported answer. ' +
    'If the user has given newer instructions, follow those before finishing.';
  return { ...options, instructions: [options.instructions, instruction].filter(Boolean).join('\n\n') };
}

@injectable()
export class CloudflareLLMProvider extends BaseLLMProvider {
  readonly id: string = 'cloudflare';

  supportsBoundedSubagentExecution(_model: string): boolean {
    return true;
  }

  constructor(
    @inject(CoreTypes.CloudflareService) private readonly cloudflareService: CloudflareService,
    @inject(CoreTypes.ChatMessageTransformer) private readonly messageTransformer: DefaultChatMessageTransformer,
    @inject(CoreTypes.BasicChatMessageMapper) private readonly messageMapper: BasicChatMessageMapper,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.ChatCompletionService) private readonly chat: ChatCompletionService,
  ) {
    super();
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    const {
      messages,
      model,
      abortSignal,
    } = options;

    try {
      let mappedMessages: BasicChatMessage[] = await this.transformAndMapMessages(messages, this.messageTransformer, this.messageMapper);

      const modelInfo = (await this.getModels()).find(info => info.id === model);
      if (modelInfo?.supportsTools && options.runId && (options.tools?.length || options.approvalResumeCheckpoint)) {
        const account = encodeURIComponent(this.configService.getString('ai.llm.providers.cloudflare.accountId'));
        return executeCompatibleToolChat(codeReplyOptions(options), modelInfo, mappedMessages, this.chat,
          'https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/v1/chat/completions',
          this.configService.getString('ai.llm.providers.cloudflare.aiToken'));
      }

      mappedMessages = await prepareProviderSingleCall({
        messages: mappedMessages,
        options,
        modelInfo,
        summaryMessage: text => new BasicChatMessage(text, BasicRoles.Assistant),
        summarize: async (history, maxTokens, signal) => {
          const settle = await reserveContextSummary(maxTokens, options.toolExecutionContext);
          const result = await this.cloudflareService.performRequest([
            new BasicChatMessage(CONTEXT_SUMMARY_INSTRUCTIONS, BasicRoles.System), ...history,
          ], model, signal, { ...options.settings, maxTokens });

          await settle?.(cloudflareUsage(result));

          return result.result.response;
        },
      });
      const response = await this.cloudflareService.performRequest(mappedMessages, model, abortSignal, {
        ...options.settings,
        maxTokens: providerOutputTokens(modelInfo, options.settings?.maxTokens, options.toolExecutionContext),
      });

      await options.toolExecutionContext?.onModelUsage?.(cloudflareUsage(response));

      if (!response.success) {
        throw createAIExecutionFailure("provider_request_rejected", response);
      }

      const chatResponse = new BasicChatMessage(response.result.response, BasicRoles.Assistant);

      return this.messageMapper.convertToMessage(chatResponse);
    } catch (error) {
      if (abortSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      throw error;
    }
  }

  async getModels(): Promise<LLMInfo[]> {
    if (!this.configService.getBoolean('ai.llm.providers.cloudflare.enabled')) {
      return [];
    }
    return this.cloudflareService.getModels();
  }

  async isValidModel(model: string): Promise<boolean> {
    if (!this.configService.getBoolean('ai.llm.providers.cloudflare.enabled')) {
      return false;
    }
    return this.cloudflareService.isValidModel(model);
  }
}
