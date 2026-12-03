import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { chatContextCodec } from '../../../build/src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../../../build/src/core/infrastructure/ai/llm/context/counting/ChatContextTokenEstimator.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import type { ContextRetentionDriver, RetentionProviderFailure } from './ContextRetentionProviders.js';
import { RETENTION_INSTRUCTIONS, RETENTION_TOOL, retentionHistory, retentionPadding, type RetentionHistoryEntry } from './ContextRetentionScenario.ts';

export function createChatRetentionDriver(provider: 'openai-chat' | 'groq'): ContextRetentionDriver {
  const client = new OpenAI({
    apiKey: required(provider === 'groq' ? 'GROQ_API_KEY' : 'OPENAI_API_KEY'),
    baseURL: provider === 'groq' ? 'https://api.groq.com/openai/v1' : undefined,
    maxRetries: provider === 'groq' ? 2 : 0,
    timeout: 120_000,
  });
  const model = required(provider === 'groq' ? 'GAIA_CONTEXT_GROQ_MODEL' : 'GAIA_CONTEXT_OPENAI_CHAT_MODEL');
  const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [{ type: 'function', function: RETENTION_TOOL }];
  const pace = createRequestPacer(provider === 'groq' ? 60_000 : 0);
  const paddingPages = provider === 'groq' ? 8 : 12;
  const failures: NonNullable<ContextRetentionDriver['providerFailures']> = [];
  const summaryEvidence: NonNullable<ContextRetentionDriver['summaryEvidence']> = [];
  const adapter = new PortableContextAdapter(128_000, 4096, chatContextCodec, {
    countTokens: items => Promise.resolve(estimateChatRequestTokens({ model, messages: items, tools })),
    summarize: async (items, maxTokens, signal) => {
      await pace(signal);

      const response = await sendChatRequest(client, {
        model,
        messages: [
          { role: 'system', content: CONTEXT_SUMMARY_INSTRUCTIONS },
          ...items,
          { role: 'user', content: 'Return the historical summary JSON now.' },
        ],
        tools: [],
        max_completion_tokens: maxTokens,
      }, failures, signal);
      const choice = response.choices[0];
      summaryEvidence.push({ text: choice.message.content ?? '', maxTokens, finishReason: choice.finish_reason });
      assert.equal(choice.finish_reason, 'stop');
      assert.equal(choice.message.tool_calls?.length ?? 0, 0);

      return choice.message.content ?? '';
    },
  });

  return {
    provider,
    model,
    paddingPages,
    adapter: adapter as RunContextAdapter<unknown>,
    providerFailures: failures,
    summaryEvidence,
    initialItems: chatEntries(retentionHistory(paddingPages)),
    padding: cycle => chatEntries(retentionPadding(cycle, paddingPages)),
    requestTool: async (items, prompt) => {
      const messages: ChatCompletionMessageParam[] = [...items as ChatCompletionMessageParam[], { role: 'user', content: prompt }];
      await pace();

      const response = await sendChatRequest(client, {
        model,
        messages: [{ role: 'system', content: RETENTION_INSTRUCTIONS }, ...messages],
        tools,
        tool_choice: 'required',
        parallel_tool_calls: false,
        max_completion_tokens: 4096,
      }, failures);
      const output = response.choices[0].message;
      const calls = output.tool_calls ?? [];
      assert.equal(calls.length, 1);
      const call = calls[0];
      assert.equal(call.type, 'function');
      assert.equal(call.function.name, RETENTION_TOOL.name);

      return { items: [...messages, output], arguments: JSON.parse(call.function.arguments), callId: call.id };
    },
    appendResult: (items, callId, result) => [...items, { role: 'tool', tool_call_id: callId, content: JSON.stringify(result) }],
    answer: async items => {
      await pace();

      const response = await sendChatRequest(client, {
        model,
        messages: [{ role: 'system', content: RETENTION_INSTRUCTIONS }, ...items as ChatCompletionMessageParam[]],
        tools: [],
        max_completion_tokens: 4096,
      }, failures);
      assert.equal(response.choices[0].finish_reason, 'stop');
      const output = response.choices[0].message;

      return { items: [...items, output], text: output.content ?? '' };
    },
    assertCompaction: items => assert.match(JSON.stringify(items[0]), /Historical context summary/),
  };
}

async function sendChatRequest(
  client: OpenAI,
  body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
  failures: NonNullable<ContextRetentionDriver['providerFailures']>,
  signal?: AbortSignal,
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  try {
    return await client.chat.completions.create(body, { signal });
  } catch (error) {
    const failure = providerFailure(error);
    failures.push(failure);

    // Provider messages can contain account identifiers. Retain only useful numeric limits.
    throw Object.assign(new Error(`Provider request failed: ${JSON.stringify(failure)}`), { status: failure.status });
  }
}

function providerFailure(error: unknown): RetentionProviderFailure {
  const message = error instanceof Error ? error.message : '';

  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    status: error instanceof OpenAI.APIError ? error.status : undefined,
    tokenLimit: capacityNumber(message, /Limit\s*(?::\s*)?([\d,]+)/i),
    requestedTokens: capacityNumber(message, /Requested\s*(?::\s*)?([\d,]+)/i),
  };
}

function capacityNumber(message: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(message);

  return match ? Number(match[1].replaceAll(',', '')) : undefined;
}

function createRequestPacer(intervalMs: number): (signal?: AbortSignal) => Promise<void> {
  let previousRequestAt = 0;

  return async signal => {
    const remaining = intervalMs - (Date.now() - previousRequestAt);

    if (remaining > 0) await delay(remaining, undefined, { signal });

    previousRequestAt = Date.now();
  };
}

function chatEntries(entries: RetentionHistoryEntry[]): ChatCompletionMessageParam[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { role: 'tool', tool_call_id: entry.toolCallId!, content: entry.text };
    if (entry.toolName) return {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: entry.toolCallId!, type: 'function', function: { name: entry.toolName, arguments: JSON.stringify(entry.arguments) } }],
    };

    return { role: entry.role, content: entry.text };
  });
}

function required(name: string): string {
  const value = process.env[name];

  if (!value) throw new Error(`Set ${name} to run the opt-in provider acceptance suite.`);

  return value;
}
