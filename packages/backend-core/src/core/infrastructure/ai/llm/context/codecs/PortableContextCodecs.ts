import type Anthropic from '@anthropic-ai/sdk';
import type { Content } from '@google/genai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { RunContextManagementError } from '../../../../../domain/errors/RunContextManagementError.js';
import type { PortableContextCodec } from '../PortableContextAdapter.js';
import { googleToolResultProjector, anthropicToolResultProjector, chatToolResultProjector, responsesToolResultProjector } from './RunToolResultCodecs.js';
import { createRunMediaContextCodec } from './RunMediaContextCodecs.js';

interface ToolEdges {
  calls: string[];
  results: string[];
}

function partition<T>(items: readonly T[], edges: (item: T) => ToolEdges, pinned: (item: T) => boolean, retainExchange?: (item: T) => boolean) {
  const fixed = items.filter(pinned);
  const messages = items.filter(item => !pinned(item));
  const pending = new Map<string, number>();
  const safeBoundaries: number[] = [];

  for (const [index, item] of messages.entries()) {
    updatePendingCalls(pending, edges(item));

    if (pending.size === 0) safeBoundaries.push(index + 1);
  }

  if (pending.size !== 0) {
    throw new RunContextManagementError('invalid_compaction');
  }

  // Retain at least four recent native messages; move the boundary backward to
  // keep tool requests and every parallel result together.
  let cut = 0;

  for (const boundary of safeBoundaries) {
    if (boundary > messages.length - 4) break;

    cut = boundary;
  }

  if (!retainExchange) return { pinned: fixed, history: messages.slice(0, cut), recent: messages.slice(cut) };

  const history: T[] = [];
  const retained: T[] = [];
  let start = 0;

  for (const end of safeBoundaries.filter(boundary => boundary <= cut)) {
    const exchange = messages.slice(start, end);

    (exchange.some(retainExchange) ? retained : history).push(...exchange);
    start = end;
  }

  return { pinned: fixed, history, recent: [...retained, ...messages.slice(cut)] };
}

function updatePendingCalls(pending: Map<string, number>, entry: ToolEdges): void {
  for (const call of entry.calls) {
    pending.set(call, (pending.get(call) ?? 0) + 1);
  }

  for (const result of entry.results) {
    const count = pending.get(result) ?? 0;

    if (count === 0) throw new RunContextManagementError('invalid_compaction');

    if (count === 1) pending.delete(result);
    else pending.set(result, count - 1);
  }
}

export const googleContextCodec: PortableContextCodec<Content> = {
  media: createRunMediaContextCodec<Content>('google'),
  toolResults: googleToolResultProjector,
  partition: (items, retain) => partition(items, item => ({
    calls: (item.parts ?? []).flatMap(part => part.functionCall ? [part.functionCall.id ?? part.functionCall.name ?? ''] : []),
    results: (item.parts ?? []).flatMap(part => part.functionResponse ? [part.functionResponse.id ?? part.functionResponse.name ?? ''] : []),
  }), () => false, retain),
  summaryMessage: text => ({ role: 'model', parts: [{ text }] }),
};

export const anthropicContextCodec: PortableContextCodec<Anthropic.Messages.MessageParam> = {
  media: createRunMediaContextCodec<Anthropic.Messages.MessageParam>('anthropic'),
  toolResults: anthropicToolResultProjector,
  partition: (items, retain) => partition(items, item => {
    const content = typeof item.content === 'string' ? [] : item.content;

    return {
      calls: content.flatMap(block => block.type === 'tool_use' ? [block.id] : []),
      results: content.flatMap(block => block.type === 'tool_result' ? [block.tool_use_id] : []),
    };
  }, () => false, retain),
  summaryMessage: text => ({ role: 'assistant', content: text }),
};

interface CompatibleChatContextMessage {
  role?: string;
  tool_calls?: readonly { id?: string }[] | null;
  tool_call_id?: string | null;
}

export function createChatContextCodec<T extends CompatibleChatContextMessage>(summaryMessage: (text: string) => T): PortableContextCodec<T> {
  return {
    media: createRunMediaContextCodec<T>('chat'),
    toolResults: chatToolResultProjector<T>(),
    partition: (items, retain) => partition(items, item => {
      if (!item.role) throw new RunContextManagementError('invalid_compaction');

      if (item.role === 'tool' && !item.tool_call_id) {
        throw new RunContextManagementError('invalid_compaction');
      }

      if (item.tool_calls?.some(call => !call.id)) throw new RunContextManagementError('invalid_compaction');

      return {
        calls: item.role === 'assistant' ? (item.tool_calls ?? []).map(call => call.id!) : [],
        results: item.role === 'tool' ? [item.tool_call_id!] : [],
      };
    }, item => item.role === 'system' || item.role === 'developer', retain),
    summaryMessage,
  };
}

// A generated summary belongs to the assistant; its historical claims must not
// acquire the user role merely because the original exchanges were compacted.
export const chatContextCodec = createChatContextCodec<ChatCompletionMessageParam>(text => ({ role: 'assistant', content: text }));

const RESPONSE_CLIENT_CALL_TYPES = new Set(['function_call', 'computer_call', 'custom_tool_call', 'local_shell_call', 'shell_call', 'apply_patch_call']);
const RESPONSE_CLIENT_OUTPUT_TYPES = new Set(['function_call_output', 'computer_call_output', 'custom_tool_call_output', 'local_shell_call_output', 'shell_call_output', 'apply_patch_call_output']);

export const responsesContextCodec: PortableContextCodec<ResponseInputItem> = {
  media: createRunMediaContextCodec<ResponseInputItem>('responses'),
  toolResults: responsesToolResultProjector,
  partition: (items, retain) => partition(items, item => {
    const call = RESPONSE_CLIENT_CALL_TYPES.has(item.type ?? '');
    const result = RESPONSE_CLIENT_OUTPUT_TYPES.has(item.type ?? '');

    if (!call && !result) return { calls: [], results: [] };

    const callId = 'call_id' in item ? item.call_id : undefined;
    const id = item.type === 'local_shell_call_output' ? item.id : callId;

    if (typeof id !== 'string' || !id) {
      throw new RunContextManagementError('invalid_compaction');
    }

    return {
      calls: call ? [id] : [],
      results: result ? [id] : [],
    };
  }, item => 'role' in item && (item.role === 'system' || item.role === 'developer'), retain),
  summaryMessage: text => ({ type: 'message', role: 'assistant', content: text }),
};
