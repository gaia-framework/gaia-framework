import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import {
  perplexityRequest,
  perplexityStream,
  replayPerplexityOutput,
  withPerplexityCitations,
} from './PerplexityResponses.js';
import { perplexityConnection, canUsePerplexityGrounding } from '../../../perplexity/PerplexityConnection.js';
import CoreTypes from '../../../../di/types.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import type { LLMResponseOptions, LLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { isResolvedImageContentItem } from '../../../../../domain/models/messages/ContentItemGuards.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { createPortableResponsesContext } from '../openai/responses/createPortableResponsesContext.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { estimatePerplexityWindow, PerplexityCatalog } from './PerplexityCatalog.js';

@injectable()
export class PerplexityLLMProvider extends BaseLLMProvider {
  readonly id = 'perplexity';

  supportsBoundedSubagentExecution(model: string): boolean {
    return model.startsWith(this.id + '/');
  }

  readonly estimateContextWindow = estimatePerplexityWindow;
  private readonly catalog = new PerplexityCatalog();

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper)
    private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();
  }

  async getModels() {
    if (!this.config.getOptionalBoolean('ai.llm.providers.perplexity.enabled')) return [];

    const connection = perplexityConnection(this.config);

    return connection ? this.catalog.list(connection.agentUrl, connection.apiKey) : [];
  }

  async isValidModel(model: string) {
    return model.startsWith('perplexity/') && (await this.getModels()).some(info => info.id === model);
  }

  private async prepare(options: LLMResponseOptions) {
    const connection = perplexityConnection(this.config);
    if (!connection) throw createAIExecutionFailure('provider_authentication_failed');

    const models = await this.getModels();
    const info = models.find(model => model.id === options.model);
    if (!info) throw createAIExecutionFailure('provider_model_unavailable');

    const input = prepareOpenAIResponsesInput(options.messages, options.instructions);
    if (
      !info.inputModalities?.includes('image') &&
      input.messages.some(message => message.content.some(isResolvedImageContentItem))
    ) {
      throw createAIExecutionFailure('unsupported_media_input');
    }

    const messages = await this.transformAndMapMessages(input.messages, this.transformer, this.mapper);
    const selected = options.tools ?? [];
    const supportsHostedSearch = info.supportedHostedTools?.includes('perplexity_web_search') === true;
    const requestedHostedSearch = selected.some(tool => tool.name === 'perplexity_web_search');
    const requestedStandaloneSearch = selected.some(tool => tool.name === 'perplexity_search');
    if (requestedHostedSearch && !requestedStandaloneSearch && !supportsHostedSearch) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    const params = {
      ...options,
      messages,
      instructions: input.instructions,
      tools: info.supportsTools ? selected : selected.filter(tool => info.supportedHostedTools?.includes(tool.name)),
    };

    const transport = {
      apiKey: connection.apiKey,
      baseURL: connection.agentUrl,
      signal: options.abortSignal,
      maxRetries: 0,
      replayOutput: replayPerplexityOutput,
      timeout: 120_000,
      logLevel: 'off',
      requestPolicy: (request, _settings, tools) => {
        // Prefer the GAIA function when both searches are selected so its approval policy applies.
        const hostedSearch = supportsHostedSearch && tools?.some(tool => tool.name === 'perplexity_web_search');
        const standaloneSearch = tools?.some(tool => tool.name === 'perplexity_search');

        return perplexityRequest(
          request,
          Boolean(hostedSearch && !standaloneSearch && canUsePerplexityGrounding(this.config)),
        );
      },
    } satisfies NonNullable<Parameters<OpenAIResponsesApiService['getResponse']>[1]>;

    const contextAdapter = createPortableResponsesContext(this.responses, params, transport, models, info);

    return { params, models, transport: { ...transport, contextAdapter } };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.type === 'message.completed' && 'message' in event && event.message) return event.message;
      if (event.type === 'approval.required' && 'approvalRequestId' in event) return event;
    }

    throw createAIExecutionFailure('llm_response_incomplete');
  }

  async *getResponseEvents(options: LLMResponseOptions) {
    const { params, models, transport } = await this.prepare(options);

    yield* this.responses.getResponseEvents(params, transport, models, response =>
      this.mapper.convertToMessage(
        withPerplexityCitations(response.output),
        options.conversationId ?? undefined,
      ),
    );
  }

  async *getResponseStream(options: LLMResponseOptions) {
    const { params, models, transport } = await this.prepare(options);

    yield* this.streams.getResponseStream(
      async request => perplexityStream(await this.responses.getResponseStream(request, transport, models)),
      params,
      transport,
    );
  }
}
