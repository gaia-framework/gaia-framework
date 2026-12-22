import { cohereUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { observeInference } from '../../../../services/telemetry/InferenceTelemetry.js';
import type { LLMSettings } from '../../../../../domain/models/llms/LLMSettings.js';
import type { Cohere, CohereClientV2 } from 'cohere-ai';
import { ConfigService } from '@gaia-framework/config';
import { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { accountedOutputTokens } from '../../../../../domain/services/models/ModelService.js';
import { cohereModelInfo } from './CohereConfig.js';
import { injectable, inject } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { CohereClientLoader } from '../../../cohere/CohereClientLoader.js';

function cohereOutcome(reason: string) {
  switch (reason) {
    case 'COMPLETE':
    case 'STOP_SEQUENCE':
    case 'TOOL_CALL': return 'completed';
    case 'ERROR':
    case 'TIMEOUT': return 'failed';
    default: return 'incomplete';
  }
}

@injectable()
export class CohereService {
  private readonly clientLoader: CohereClientLoader<CohereClientV2>;
  private readonly modelMap: Map<string, LLMInfo>;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ){
    const token = this.configService.getString('ai.llm.providers.cohere.apiKey');
    this.clientLoader = new CohereClientLoader(({ CohereClientV2 }) => new CohereClientV2({ token }));
    this.modelMap = new Map(cohereModelInfo.map(model => [model.id, model]));
  }

  async performRequest(messages: Cohere.ChatMessages, model: string, tools?: any, abortSignal?: AbortSignal | null, settings?: LLMSettings | null) {
    const modelInfo = this.modelMap.get(model);

    if (!modelInfo) {
      throw new Error('Invalid model for Cohere service');
    }

    const client = await this.clientLoader.getClient(abortSignal ?? undefined);
    const response = await observeInference(model, () => client.chat(
      {
        messages: messages,
        model: modelInfo.providerModel,
        tools: tools,
        maxTokens: accountedOutputTokens(modelInfo, settings),
        temperature: settings?.temperature,
        p: settings?.topP,
      },
      { maxRetries: 0, ...(abortSignal ? { abortSignal } : {}) },
    ), result => ({
      usage: cohereUsage(result),
      outcome: cohereOutcome(result.finishReason),
    }), abortSignal);

    return response;
  }
  
  getModels(filter?: string): LLMInfo[] {
    if (filter && filter !== "") {
      return cohereModelInfo.filter((model) => model.id.toLowerCase().startsWith(filter.toLowerCase()));
    }
    
    return cohereModelInfo;
  }

  async isValidModel(model: string): Promise<boolean> {
    return this.modelMap.has(model);
  }
}
