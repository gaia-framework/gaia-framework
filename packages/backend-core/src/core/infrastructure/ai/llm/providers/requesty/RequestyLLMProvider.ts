import { trimTrailingSlashes } from '../../../../../../shared/utils/trimSlashes.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../di/types.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { CatalogResponsesProvider } from '../compatible/CatalogResponsesProvider.js';
import { REQUESTY_API_URL, RequestyCatalog } from './RequestyCatalog.js';

@injectable()
export class RequestyLLMProvider extends CatalogResponsesProvider {
  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) transformer: DefaultChatMessageTransformer,
  ) {
    const path = 'ai.llm.providers.requesty';
    const baseURL = trimTrailingSlashes(config.getOptionalString(path + '.apiUrl') || REQUESTY_API_URL);
    const apiKey = config.getOptionalBoolean(path + '.enabled')
      ? config.getOptionalString(path + '.apiKey')?.trim() : undefined;
    const catalog = apiKey ? new RequestyCatalog(baseURL, apiKey, config.getOptionalStringArray(path + '.additionalResponsesModels') ?? []) : undefined;
    super('requesty', baseURL, apiKey, catalog, responses, streams, mapper, transformer);
  }
}
