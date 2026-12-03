import type Anthropic from '@anthropic-ai/sdk';
import type { Content } from '@google/genai';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import type { RunApprovalJsonValue } from '../../../../../domain/models/runs/RunApproval.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { boundRunToolResult, type RetainedRunToolResult, type RunToolResultProjector } from '../../../../../domain/services/runs/RunToolResultContext.js';
import { formatOpenAIResponsesFunctionCallOutput } from '../../providers/openai/responses/OpenAIResponsesToolOutputFormatter.js';

type Lookup = (id: string | undefined) => RunApprovalJsonValue | undefined;

/** Locate native result slots once; do not interpret arbitrary result text as authority. */
function projector<T>(rewrite: (item: T, lookup: Lookup) => T, calls: (item: T) => readonly string[]): RunToolResultProjector<T> {
  return (items, results) => {
    const registered = new Map(results.map(result => [result.reference.providerCallId, result]));
    const matched = new Set<string>();
    const latestCalls = new Map<string, number>();
    for (const [index, item] of items.entries()) for (const id of calls(item)) latestCalls.set(id, index);
    const current = (id: string | undefined, index: number): id is string =>
      !!id && registered.has(id) && index >= (latestCalls.get(id) ?? 0);

    for (const [index, item] of items.entries()) rewrite(item, id => {
      if (!current(id, index)) return undefined;
      if (matched.has(id)) throw new RunRecoveryRequiredError();

      matched.add(id);
      return undefined;
    });

    return {
      results: [...matched].map(id => registered.get(id)!),
      apply: outputs => items.map((item, index) => rewrite(item, id =>
        current(id, index) && matched.has(id) ? outputs.get(id) : undefined)),
    };
  };
}

export function chatToolResultProjector<T extends {
  role?: string; tool_call_id?: string | null; tool_calls?: readonly { id?: string }[] | null;
}>(): RunToolResultProjector<T> {
  return projector((item, lookup) => {
    if (item.role !== 'tool') return item;

    const output = lookup(item.tool_call_id ?? undefined);

    return output === undefined ? item : { ...item, content: JSON.stringify(output) };
  }, item => item.role === 'assistant' ? (item.tool_calls ?? []).flatMap(call => call.id ? [call.id] : []) : []);
}

export const responsesToolResultProjector: RunToolResultProjector<ResponseInputItem> = projector((item, lookup) => {
  if (item.type !== 'function_call_output') return item;

  const output = lookup(item.call_id ?? undefined);

  return output === undefined ? item : { ...item, output: formatOpenAIResponsesFunctionCallOutput(output) };
}, item => item.type === 'function_call' ? [item.call_id] : []);

export const anthropicToolResultProjector: RunToolResultProjector<Anthropic.Messages.MessageParam> = projector((item, lookup) => {
  if (item.role !== 'user' || typeof item.content === 'string') return item;

  return { ...item, content: item.content.map(block => {
    if (block.type !== 'tool_result') return block;

    const output = lookup(block.tool_use_id);

    return output === undefined ? block : { ...block, content: JSON.stringify(output) };
  }) };
}, item => item.role === 'assistant' && Array.isArray(item.content)
  ? item.content.flatMap(block => block.type === 'tool_use' ? [block.id] : []) : []);

export const googleToolResultProjector: RunToolResultProjector<Content> = (items, results) => {
  // Older Gemini calls have no wire ID. Only bind the latest result batch, using
  // its ordered name and exact existing projection, never a name-only history match.
  const last = items.reduce((found, item, index) => item.parts?.some(part => part.functionResponse) ? index : found, -1);
  const remaining = [...results];
  const slots = new Map<object, RetainedRunToolResult>();
  const matchedIds = new Set<string>();

  for (const part of items[last]?.parts ?? []) {
    const response = part.functionResponse;
    if (!response) continue;

    if (response.id && matchedIds.has(response.id)) throw new RunRecoveryRequiredError();

    const index = remaining.findIndex(result => response.id
      ? result.reference.providerCallId === response.id
      : matchesIdlessGoogleResult(result, response.name, response.response));
    if (index < 0) continue;

    if (response.id) matchedIds.add(response.id);
    slots.set(part, remaining.splice(index, 1)[0]);
  }

  return {
    results: [...slots.values()],
    apply: outputs => items.map((item, index) => index !== last ? item : {
      ...item,
      parts: item.parts?.map(part => {
        const result = slots.get(part);
        const value = result && outputs.get(result.reference.providerCallId);
        if (value === undefined || !part.functionResponse) return part;

        const response = part.functionResponse.response ?? {};
        const key = Object.hasOwn(response, 'error') ? 'error' : 'output';

        return { ...part, functionResponse: { ...part.functionResponse, response: { ...response, [key]: value } } };
      }),
    }),
  };
};

function matchesIdlessGoogleResult(result: RetainedRunToolResult, name: string | undefined, response: unknown): boolean {
  if (!result.reference.providerCallId.includes(':call:') || result.toolName !== name
    || !response || typeof response !== 'object') return false;

  const error = 'error' in response ? response.error : undefined;
  const value = 'output' in response ? response.output : error;

  return JSON.stringify(value) === JSON.stringify(boundRunToolResult(result.value, result.reference));
}
