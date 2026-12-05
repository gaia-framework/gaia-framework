import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { classifyAIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { isResolvedImageContentItem } from '../../../../../domain/models/messages/ContentItemGuards.js';
import type { LLMResponse, LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import CoreTypes from '../../../../di/types.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import { createPortableResponsesContext } from '../openai/responses/createPortableResponsesContext.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { REQUESTY_API_URL, RequestyCatalog } from './RequestyCatalog.js';
import { requestyRequest, requestyStream, validateRequestyResponse } from './RequestyResponses.js';

@injectable()
export class RequestyLLMProvider extends BaseLLMProvider {
  readonly id = 'requesty';
  private readonly catalog?: RequestyCatalog;
  private readonly apiKey?: string;
  private readonly baseURL: string;

  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();

    const path = 'ai.llm.providers.requesty';
    this.baseURL = (config.getOptionalString(path + '.apiUrl') || REQUESTY_API_URL).replace(/\/+$/, '');

    if (config.getOptionalBoolean(path + '.enabled')) {
      this.apiKey = config.getOptionalString(path + '.apiKey')?.trim();

      if (this.apiKey) {
        const additionalRoutes = config.getOptionalStringArray(path + '.additionalResponsesModels') ?? [];
        this.catalog = new RequestyCatalog(this.baseURL, this.apiKey, additionalRoutes);
      }
    }
  }

  async getModels() {
    return this.catalog ? this.catalog.list() : [];
  }

  async isValidModel(model: string) {
    return model.startsWith('requesty/') && (await this.getModels()).some(info => info.id === model);
  }

  private async prepare(options: LLMResponseOptions) {
    if (!this.apiKey) {
      throw createAIExecutionFailure('provider_authentication_failed');
    }

    const models = await this.getModels();
    const info = models.find(model => model.id === options.model);

    if (!info) {
      throw createAIExecutionFailure('provider_model_unavailable');
    }

    const input = prepareOpenAIResponsesInput(options.messages, options.instructions);

    if (
      !info.inputModalities?.includes('image') &&
      input.messages.some(message => message.content.some(isResolvedImageContentItem))
    ) {
      throw createAIExecutionFailure('unsupported_media_input');
    }

    const messages = await this.transformAndMapMessages(input.messages, this.transformer, this.mapper);
    const params = {
      ...options,
      messages,
      instructions: input.instructions,
      tools: info.supportsTools ? options.tools ?? [] : [],
    };

    const transport = {
      apiKey: this.apiKey,
      baseURL: this.baseURL,
      signal: options.abortSignal,
      logLevel: 'off' as const,
      maxRetries: 0,
      timeout: 120_000,
      requestPolicy: requestyRequest,
      validateResponse: validateRequestyResponse,
      normalizeError: classifyAIExecutionFailure,
    };

    const contextAdapter = createPortableResponsesContext(this.responses, params, transport, models, info);

    return { params, models, transport: { ...transport, contextAdapter } };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.type === 'message.completed' && 'message' in event && event.message) {
        return event.message;
      }

      if (event.type === 'approval.required' && 'approvalRequestId' in event) {
        return event;
      }
    }

    throw createAIExecutionFailure('llm_response_incomplete');
  }

  async *getResponseEvents(options: LLMResponseOptions) {
    const { params, models, transport } = await this.prepare(options);

    yield* this.responses.getResponseEvents(params, transport, models, response =>
      this.mapper.convertToMessage(response.output, options.conversationId ?? undefined),
    );
  }

  async *getResponseStream(options: LLMResponseOptions) {
    const { params, models, transport } = await this.prepare(options);

    yield* this.streams.getResponseStream(
      async request => requestyStream(await this.responses.getResponseStream(request, transport, models)),
      params,
      transport,
    );
  }
}
