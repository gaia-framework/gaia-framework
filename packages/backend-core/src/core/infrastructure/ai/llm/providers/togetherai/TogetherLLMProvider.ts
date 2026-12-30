import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { Responses } from 'openai/resources/responses/responses.js';
import CoreTypes from '../../../../di/types.js';
import type { LLMResponse, LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../domain/models/messages/MessageEvent.js';
import { classifyAIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { isRunControlSignal } from '../../execution/RunControlSignal.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../context/PortableContextAdapter.js';
import { responsesContextCodec } from '../../context/codecs/PortableContextCodecs.js';
import { estimateResponsesRequestTokens } from '../../context/counting/ResponsesContextTokenEstimator.js';
import { contextSummaryOutputCap, providerOutputTokens, reserveContextSummary } from '../../execution/ModelRequestPolicy.js';
import { responseUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { TOGETHER_BASE_URL, TOGETHER_LLM_CONFIG, TogetherCatalog } from './TogetherCatalog.js';

@injectable()
export class TogetherLLMProvider extends BaseLLMProvider {
  readonly id = 'togetherai';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(TogetherCatalog) private readonly catalog: TogetherCatalog,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();
  }

  getModels() {
    return this.catalog.getModels();
  }

  async isValidModel(id: string) {
    return id.startsWith('togetherai/') && (await this.getModels()).some(model => model.id === id);
  }

  supportsBoundedSubagentExecution() {
    return true;
  }

  private async prepare(options: LLMResponseOptions) {
    const models = await this.getModels();
    const model = models.find(info => info.id === options.model);
    if (!model) throw createAIExecutionFailure('provider_model_unavailable');

    const input = prepareOpenAIResponsesInput(options.messages, options.instructions);
    const messages = await this.transformAndMapMessages(input.messages, this.transformer, this.mapper);

    const maxTokens = providerOutputTokens(model, options.settings?.maxTokens, options.toolExecutionContext);
    const settings = { ...options.settings, maxTokens };
    const params = { ...options, messages, settings, instructions: input.instructions };

    const transport = {
      apiKey: this.config.getString(TOGETHER_LLM_CONFIG + '.apiKey').trim(),
      baseURL: TOGETHER_BASE_URL,
      signal: options.abortSignal,
      timeout: 120_000,
      maxRetries: 0,
      logLevel: 'off' as const,
      requestPolicy: togetherResponsesRequest,
      normalizeError: normalizeTogetherError,
    };

    // Together does not expose the native token-count or compact endpoints.
    const contextAdapter = new PortableContextAdapter(model.maxContextLength, maxTokens, responsesContextCodec, {
      maxSummaryOutputTokens: contextSummaryOutputCap(model.maxOutputTokens, maxTokens, options.toolExecutionContext),
      countTokens: items => Promise.resolve(estimateResponsesRequestTokens({
        model: model.providerModel,
        input: [...items],
        instructions: input.instructions ?? '',
        tools: options.tools?.length
          ? this.responses.buildResponsesTools(options.tools, options.model, model.providerModel)
          : undefined,
      })),
      countSummaryTokens: items => Promise.resolve(estimateResponsesRequestTokens({
        model: model.providerModel,
        input: [...items],
        instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
      })),
      summarize: async (history, maxTokens, signal) => {
        const settle = await reserveContextSummary(maxTokens, options.toolExecutionContext);

        const result = await this.responses.getResponse({
          ...params,
          messages: [...history],
          instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
          tools: [],
          settings: { maxTokens },
          toolExecutionContext: undefined,
          runId: undefined,
          approvalResumeCheckpoint: undefined,
        }, { ...transport, signal }, models);
        if (result.kind !== 'completed') throw createAIExecutionFailure('llm_response_incomplete');

        await settle?.(responseUsage(result.response.usage));

        return result.response.output.flatMap(item => item.type === 'message'
          ? item.content.flatMap(part => part.type === 'output_text' ? [part.text] : []) : []).join('');
      },
    });

    return {
      models,
      params,
      transport: {
        ...transport,
        contextAdapter: Object.assign(contextAdapter, {
          continuationIdentity: this.responses.getContinuationIdentity(model.providerModel, transport),
        }),
      },
    };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.type === 'message.completed' && 'message' in event && event.message) return event.message;
      if (event.type === 'approval.required' && 'approvalRequestId' in event) return event;
    }

    throw createAIExecutionFailure('llm_response_incomplete');
  }

  async *getResponseEvents(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    try {
      const { params, transport, models } = await this.prepare(options);

      yield* this.responses.getResponseEvents(
        params,
        transport,
        models,
        response => this.mapper.convertToMessage(response.output, options.conversationId ?? undefined)
      );
    } catch (error) {
      throw normalizeTogetherError(error);
    }
  }

  async *getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
    try {
      const { params, transport, models } = await this.prepare(options);

      yield* this.streams.getResponseStream(
        request => this.responses.getResponseStream(request, transport, models),
        params,
        { ...transport, contextAdapter: options.toolExecutionContext?.executionSession ? transport.contextAdapter : undefined },
      );
    } catch (error) {
      throw normalizeTogetherError(error);
    }
  }
}

export function togetherResponsesRequest(request: Responses.ResponseCreateParamsNonStreaming): Responses.ResponseCreateParamsNonStreaming {
  const tools = request.tools?.map(tool => {
    if (tool.type !== 'function') throw createAIExecutionFailure('provider_request_rejected');

    return { ...tool, strict: false };
  });

  return {
    model: request.model,
    input: request.input,
    instructions: request.instructions,
    store: false,
    ...(tools?.length && { tools, tool_choice: request.tool_choice, parallel_tool_calls: request.parallel_tool_calls }),
    max_output_tokens: request.max_output_tokens,
    text: request.text,
  };
}

function normalizeTogetherError(error: unknown): Error {
  if (isRunControlSignal(error)
    || (error instanceof Error && error.name === 'AbortError')) return error;

  return createAIExecutionFailure(classifyAIExecutionFailure(error).code);
}
