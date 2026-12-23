import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../di/types.js';
import { alibabaWorkspace } from '../../../alibaba/AlibabaWorkspace.js';
import { BaseLLMProvider } from '../../base/BaseLLMProvider.js';
import type { LLMResponseOptions, LLMResponse } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { createPortableResponsesContext } from '../openai/responses/createPortableResponsesContext.js';
import { prepareOpenAIResponsesInput } from '../openai/responses/OpenAIResponsesInput.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { AlibabaCatalog } from './AlibabaCatalog.js';
import type { Responses } from 'openai/resources/responses/responses.js';

@injectable()
export class AlibabaLLMProvider extends BaseLLMProvider {
  readonly id = 'alibaba';

  supportsBoundedSubagentExecution(model: string): boolean {
    return model.startsWith(this.id + '/');
  }

  private readonly catalog = new AlibabaCatalog();

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) private readonly responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) private readonly streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) private readonly mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) private readonly transformer: DefaultChatMessageTransformer,
  ) {
    super();
  }

  async getModels() {
    const workspace = alibabaWorkspace(this.config, 'llm');
    return workspace ? this.catalog.list(workspace) : [];
  }

  async isValidModel(model: string) {
    return (await this.getModels()).some(info => info.id === model);
  }

  private async prepare(options: LLMResponseOptions) {
    const workspace = alibabaWorkspace(this.config, 'llm');

    const models = await this.getModels();
    const info = models.find(item => item.id === options.model);
    if (!workspace || !info) throw new Error('The selected Alibaba Responses model is unavailable in this workspace.');

    const input = prepareOpenAIResponsesInput(options.messages, options.instructions);

    const messages = await this.transformAndMapMessages(input.messages, this.transformer, this.mapper);
    const params = { ...options, messages, instructions: input.instructions };

    const transport = {
      apiKey: workspace.apiKey, baseURL: workspace.baseURL, signal: options.abortSignal,
      timeout: 120_000, maxRetries: 0, logLevel: 'off' as const,
      requestPolicy: (request: Responses.ResponseCreateParamsNonStreaming, settings?: LLMResponseOptions['settings']) => ({
        ...request, reasoning: request.model === 'qwen4-max' ? { summary: 'auto' as const, effort: settings?.reasoningEffort } :
          settings?.reasoningEffort ? { effort: settings.reasoningEffort } : undefined,
        ...(request.model === 'qwen4-max' && { include: ['reasoning.encrypted_content' as const] }),
        temperature: settings?.temperature, top_p: settings?.topP,
      }),
    };
    const contextAdapter = createPortableResponsesContext(this.responses, params, transport, models, info);

    return { models, params, transport: { ...transport, contextAdapter } };
  }

  async getResponse(options: LLMResponseOptions): Promise<LLMResponse> {
    for await (const event of this.getResponseEvents(options)) {
      if (event.type === 'message.completed' && 'message' in event && event.message) return event.message;
      if (event.type === 'approval.required' && 'approvalRequestId' in event) return event;
    }

    throw new Error('Alibaba Responses returned no completed message.');
  }

  async *getResponseEvents(options: LLMResponseOptions) {
    const { params, transport, models } = await this.prepare(options);
    yield* this.responses.getResponseEvents(params, transport, models,
      response => this.mapper.convertToMessage(response.output, options.conversationId ?? undefined));
  }

  async *getResponseStream(options: LLMResponseOptions) {
    const { params, transport, models } = await this.prepare(options);
    yield* this.streams.getResponseStream(request => this.responses.getResponseStream(request, transport, models),
      params, transport);
  }
}
