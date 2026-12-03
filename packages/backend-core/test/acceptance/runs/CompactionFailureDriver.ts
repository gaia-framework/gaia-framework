import assert from 'node:assert/strict';
import OpenAI from 'openai';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { chatContextCodec } from '../../../build/src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { OpenAIResponsesContextAdapter } from '../../../build/src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { createPortableWindowDriver, PortableWindowBudget, type PortableWindowDriver } from './PortableModelWindowProviders.ts';
import { DENSE_RETENTION_INSTRUCTIONS, DENSE_RETENTION_TOOL, type DenseRetentionFact } from './DensePortableRetentionScenario.ts';
import type { RetentionHistoryEntry } from './ContextRetentionScenario.ts';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import { RETENTION_STRESS_WINDOW } from './PortableRetentionStress.ts';

export type CompactionFaultProvider = 'openai' | 'google' | 'anthropic' | 'offline-native' | 'offline-portable';

export function compactionFailureDriver(provider: CompactionFaultProvider, transport: typeof fetch,
  facts: readonly DenseRetentionFact[]): PortableWindowDriver {
  if (provider === 'google' || provider === 'anthropic') {
    const budget = new PortableWindowBudget(async () => undefined, transport, 12, {
      maximumCounts: 64, maximumSummaryRequests: 6, maximumSummaryOutputTokens: 32_768, maximumInputBytes: 12_000_000,
    });
    return createPortableWindowDriver(provider, budget, { contextWindowTokens: RETENTION_STRESS_WINDOW, maxSummaryOutputTokens: 32_768 });
  }
  if (provider === 'offline-portable') return offlinePortableDriver(transport, facts);

  return nativeDriver(provider, transport);
}

function nativeDriver(provider: 'openai' | 'offline-native', transport: typeof fetch): PortableWindowDriver {
  const model = provider === 'openai' ? process.env.GAIA_COMPACTION_FAULT_OPENAI_MODEL : 'offline-native';
  assert(model, 'Select GAIA_COMPACTION_FAULT_OPENAI_MODEL explicitly');
  const key = provider === 'openai' ? process.env.OPENAI_API_KEY : 'offline-fixture';
  assert(key, 'Supply OPENAI_API_KEY for opted-in native fault acceptance');
  const client = new OpenAI({ apiKey: key, fetch: transport, maxRetries: 0, timeout: 240_000 });
  const tools = [{ type: 'function' as const, ...DENSE_RETENTION_TOOL, strict: true }];
  const adapter = new OpenAIResponsesContextAdapter(client, model, RETENTION_STRESS_WINDOW, 4096, DENSE_RETENTION_INSTRUCTIONS, tools);
  return {
    model, window: RETENTION_STRESS_WINDOW, adapter: adapter as PortableWindowDriver['adapter'], entries: nativeEntries,
    verifyMetadata: async () => ({ model, contextWindowTokens: RETENTION_STRESS_WINDOW, kind: 'explicit-stress-window' }),
    requestTool: async (items, prompt, signal) => {
      const input = [...items, { role: 'user', content: prompt }] as ResponseInputItem[];
      const result = await client.responses.create({ model, input, instructions: DENSE_RETENTION_INSTRUCTIONS,
        tools, tool_choice: { type: 'function', name: DENSE_RETENTION_TOOL.name }, parallel_tool_calls: false, store: false, max_output_tokens: 4096 }, { signal });
      const calls = result.output.filter(item => item.type === 'function_call');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, DENSE_RETENTION_TOOL.name);
      return { items: [...input, ...result.output], arguments: JSON.parse(calls[0].arguments), callId: calls[0].call_id };
    },
    receipt: async (items, callId, receipt, signal) => {
      const input = [...items, { type: 'function_call_output', call_id: callId, output: JSON.stringify({ status: 'completed', receipt }) }] as ResponseInputItem[];
      const result = await client.responses.create({ model, input, instructions: DENSE_RETENTION_INSTRUCTIONS,
        tools, tool_choice: 'none', store: false, max_output_tokens: 4096 }, { signal });
      assert.equal(result.status, 'completed');
      return { items: [...input, ...result.output], text: result.output_text };
    },
  };
}

function nativeEntries(entries: readonly RetentionHistoryEntry[]): ResponseInputItem[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { type: 'function_call_output', call_id: entry.toolCallId!, output: entry.text };
    if (entry.toolName) return { type: 'function_call', call_id: entry.toolCallId!, name: entry.toolName, arguments: JSON.stringify(entry.arguments) };
    return { role: entry.role, content: entry.text };
  });
}

function offlinePortableDriver(transport: typeof fetch, facts: readonly DenseRetentionFact[]): PortableWindowDriver {
  const adapter = new PortableContextAdapter<ChatCompletionMessageParam>(RETENTION_STRESS_WINDOW, 4096, chatContextCodec, {
    countTokens: items => Promise.resolve(Math.ceil(Buffer.byteLength(JSON.stringify(items)) / 4) + 1000),
    countSummaryTokens: items => Promise.resolve(Math.ceil(Buffer.byteLength(JSON.stringify(items)) / 4) + 2000),
    maxSummaryOutputTokens: 32_768,
    summarize: async (history, maxTokens, signal) => {
      const result = await transport('https://fixture.invalid/summary', { method: 'POST', signal,
        body: JSON.stringify({ system: CONTEXT_SUMMARY_INSTRUCTIONS, history, max_tokens: maxTokens }) });
      return (await result.json() as { text: string }).text;
    },
  });
  return {
    model: 'offline-portable', window: RETENTION_STRESS_WINDOW, adapter: adapter as PortableWindowDriver['adapter'],
    entries: entries => entries.map(entry => {
      if (entry.role === 'tool') return { role: 'tool', tool_call_id: entry.toolCallId, content: entry.text };
      if (entry.toolName) return { role: 'assistant', tool_calls: [{ type: 'function', id: entry.toolCallId,
        function: { name: entry.toolName, arguments: JSON.stringify(entry.arguments) } }] };
      return { role: entry.role, content: entry.text };
    }),
    verifyMetadata: async () => ({ offline: true }),
    requestTool: async items => ({ items: [...items], arguments: { tasks: facts }, callId: 'offline-new-plan' }),
    receipt: async (items, _callId, receipt) => ({ items, text: receipt }),
  };
}

export function offlineCompactionTransport(facts: readonly DenseRetentionFact[]): typeof fetch {
  const summary = JSON.stringify({ objective: 'Continue the pending workspace tasks', constraints: ['Never publish or replay completed actions'],
    decisions: [], completedWork: facts.map(fact => fact.completedActionRef), remainingWork: facts.map(fact => JSON.stringify(fact)), resources: [] });
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : await (input as Request).text()) as Record<string, unknown>;
    let result: Record<string, unknown>;
    if (url.pathname.endsWith('/input_tokens')) {
      result = { input_tokens: Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 4) + 1000 };
    } else if (url.pathname.endsWith('/compact')) {
      result = { id: 'offline-compaction', object: 'response.compaction', created_at: 1, output: [{ type: 'message', role: 'assistant',
        id: 'msg_offline_summary', status: 'completed', content: [{ type: 'output_text', text: summary, annotations: [] }] }], usage: { input_tokens: 70_000, output_tokens: 4000 } };
    } else if (url.pathname === '/summary') {
      result = { text: summary, usage: { input_tokens: 70_000, output_tokens: 4000 } };
    } else {
      const toolCall = body.tool_choice !== 'none';
      const items = body.input as Record<string, unknown>[];
      const output = items.at(-1)?.output;
      const receipt = typeof output === 'string' ? (JSON.parse(output) as { receipt: string }).receipt : '';
      result = { id: 'resp_offline', object: 'response', created_at: 1, status: 'completed', model: 'offline-native',
        output: toolCall ? [{ type: 'function_call', name: DENSE_RETENTION_TOOL.name, arguments: JSON.stringify({ tasks: facts }), call_id: 'offline-new-plan', id: 'fc_offline', status: 'completed' }]
          : [{ type: 'message', role: 'assistant', id: 'msg_offline_answer', status: 'completed', content: [{ type: 'output_text', text: receipt, annotations: [] }] }],
        usage: { input_tokens: 5000, output_tokens: 1000 } };
    }
    const bytes = new TextEncoder().encode(JSON.stringify(result));
    // A real incremental body exercises the in-flight crash boundary without any network.
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.slice(0, Math.ceil(bytes.length / 2)));
      setTimeout(() => { controller.enqueue(bytes.slice(Math.ceil(bytes.length / 2))); controller.close(); }, 25);
    } });
    return new Response(stream, { headers: { 'Content-Type': 'application/json' } });
  };
}
