import { trimTrailingSlashes } from '../../../../../../shared/utils/trimSlashes.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../di/types.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { CatalogResponsesProvider } from '../compatible/CatalogResponsesProvider.js';
import { EMPERO_API_URL, EmperoCatalog } from './EmperoCatalog.js';

@injectable()
export class EmperoLLMProvider extends CatalogResponsesProvider {
  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) transformer: DefaultChatMessageTransformer,
  ) {
    const path = 'ai.llm.providers.empero';
    const baseURL = trimTrailingSlashes(config.getOptionalString(path + '.apiUrl') || EMPERO_API_URL);
    const apiKey = config.getOptionalBoolean(path + '.enabled')
      ? config.getOptionalString(path + '.apiKey')?.trim() : undefined;
    const catalog = apiKey ? new EmperoCatalog(baseURL) : undefined;
    super('empero', baseURL, apiKey, catalog, responses, streams, mapper, transformer);
  }
}
