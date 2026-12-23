import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { trimTrailingSlashes } from '../../../../../../shared/utils/trimSlashes.js';
import CoreTypes from '../../../../di/types.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from '../../../../services/chat/ResponsesApiStreamService.js';
import { DefaultChatMessageTransformer } from '../../../../transformers/default/DefaultChatMessageTransformer.js';
import { displayReasoningEvent, displayReasoningText } from '../compatible/ResponsesDisplay.js';
import { normalizeResponsesError } from '../compatible/PortableResponses.js';
import { CatalogResponsesProvider } from '../compatible/CatalogResponsesProvider.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import { SILK_COMPUTE_API_URL, SilkComputeCatalog } from './SilkComputeCatalog.js';

@injectable()
export class SilkComputeLLMProvider extends CatalogResponsesProvider {
  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.OpenAIResponsesApiService) responses: OpenAIResponsesApiService,
    @inject(CoreTypes.ResponsesApiStreamService) streams: ResponsesApiStreamService,
    @inject(CoreTypes.OpenAIResponsesApiMessageMapper) mapper: OpenAIResponsesApiMessageMapper,
    @inject(CoreTypes.ChatMessageTransformer) transformer: DefaultChatMessageTransformer,
  ) {
    const path = 'ai.llm.providers.silkcompute';
    const baseURL = trimTrailingSlashes(config.getOptionalString(path + '.apiUrl') || SILK_COMPUTE_API_URL);
    const apiKey = config.getOptionalBoolean(path + '.enabled')
      ? config.getOptionalString(path + '.apiKey')?.trim()
      : undefined;
    super('silkcompute', baseURL, apiKey, apiKey ? new SilkComputeCatalog(baseURL, apiKey) : undefined,
      responses, streams, mapper, transformer, {
        displayOutput: displayReasoningText,
        displayEvent: displayReasoningEvent,
        normalizeError: normalizeResponsesError,
      });
  }
}
