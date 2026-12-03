import { reserveContextSummary } from '../../execution/ModelRequestPolicy.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../context/PortableContextAdapter.js';
import { responsesContextCodec } from '../../context/codecs/PortableContextCodecs.js';
import { estimateResponsesRequestTokens } from '../../context/counting/ResponsesContextTokenEstimator.js';
import { responseUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { Responses } from 'openai/resources/responses/responses.js';
import CoreTypes from '../../../../di/types.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import type {
  LLMResponseOptions,
  LLMResponse,
} from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../domain/models/messages/MessageEvent.js';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { normalizeMetaError } from './MetaErrorPolicy.js';
import {
  validateMetaResponse,
  validateMetaStream,
} from './MetaResponseValidation.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { SubagentWaitSuspended } from '../../../../../domain/errors/SubagentWaitSuspended.js';
import { VoiceContextSuspended } from '../../../../../domain/errors/VoiceContextSuspended.js';
import {
  META_BASE_URL,
  metaModelInfo,
  metaResponsesPolicy,
  validateMetaSettings,
} from './MetaConfig.js';

@injectable()
export class MetaLLMProvider extends BaseLLMProvider {
  readonly id = 'meta';

  supportsBoundedSubagentExecution(_model: string): boolean { return true; }
  validateSettings(model: string, settings?: LLMResponseOptions['settings']): void {
    validateMetaSettings(model, settings);
  }

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService)
    private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService)
    private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper)
    private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer)
    private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();
  }

  async getModels() {
    return this.config.getOptionalBoolean('ai.llm.providers.meta.enabled') &&
      this.config.getOptionalString('ai.llm.providers.meta.apiKey')?.trim()
      ? metaModelInfo
      : [];
  }

  isValidModel(model: string): Promise<boolean> {
    return Promise.resolve(metaModelInfo.some((item) => item.id === model));
  }

  private async prepare(options: LLMResponseOptions) {
    const info = validateMetaSettings(options.model, options.settings);
    const apiKey = this.config
      .getOptionalString('ai.llm.providers.meta.apiKey')
      ?.trim();

    if (
      !apiKey ||
      !this.config.getOptionalBoolean('ai.llm.providers.meta.enabled')
    ) {
      throw new AIExecutionFailure({
        code: 'provider_unavailable',
        category: 'configuration',
        statusCode: 503,
        retryable: false,
        message: 'Meta LLM is not configured and enabled.',
      });
    }

    const input = prepareOpenAIResponsesInput(
      options.messages,
      options.instructions,
    );
    const messages = await this.transformAndMapMessages(
      input.messages,
      this.transformer,
      this.mapper,
    );

    const params = { ...options, messages, instructions: input.instructions };
    const transport = {
      apiKey,
      baseURL: META_BASE_URL,
      signal: options.abortSignal,
      requestPolicy: metaResponsesPolicy,
      validateResponse: (response: Responses.Response) =>
        validateMetaResponse(response, options.model),
      normalizeError: normalizeMetaError,
      timeout: 120_000,
      maxRetries: 0,
      logLevel: 'off' as const,
    };
    const portable = new PortableContextAdapter(info.maxContextLength,
      options.settings?.maxTokens ?? 8192, responsesContextCodec, {
      countTokens: items => Promise.resolve(estimateResponsesRequestTokens({ model: options.model, input: [...items], instructions: input.instructions ?? '' })),
      countSummaryTokens: history => Promise.resolve(estimateResponsesRequestTokens({ model: options.model, input: [...history], instructions: CONTEXT_SUMMARY_INSTRUCTIONS })),
      summarize: async (history, maxTokens, signal) => {
        const settle = await reserveContextSummary(maxTokens, options.toolExecutionContext);
        const result = await this.responses.getResponse({
          ...params,
          messages: [...history],
          instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
          tools: [],
          settings: { ...options.settings, maxTokens },
          toolExecutionContext: undefined,
          runId: undefined,
          approvalResumeCheckpoint: undefined,
        }, { ...transport, signal }, metaModelInfo);

        if (result.kind !== 'completed') throw new Error('Meta context summary requires a completed response.');

        await settle?.(responseUsage(result.response.usage));

        return result.response.output.flatMap(item => item.type === 'message'
          ? item.content.flatMap(part => part.type === 'output_text' ? [part.text] : []) : []).join('');
      },
    });

    const contextAdapter = options.toolExecutionContext?.executionSession
      ? Object.assign(portable, { continuationIdentity: this.responses.getContinuationIdentity(info.providerModel, transport) })
      : portable;

    return { params, transport: { ...transport, contextAdapter } };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (
        event.type === 'message.completed' &&
        'message' in event &&
        event.message
      )
        return event.message;
      if (event.type === 'approval.required' && 'approvalRequestId' in event)
        return event;
    }
    throw new AIExecutionFailure({
      code: 'llm_response_incomplete',
      category: 'response_incomplete',
      statusCode: 502,
      retryable: true,
      message: 'Meta returned no completed response.',
    });
  }

  async *getResponseEvents(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    try {
      const { params, transport } = await this.prepare(options);
      yield* this.responses.getResponseEvents(
        params,
        transport,
        metaModelInfo,
        (response) =>
          this.mapper.convertToMessage(
            response.output,
            options.conversationId ?? undefined,
          ),
      );
    } catch (error) {
      if (error instanceof SubagentWaitSuspended || error instanceof VoiceContextSuspended) throw error;
      throw normalizeMetaError(error);
    }
  }

  async *getResponseStream(
    options: LLMResponseOptions,
  ): AsyncGenerator<LLMExecutionEvent> {
    try {
      const { params, transport } = await this.prepare(options);

      yield* this.streams.getResponseStream(
        async (request) =>
          validateMetaStream(
            await this.responses.getResponseStream(
              request,
              transport,
              metaModelInfo,
            ),
            options.model,
          ),
        params,
        {
          ...transport,
          contextAdapter: options.toolExecutionContext?.executionSession
            ? transport.contextAdapter : undefined,
        },
      );
    } catch (error) {
      if (error instanceof SubagentWaitSuspended || error instanceof VoiceContextSuspended) throw error;

      throw normalizeMetaError(error);
    }
  }
}
