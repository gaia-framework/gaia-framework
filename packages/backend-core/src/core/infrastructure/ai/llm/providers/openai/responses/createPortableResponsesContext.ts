import { contextSummaryOutputCap, providerOutputTokens, reserveContextSummary } from '../../../execution/ModelRequestPolicy.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../context/PortableContextAdapter.js';
import { responsesContextCodec } from '../../../context/codecs/PortableContextCodecs.js';
import { estimateResponsesRequestTokens } from '../../../context/counting/ResponsesContextTokenEstimator.js';
import { responseUsage } from '../../../../../services/chat/ProviderRequestUsage.js';
import type { OpenAIResponsesApiService } from './OpenAIResponsesApiService.js';
import type { LLMInfo } from '../../../../../../domain/models/llms/LLMInfo.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';

export function createPortableResponsesContext(
  responses: OpenAIResponsesApiService,
  params: Parameters<OpenAIResponsesApiService['getResponse']>[0],
  transport: NonNullable<Parameters<OpenAIResponsesApiService['getResponse']>[1]>,
  models: LLMInfo[], info: LLMInfo,
  counting: 'estimate' | 'native' = 'estimate',
) {
  let accuracy: 'estimated' | 'measured' = 'estimated';
  const makeCounter = (request: typeof params) => {
    // MiniMax supports native token counting and uses portable context summaries.
    if (counting === 'native') {
      const adapter = responses.createContextAdapter({ ...request, toolExecutionContext: undefined }, transport, models);
      return async (items: readonly ResponseInputItem[], signal?: AbortSignal) => {
        const tokens = await adapter.countTokens(items, signal);
        if (request === params) accuracy = adapter.countAccuracy ?? 'estimated';
        return tokens;
      };
    }

    return (items: readonly ResponseInputItem[]) => Promise.resolve(estimateResponsesRequestTokens({
      model: request.model,
      input: [...items],
      instructions: request.instructions ?? '',
      tools: request.tools?.length
        ? responses.buildResponsesTools(request.tools, request.model, info.providerModel)
        : undefined,
    }));
  };
  const reservedOutput = providerOutputTokens(info, params.settings?.maxTokens, params.toolExecutionContext);
  const portable = new PortableContextAdapter(info.maxContextLength, reservedOutput, responsesContextCodec, {
    get countAccuracy() { return accuracy; },
    maxSummaryOutputTokens: contextSummaryOutputCap(info.maxOutputTokens, reservedOutput, params.toolExecutionContext),
    countTokens: makeCounter(params),
    countSummaryTokens: makeCounter({ ...params, instructions: CONTEXT_SUMMARY_INSTRUCTIONS, tools: [] }),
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
