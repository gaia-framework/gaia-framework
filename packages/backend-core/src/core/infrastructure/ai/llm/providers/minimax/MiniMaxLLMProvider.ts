import { trimTrailingSlashes } from '../../../../../../shared/utils/trimSlashes.js';
import { displayReasoningText } from '../compatible/ResponsesDisplay.js';
import { normalizeResponsesError } from '../compatible/PortableResponses.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { Responses } from 'openai/resources/responses/responses.js';
import CoreTypes from '../../../../di/types.js';
import type { LLMResponse, LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { createPortableResponsesContext } from '../openai/responses/createPortableResponsesContext.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { resolveOpenAIResponseSettings } from '../openai/responses/OpenAIResponseSettingsPolicy.js';
import { MiniMaxCatalog, miniMaxProfile } from './MiniMaxCatalog.js';
import {
  miniMaxRequest,
  miniMaxStream,
  replayMiniMaxToolTurn,
  validateMiniMaxResponse,
} from './MiniMaxResponses.js';

@injectable()
export class MiniMaxLLMProvider extends BaseLLMProvider {
  readonly id = 'minimax';

  supportsBoundedSubagentExecution(model: string): boolean {
    return model.startsWith(this.id + '/');
  }

  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly catalog?: MiniMaxCatalog;

  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();

    const key = 'ai.llm.providers.minimax';
    this.apiKey = config.getOptionalString(key + '.apiKey')?.trim() ?? '';
    this.baseURL = trimTrailingSlashes(config.getString(key + '.apiUrl'));

    if (this.apiKey && config.getOptionalBoolean(key + '.enabled')) {
      this.catalog = new MiniMaxCatalog(this.baseURL, this.apiKey);
    }
  }

  async getModels() {
    return this.catalog?.list() ?? [];
  }

  async isValidModel(model: string) {
    return model.startsWith('minimax/') && (await this.getModels()).some(info => info.id === model);
  }

  validateSettings(model: string, settings?: LLMResponseOptions['settings']) {
    const info = miniMaxProfile(model.slice('minimax/'.length));
    if (!info || info.id !== model) throw createAIExecutionFailure('provider_model_unavailable');

    resolveOpenAIResponseSettings(info, settings);
  }

  private async prepare(options: LLMResponseOptions) {
    const models = await this.getModels();
    const info = models.find(item => item.id === options.model);
    if (!info) throw createAIExecutionFailure('provider_model_unavailable');

    const input = prepareOpenAIResponsesInput(options.messages, options.instructions);
    const messages = await this.transformAndMapMessages(input.messages, this.transformer, this.mapper);
    const params = { ...options, messages, instructions: input.instructions };

    const transport = {
      apiKey: this.apiKey,
      baseURL: this.baseURL,
      signal: options.abortSignal,
      requestPolicy: miniMaxRequest,
      normalizeError: normalizeResponsesError,
      displayOutput: displayReasoningText,
      replayToolTurn: replayMiniMaxToolTurn,
      reconcileCompletedText: true,
      validateResponse: (response: Responses.Response) => validateMiniMaxResponse(response, info.providerModel),
      timeout: 120_000,
      maxRetries: 0,
      logLevel: 'off' as const,
    };
    const contextAdapter = createPortableResponsesContext(this.responses, params, transport, models, info, 'native');

    return { params, models, info, transport: { ...transport, contextAdapter } };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.type === 'message.completed' && 'message' in event && event.message) return event.message;
      if (event.type === 'approval.required' && 'approvalRequestId' in event) return event;
    }

    throw createAIExecutionFailure('llm_response_incomplete');
  }

  async *getResponseEvents(options: LLMResponseOptions) {
    const { params, transport, models } = await this.prepare(options);

    yield* this.responses.getResponseEvents(
      params,
      transport,
      models,
      response => this.mapper.convertToMessage(response.output, options.conversationId ?? undefined),
    );
  }

  async *getResponseStream(options: LLMResponseOptions) {
    const { params, transport, models, info } = await this.prepare(options);

    yield* this.streams.getResponseStream(
      async (request, _, diagnostics) => {
        const stream = await this.responses.getResponseStream(request, transport, models, diagnostics);
        return miniMaxStream(stream, info.providerModel);
      },
      params,
      transport,
    );
  }
}
