import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { trimTrailingSlashes } from '../../../../../../shared/utils/trimSlashes.js';
import CoreTypes from '../../../../di/types.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { CatalogResponsesProvider } from '../compatible/CatalogResponsesProvider.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { ABLITERATION_API_URL, AbliterationCatalog } from './AbliterationCatalog.js';

@injectable()
export class AbliterationLLMProvider extends CatalogResponsesProvider {
  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) transformer: DefaultChatMessageTransformer,
  ) {
    const path = 'ai.llm.providers.abliteration';
    const baseURL = trimTrailingSlashes(config.getOptionalString(path + '.apiUrl') || ABLITERATION_API_URL);
    const apiKey = config.getOptionalBoolean(path + '.enabled')
      ? config.getOptionalString(path + '.apiKey')?.trim()
      : undefined;
    super('abliteration', baseURL, apiKey, apiKey ? new AbliterationCatalog(baseURL, apiKey) : undefined,
      responses, streams, mapper, transformer);
  }
}
