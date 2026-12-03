import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { FunctionCallingConfigMode, GoogleGenAI, ThinkingLevel, type Content } from '@google/genai';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS, CONTEXT_SUMMARY_JSON_SCHEMA } from '../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { anthropicContextCodec, googleContextCodec } from '../../../build/src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { buildGoogleTokenCountRequest } from '../../../build/src/core/infrastructure/ai/llm/providers/google/GoogleTokenCountRequest.js';
import type { RetentionHistoryEntry } from './ContextRetentionScenario.ts';
import { DENSE_RECEIPT_INSTRUCTIONS, DENSE_RETENTION_INSTRUCTIONS, DENSE_RETENTION_TOOL, type DenseRetentionFact } from './DensePortableRetentionScenario.ts';

export type PortableWindowProvider = 'google' | 'anthropic';
export interface PortableWindowDriver {
  model: string;
  window: number;
  adapter: RunContextAdapter<unknown>;
  verifyMetadata(signal: AbortSignal): Promise<Record<string, unknown>>;
  entries(entries: readonly RetentionHistoryEntry[]): unknown[];
  requestTool(items: unknown[], prompt: string, signal: AbortSignal): Promise<{ items: unknown[]; arguments: unknown; callId: string }>;
  receipt(items: unknown[], callId: string, receipt: string, signal: AbortSignal): Promise<{ items: unknown[]; text: string }>;
}

export async function countDenseTaskState(driver: Pick<PortableWindowDriver, 'adapter' | 'entries'>,
  facts: readonly DenseRetentionFact[], signal: AbortSignal): Promise<number> {
  const denseCount = await driver.adapter.countTokens(driver.entries([{ role: 'user', text: JSON.stringify(facts) }]), signal);
  const baselineCount = await driver.adapter.countTokens(driver.entries([{ role: 'user', text: 'baseline' }]), signal);
  const tokens = denseCount - baselineCount;
  assert(tokens > 8192, 'The actual provider must count more than 8192 tokens of independent pending facts');
  return tokens;
}

interface PortableWindowWireRequest {
  readonly kind: 'count' | 'summary' | 'continuation';
  readonly body: string;
  readonly parsed: Record<string, unknown>;
  readonly outputTokens: number;
  readonly bytes: number;
}

export interface PortableWindowLimits {
  maximumCounts?: number;
  maximumSummaryRequests?: number;
  maximumSummaryOutputTokens?: number;
  maximumInputBytes?: number;
  maximumContinuationRequests?: number;
}

export interface PortableWindowOptions {
  contextWindowTokens?: number;
  maxSummaryOutputTokens?: number;
}

export interface PortableWindowBudgetSnapshot extends Record<string, unknown> {
  countRequests: number;
  generationRequests: number;
  summaryRequests: number;
  continuationRequests: number;
  generationInputBytes: number;
  requests: Record<string, unknown>[];
}

/** Reserve each wire request before sending it; SDK retries are disabled on both clients. */
export class PortableWindowBudget {
  readonly requests: Record<string, unknown>[] = [];
  readonly summaries: Record<string, unknown>[] = [];
  private inputBytes = 0;
  private generations = 0;
  private counts = 0;
  private summaryRequests = 0;
  private metadataRequests = 0;
  private continuationRequests = 0;

  constructor(private readonly persist: () => Promise<void>, private readonly transport: typeof fetch = fetch,
    private readonly maximumGenerations = 27, private readonly limits: PortableWindowLimits = {}) {}

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert(['api.anthropic.com', 'generativelanguage.googleapis.com'].includes(url.hostname));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method === 'GET') {
      return this.fetchMetadata(url, input, init);
    }

    const request = await this.readRequest(url, input, init);
    const reservation = this.reserveRequest(request);
    await this.persist();

    const response = await this.transport(input, init);
    await this.recordResponse(request, reservation, response);

    return response;
  };

  private fetchMetadata(url: URL, input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    assert(++this.metadataRequests <= 1 && /\/models\/[^/]+$/.test(url.pathname), 'Only one intended model metadata read is allowed');

    return this.transport(input, init);
  }

  private async readRequest(url: URL, input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<PortableWindowWireRequest> {
    let body = '';
    if (typeof init?.body === 'string') {
      body = init.body;
    } else if (input instanceof Request) {
      body = await input.clone().text();
    }

    assert(body, 'Every provider request must have a readable JSON body');

    const parsed = JSON.parse(body) as Record<string, unknown>;
    const count = url.pathname.endsWith(':countTokens') || url.pathname.endsWith('/count_tokens');
    assert(count || url.pathname.endsWith(':generateContent') || url.pathname.endsWith('/messages'));

    const summary = !count && body.includes(CONTEXT_SUMMARY_INSTRUCTIONS.split('\n')[0]);
    const outputTokens = Number(parsed.max_tokens ?? (parsed.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens);
    const generationKind = summary ? 'summary' : 'continuation';

    return { kind: count ? 'count' : generationKind, body, parsed, outputTokens, bytes: Buffer.byteLength(body) };
  }

  private reserveRequest(request: PortableWindowWireRequest): Record<string, unknown> {
    this.enforceRequestBudget(request);

    const reservation: Record<string, unknown> = { kind: request.kind,
      bytes: request.bytes, sha256: createHash('sha256').update(request.body).digest('hex'),
      maxOutputTokens: request.kind === 'count' ? undefined : request.outputTokens,
      startedAt: new Date().toISOString(), completed: false };
    this.requests.push(reservation);

    return reservation;
  }

  private enforceRequestBudget(request: PortableWindowWireRequest): void {
    if (request.kind === 'count') {
      assert(++this.counts <= (this.limits.maximumCounts ?? 50), 'Provider count API ceiling exceeded');
      return;
    }

    assert(++this.generations <= this.maximumGenerations, 'Generation request ceiling exceeded');
    assert(request.outputTokens > 0 && request.outputTokens <= (request.kind === 'summary'
      ? this.limits.maximumSummaryOutputTokens ?? 65_536 : 4096));
    if (request.kind === 'summary') assert(++this.summaryRequests <= (this.limits.maximumSummaryRequests ?? 3), 'Summary request ceiling exceeded');
    if (request.kind === 'continuation') assert(++this.continuationRequests <= (this.limits.maximumContinuationRequests ?? this.maximumGenerations),
      'Continuation request ceiling exceeded');

    this.inputBytes += request.bytes;
    assert(this.inputBytes <= (this.limits.maximumInputBytes ?? 20_000_000), 'Paid generation request byte ceiling exceeded');
  }

  private async recordResponse(request: PortableWindowWireRequest, reservation: Record<string, unknown>, response: Response): Promise<void> {
    reservation.httpStatus = response.status;
    if (response.ok && request.parsed.stream !== true) {
      const result = await response.clone().json() as Record<string, unknown>;
      reservation.usage = result.usage ?? result.usageMetadata;
      reservation.modelVersion = result.modelVersion ?? result.model;
      assert(request.kind === 'count' || reservation.usage, 'Every generation must provide actual usage');
      reservation.completed = true;
    }

    await this.persist();
  }

  async completeStreamingSummary(usage: unknown, model: string): Promise<void> {
    const request = this.requests.at(-1);
    assert(request?.kind === 'summary' && request.completed === false && request.httpStatus === 200);
    request.usage = usage;
    request.modelVersion = model;
    request.completed = true;
    await this.persist();
  }

  snapshot(): PortableWindowBudgetSnapshot {
    return { countRequests: this.counts, generationRequests: this.generations, summaryRequests: this.summaryRequests,
      metadataRequests: this.metadataRequests,
      generationInputBytes: this.inputBytes, maximumGenerationInputBytes: this.limits.maximumInputBytes ?? 20_000_000,
      maximumGenerationRequests: this.maximumGenerations,
      continuationRequests: this.continuationRequests,
      maximumContinuationRequests: this.limits.maximumContinuationRequests ?? this.maximumGenerations,
      maximumCountRequests: this.limits.maximumCounts ?? 50,
      maximumSummaryRequests: this.limits.maximumSummaryRequests ?? 3,
      maximumSummaryOutputTokens: this.limits.maximumSummaryOutputTokens ?? 65_536,
      maximumContinuationOutputTokens: 4096, requests: this.requests, summaries: this.summaries };
  }
}

export function createPortableWindowDriver(provider: PortableWindowProvider, budget: PortableWindowBudget,
  options: PortableWindowOptions = {}): PortableWindowDriver {
  return provider === 'google' ? googleDriver(budget, options) : anthropicDriver(budget, options);
}

function googleDriver(budget: PortableWindowBudget, options: PortableWindowOptions): PortableWindowDriver {
  const model = 'gemini-3.5-flash';
  const window = options.contextWindowTokens ?? 1_048_576;
  const summaryCeiling = options.maxSummaryOutputTokens ?? 65_536;
  assert(window > 4096 && window <= 1_048_576 && summaryCeiling > 0 && summaryCeiling <= 65_536);
  const client = new GoogleGenAI({ apiKey: required('GOOGLE_AI_API_KEY'),
    httpOptions: { timeout: 240_000, retryOptions: { attempts: 1 }, fetch: budget.fetch } });
  const tools = [{ functionDeclarations: [{ name: DENSE_RETENTION_TOOL.name, description: DENSE_RETENTION_TOOL.description,
    parametersJsonSchema: DENSE_RETENTION_TOOL.parameters }] }];
  const summaryContents = (items: readonly Content[]): Content[] => [...items, { role: 'user', parts: [{ text: 'Return the requested summary JSON.' }] }];
  const countTokens = async (items: readonly Content[], summary: boolean, signal?: AbortSignal) => {
    const response = await client.models.countTokens(buildGoogleTokenCountRequest(model, summary ? summaryContents(items) : items, {
      instructions: summary ? CONTEXT_SUMMARY_INSTRUCTIONS : DENSE_RETENTION_INSTRUCTIONS,
      tools: summary ? [] : tools, responseJsonSchema: summary ? CONTEXT_SUMMARY_JSON_SCHEMA : undefined,
    }, signal));
    assert(Number.isSafeInteger(response.totalTokens) && response.totalTokens! >= 0);
    return response.totalTokens!;
  };
  const adapter = new PortableContextAdapter(window, 4096, googleContextCodec, {
    maxSummaryOutputTokens: summaryCeiling,
    countTokens: (items, signal) => countTokens(items, false, signal),
    countSummaryTokens: (items, signal) => countTokens(items, true, signal),
    summarize: async (items, maxTokens, signal) => {
      const response = await client.models.generateContent({ model, contents: summaryContents(items), config: {
        systemInstruction: CONTEXT_SUMMARY_INSTRUCTIONS, tools: [], maxOutputTokens: maxTokens,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }, responseMimeType: 'application/json',
        responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA, abortSignal: signal,
      } });
      budget.summaries.push({ text: response.text, maxTokens, finishReason: response.candidates?.[0]?.finishReason, usage: response.usageMetadata });
      assert.equal(response.candidates?.[0]?.finishReason, 'STOP');
      assert.equal(response.functionCalls?.length ?? 0, 0);
      return response.text ?? '';
    },
  });
  return {
    model, window, adapter: adapter as RunContextAdapter<unknown>, entries: googleEntries,
    verifyMetadata: async signal => {
      const metadata = await client.models.get({ model, config: { abortSignal: signal } });
      assert.equal(metadata.inputTokenLimit, 1_048_576);
      assert((metadata.outputTokenLimit ?? 0) >= summaryCeiling);
      return { name: metadata.name, version: metadata.version, inputTokenLimit: metadata.inputTokenLimit, outputTokenLimit: metadata.outputTokenLimit };
    },
    requestTool: async (items, prompt, signal) => {
      const input: Content[] = [...items as Content[], { role: 'user', parts: [{ text: prompt }] }];
      const response = await client.models.generateContent({ model, contents: input, config: {
        systemInstruction: DENSE_RETENTION_INSTRUCTIONS, tools, maxOutputTokens: 4096, abortSignal: signal,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [DENSE_RETENTION_TOOL.name] } },
      } });
      const calls = response.functionCalls ?? [];
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, DENSE_RETENTION_TOOL.name);
      const output = response.candidates?.[0]?.content;
      assert(output);
      const callId = calls[0].id ?? randomUUID();
      for (const part of output.parts ?? []) if (part.functionCall) part.functionCall.id = callId;
      return { items: [...input, output], arguments: calls[0].args, callId };
    },
    receipt: async (items, callId, receipt, signal) => {
      const input: Content[] = [...items as Content[], { role: 'user', parts: [{ functionResponse: {
        id: callId, name: DENSE_RETENTION_TOOL.name, response: { status: 'completed', receipt },
      } }] }];
      const count = await client.models.countTokens(buildGoogleTokenCountRequest(model, input, {
        instructions: DENSE_RECEIPT_INSTRUCTIONS, tools: [],
      }, signal));
      assert(Number.isSafeInteger(count.totalTokens) && count.totalTokens! >= 0 && count.totalTokens! + 4096 <= window,
        'The exact receipt envelope must fit the configured context window');
      const response = await client.models.generateContent({ model, contents: input, config: {
        systemInstruction: DENSE_RECEIPT_INSTRUCTIONS, tools: [], maxOutputTokens: 4096, abortSignal: signal,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      } });
      assert.equal(response.candidates?.[0]?.finishReason, 'STOP');
      assert(response.candidates?.[0]?.content);
      return { items: [...input, response.candidates[0].content], text: response.text ?? '' };
    },
  };
}

function anthropicDriver(budget: PortableWindowBudget, options: PortableWindowOptions): PortableWindowDriver {
  const model = 'claude-sonnet-4-6';
  const window = options.contextWindowTokens ?? 1_000_000;
  const summaryCeiling = options.maxSummaryOutputTokens ?? 65_536;
  assert(window > 4096 && window <= 1_000_000 && summaryCeiling > 0 && summaryCeiling <= 128_000);
  const client = new Anthropic({ apiKey: required('ANTHROPIC_API_KEY'), maxRetries: 0, timeout: 240_000, fetch: budget.fetch });
  const tools: Anthropic.Messages.Tool[] = [{ name: DENSE_RETENTION_TOOL.name, description: DENSE_RETENTION_TOOL.description,
    input_schema: DENSE_RETENTION_TOOL.parameters as Anthropic.Messages.Tool.InputSchema }];
  const summaryMessages = (items: readonly Anthropic.Messages.MessageParam[]): Anthropic.Messages.MessageParam[] =>
    [...items, { role: 'user', content: 'Return the requested summary JSON.' }];
  const countTokens = async (items: readonly Anthropic.Messages.MessageParam[], summary: boolean, signal?: AbortSignal) =>
    (await client.messages.countTokens({ model, messages: summary ? summaryMessages(items) : [...items],
      system: summary ? CONTEXT_SUMMARY_INSTRUCTIONS : DENSE_RETENTION_INSTRUCTIONS, tools: summary ? [] : tools }, { signal })).input_tokens;
  const adapter = new PortableContextAdapter(window, 4096, anthropicContextCodec, {
    maxSummaryOutputTokens: summaryCeiling,
    countTokens: (items, signal) => countTokens(items, false, signal),
    countSummaryTokens: (items, signal) => countTokens(items, true, signal),
    summarize: async (items, maxTokens, signal) => {
      const stream = client.messages.stream({ model, messages: summaryMessages(items), system: CONTEXT_SUMMARY_INSTRUCTIONS,
        tools: [], max_tokens: maxTokens }, { signal });
      let response: Anthropic.Messages.Message;
      try {
        response = await stream.finalMessage();
      } finally {
        stream.abort();
      }
      await budget.completeStreamingSummary(response.usage, response.model);
      const text = response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
      budget.summaries.push({ text, maxTokens, finishReason: response.stop_reason, usage: response.usage });
      assert.equal(response.stop_reason, 'end_turn');
      assert.equal(response.content.filter(block => block.type === 'tool_use').length, 0);
      return text;
    },
  });
  return {
    model, window, adapter: adapter as RunContextAdapter<unknown>, entries: anthropicEntries,
    verifyMetadata: async signal => {
      const metadata = await client.models.retrieve(model, {}, { signal });
      const limits = metadata as unknown as Record<string, unknown>;
      assert.equal(limits.max_input_tokens, 1_000_000);
      assert(Number(limits.max_tokens) >= summaryCeiling);
      return { id: metadata.id, displayName: metadata.display_name, maxInputTokens: limits.max_input_tokens, maxOutputTokens: limits.max_tokens };
    },
    requestTool: async (items, prompt, signal) => {
      const input: Anthropic.Messages.MessageParam[] = [...items as Anthropic.Messages.MessageParam[], { role: 'user', content: prompt }];
      const response = await client.messages.create({ model, messages: input, system: DENSE_RETENTION_INSTRUCTIONS, tools,
        tool_choice: { type: 'tool', name: DENSE_RETENTION_TOOL.name, disable_parallel_tool_use: true }, max_tokens: 4096 }, { signal });
      const calls = response.content.filter(block => block.type === 'tool_use');
      assert.equal(response.stop_reason, 'tool_use');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, DENSE_RETENTION_TOOL.name);
      return { items: [...input, { role: 'assistant', content: response.content }], arguments: calls[0].input, callId: calls[0].id };
    },
    receipt: async (items, callId, receipt, signal) => {
      const input: Anthropic.Messages.MessageParam[] = [...items as Anthropic.Messages.MessageParam[], { role: 'user',
        content: [{ type: 'tool_result', tool_use_id: callId, content: JSON.stringify({ status: 'completed', receipt }) }] }];
      const count = await client.messages.countTokens({ model, messages: input, system: DENSE_RECEIPT_INSTRUCTIONS, tools: [] }, { signal });
      assert(Number.isSafeInteger(count.input_tokens) && count.input_tokens >= 0 && count.input_tokens + 4096 <= window,
        'The exact receipt envelope must fit the configured context window');
      const response = await client.messages.create({ model, messages: input, system: DENSE_RECEIPT_INSTRUCTIONS,
        tools: [], max_tokens: 4096 }, { signal });
      assert.equal(response.stop_reason, 'end_turn');
      return { items: [...input, { role: 'assistant', content: response.content }],
        text: response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') };
    },
  };
}

function googleEntries(entries: readonly RetentionHistoryEntry[]): Content[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { role: 'user', parts: [{ functionResponse: { id: entry.toolCallId, name: entry.toolName, response: { text: entry.text } } }] };
    if (entry.toolName) return { role: 'model', parts: [{ functionCall: { id: entry.toolCallId, name: entry.toolName, args: entry.arguments } }] };
    return { role: entry.role === 'assistant' ? 'model' : 'user', parts: [{ text: entry.text }] };
  });
}

function anthropicEntries(entries: readonly RetentionHistoryEntry[]): Anthropic.Messages.MessageParam[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: entry.toolCallId!, content: entry.text }] };
    if (entry.toolName) return { role: 'assistant', content: [{ type: 'tool_use', id: entry.toolCallId!, name: entry.toolName, input: entry.arguments }] };
    return { role: entry.role, content: entry.text };
  });
}

function required(name: string): string { const value = process.env[name]; assert(value, `Supply ${name}`); return value; }
