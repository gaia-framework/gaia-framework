import { observeResponsesRequest } from '../../../services/chat/InferenceObservation.js';
import type OpenAI from 'openai';
import { HOSTED_REVIEW_TOKENS, requiresHostedReview } from '../providers/openai/responses/OpenAIHostedVideoReview.js';
import { assertInlineMediaLimit } from '../providers/openai/responses/OpenAIConversationMedia.js';
import type { ResponseInputItem, ResponseUserInputContent, Tool } from 'openai/resources/responses/responses.js';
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
    private readonly projectMedia?: (items: ResponseInputItem[]) => ResponseInputItem[],
    private readonly hostedVideo = false,
    private readonly telemetryModel = model,
  ) { }

  countAccuracy: 'measured' | 'estimated' = 'estimated';

  async countTokens(items: readonly ResponseInputItem[], signal?: AbortSignal): Promise<number> {
    let measured: number | undefined;
    const request: ResponsesTokenCountRequest = {
      ...this.countOptions,
      model: this.model,
      input: this.projectMedia?.([...items]) ?? [...items],
      // Count the larger compaction envelope too, so preservation guidance cannot
      // push an otherwise full request beyond the provider window.
      instructions: compactionInstructions(this.instructions),
      tools: this.tools ? [...this.tools] : undefined,
    };
    const providerCount: ResponsesProviderTokenCounter = async (body, abortSignal) => {
      const { request, overhead } = tokenCountProjection(body);
      // SDK 7.73's narrower count schema omits inline audio, which the API
      // accepts. Keep this compatibility boundary after video projection.
      const result = await this.client.responses.inputTokens.count(
        request as InputTokenCountParams, { signal: abortSignal, maxRetries: 0 },
      );
      if (overhead === 0) measured = result.input_tokens;
      return result.input_tokens + overhead;
    };

    const count = this.inputTokenCounter
      ? await this.inputTokenCounter(request, signal, providerCount)
      : await providerCount(request, signal);

    const review = this.hostedVideo && requiresHostedReview(request.tools)
      && items.some(item => 'role' in item && item.role === 'user' && Array.isArray(item.content)
        && item.content.some(part => part.type === 'input_video_reference'));
    this.countAccuracy = !review && measured === count ? 'measured' : 'estimated';
    return review ? count + HOSTED_REVIEW_TOKENS : count;
  }

  async compact(items: readonly ResponseInputItem[], _targetInputTokens: number, signal?: AbortSignal): Promise<ResponseInputItem[]> {
    // Native compaction exposes no output-token setting. Reserve the full known
    // model window rather than pretending the ordinary generation cap applies.
    const settle = await this.executionContext?.reserveAdditionalModelRequest?.(this.contextWindowTokens ?? this.reservedOutputTokens);
    const result = await observeResponsesRequest(this.telemetryModel, () => this.client.responses.compact({
      model: this.model,
      input: items.map((item, index) => normalizeHistoricalAssistantMessage(item, index)),
      instructions: compactionInstructions(this.instructions),
    }, { signal, ...(settle ? { maxRetries: 0 } : {}) }), signal);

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

/**
 * The count endpoint excludes video tools and references. Count the actual image
 * and audio payloads as user content and reserve space for the video envelopes.
 * Never use this projection for generation, compaction or saved history.
 */
function tokenCountProjection(request: ResponsesTokenCountRequest) {
  if (request.model !== 'gpt-6.3-astra') return { request, overhead: 0 };

  assertInlineMediaLimit(request.input);
  let overhead = 0;
  const input = request.input.map((item): ResponseInputItem => {
    if ('role' in item && item.role === 'user' && Array.isArray(item.content)) {
      const content = item.content.map((part): ResponseUserInputContent => {
        if (part.type !== 'input_video_reference') return part;
        overhead += 256;
        return { type: 'input_text', text: '[Video attachment]' };
      });
      return { ...item, role: 'user', content };
    }

    if (item.type === 'video_read_call_output' && typeof item.output !== 'string') {
      const content: ResponseUserInputContent[] = [{ type: 'input_text', text: '[Video read]' }];
      for (const frame of item.output.frames ?? []) {
        content.push({ type: 'input_image', image_url: frame.image_url, detail: 'high' });
      }
      if (item.output.audio) content.push({ type: 'input_audio', audio_url: item.output.audio.audio_url });
      overhead += 128 + content.length * 32;
      return { role: 'user', content };
    }

    if (item.type?.startsWith('video_')) {
      overhead += 128;
      return { role: 'user', content: JSON.stringify(item) };
    }

    return item;
  });

  const tools = request.tools?.filter(tool => tool.type !== 'video_read');
  return { request: { ...request, input, tools }, overhead };
}
