import type OpenAI from 'openai';
import type { ResponseInputItem, Tool } from 'openai/resources/responses/responses.js';
import type { InputTokenCountParams } from 'openai/resources/responses/input-tokens.js';
import type { RunContextAdapter } from '../../../../domain/ports/ai/llm/RunContextAdapter.js';
import { compactionInstructions } from './ContextCompactionInstructions.js';
import { fingerprintResponsesTransport } from './OpenAIResponsesTransportIdentity.js';
import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';
import { responseUsage } from '../../../services/chat/ProviderRequestUsage.js';
import { responsesToolResultProjector } from './codecs/RunToolResultCodecs.js';

export interface ResponsesTokenCountRequest extends Pick<InputTokenCountParams, 'text' | 'reasoning' | 'parallel_tool_calls' | 'tool_choice'> {
  model: string;
  input: ResponseInputItem[];
  instructions: string;
  tools?: Tool[];
}

export type ResponsesProviderTokenCounter = (request: ResponsesTokenCountRequest, signal?: AbortSignal) => Promise<number>;
export type ResponsesInputTokenCounter = (
  request: ResponsesTokenCountRequest, signal?: AbortSignal, providerCount?: ResponsesProviderTokenCounter,
) => number | Promise<number>;

export class OpenAIResponsesContextAdapter implements RunContextAdapter<ResponseInputItem> {
  readonly toolResults = responsesToolResultProjector;
  get continuationIdentity(): string {
    return fingerprintResponsesTransport(this.client, this.model);
  }

  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
    readonly contextWindowTokens: number | undefined,
    readonly reservedOutputTokens: number,
    private readonly instructions?: string | null,
    private readonly tools?: readonly Tool[],
    private readonly inputTokenCounter?: ResponsesInputTokenCounter,
    private readonly executionContext?: ToolExecutionContext,
    private readonly countOptions?: Pick<InputTokenCountParams, 'text' | 'reasoning' | 'parallel_tool_calls' | 'tool_choice'>,
  ) { }

  async countTokens(items: readonly ResponseInputItem[], signal?: AbortSignal): Promise<number> {
    const request: ResponsesTokenCountRequest = {
      ...this.countOptions,
      model: this.model,
      input: [...items],
      // Count the larger compaction envelope too, so preservation guidance cannot
      // push an otherwise full request beyond the provider window.
      instructions: compactionInstructions(this.instructions),
      tools: this.tools ? [...this.tools] : undefined,
    };
    const providerCount: ResponsesProviderTokenCounter = async (body, abortSignal) => {
      const result = await this.client.responses.inputTokens.count(body, { signal: abortSignal, maxRetries: 0 });
      return result.input_tokens;
    };

    return this.inputTokenCounter
      ? this.inputTokenCounter(request, signal, providerCount)
      : providerCount(request, signal);
  }

  async compact(items: readonly ResponseInputItem[], _targetInputTokens: number, signal?: AbortSignal): Promise<ResponseInputItem[]> {
    // Native compaction exposes no output-token setting. Reserve the full known
    // model window rather than pretending the ordinary generation cap applies.
    const settle = await this.executionContext?.reserveAdditionalModelRequest?.(this.contextWindowTokens ?? this.reservedOutputTokens);
    const result = await this.client.responses.compact({
      model: this.model,
      input: items.map((item, index) => normalizeHistoricalAssistantMessage(item, index)),
      instructions: compactionInstructions(this.instructions),
    }, { signal, ...(settle ? { maxRetries: 0 } : {}) });

    await settle?.(responseUsage(result.usage));

    // The endpoint returns the complete canonical window. Do not filter, summarize,
    // reorder or prune its opaque compaction items or retained messages.
    return result.output as unknown as ResponseInputItem[];
  }
}

function normalizeHistoricalAssistantMessage(item: ResponseInputItem, index: number): ResponseInputItem {
  if (!('role' in item) || item.role !== 'assistant' || !('content' in item) || typeof item.content !== 'string') {
    return item;
  }

  // Canonical history uses easy assistant messages. The compact endpoint can echo
  // these as assistant/input_text, which is not valid on a subsequent request.
  // Supply the standard assistant output shape before compaction; its returned
  // canonical window remains completely untouched.
  return {
    type: 'message',
    id: `msg_gaia_history_${index}`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: item.content, annotations: [], logprobs: [] }],
  };
}
