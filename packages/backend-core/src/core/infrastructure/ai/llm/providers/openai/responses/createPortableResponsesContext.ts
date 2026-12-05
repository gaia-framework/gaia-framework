import { reserveContextSummary } from '../../../execution/ModelRequestPolicy.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../context/PortableContextAdapter.js';
import { responsesContextCodec } from '../../../context/codecs/PortableContextCodecs.js';
import { estimateResponsesRequestTokens } from '../../../context/counting/ResponsesContextTokenEstimator.js';
import { responseUsage } from '../../../../../services/chat/ProviderRequestUsage.js';
import type { OpenAIResponsesApiService } from './OpenAIResponsesApiService.js';
import type { LLMInfo } from '../../../../../../domain/models/llms/LLMInfo.js';

export function createPortableResponsesContext(
  responses: OpenAIResponsesApiService,
  params: Parameters<OpenAIResponsesApiService['getResponse']>[0],
  transport: NonNullable<Parameters<OpenAIResponsesApiService['getResponse']>[1]>,
  models: LLMInfo[], info: LLMInfo,
) {
  const portable = new PortableContextAdapter(info.maxContextLength,
    params.settings?.maxTokens ?? 8192, responsesContextCodec, {
    countTokens: items => Promise.resolve(estimateResponsesRequestTokens({
      model: params.model,
      input: [...items],
      instructions: params.instructions ?? ''
    })),
    countSummaryTokens: history => Promise.resolve(estimateResponsesRequestTokens({
      model: params.model,
      input: [...history],
      instructions: CONTEXT_SUMMARY_INSTRUCTIONS
    })),
    summarize: async (history, maxTokens, signal) => {
      const settle = await reserveContextSummary(maxTokens, params.toolExecutionContext);

      const result = await responses.getResponse({
        ...params,
        messages: [...history],
        instructions: CONTEXT_SUMMARY_INSTRUCTIONS,
        tools: [],
        settings: { ...params.settings, maxTokens },
        toolExecutionContext: undefined,
        runId: undefined,
        approvalResumeCheckpoint: undefined,
      }, { ...transport, signal }, models);

      if (result.kind !== 'completed') throw new Error('Provider context summary requires a completed response.');

      await settle?.(responseUsage(result.response.usage));

      return result.response.output.flatMap(item => item.type === 'message'
        ? item.content.flatMap(part => part.type === 'output_text' ? [part.text] : []) : []).join('');
    },
  });

  return params.toolExecutionContext?.executionSession
    ? Object.assign(portable, { continuationIdentity: responses.getContinuationIdentity(info.providerModel, transport) })
    : portable;
}
