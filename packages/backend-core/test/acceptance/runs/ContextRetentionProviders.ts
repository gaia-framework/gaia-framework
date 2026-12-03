import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { FunctionCallingConfigMode, GoogleGenAI, ThinkingLevel, type Content } from '@google/genai';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import { OpenAIResponsesContextAdapter } from '../../../build/src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS, CONTEXT_SUMMARY_JSON_SCHEMA } from '../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { anthropicContextCodec, googleContextCodec } from '../../../build/src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { RETENTION_INSTRUCTIONS, RETENTION_TOOL, retentionHistory, retentionPadding, type RetentionHistoryEntry } from './ContextRetentionScenario.ts';
import { createChatRetentionDriver } from './ContextRetentionChatProviders.ts';
import { RunContextManagementError } from '../../../build/src/core/domain/errors/RunContextManagementError.js';
import { getGoogleModelProfile } from '../../../build/src/core/infrastructure/ai/llm/providers/google/GoogleConfig.js';
import { buildGoogleTokenCountRequest } from '../../../build/src/core/infrastructure/ai/llm/providers/google/GoogleTokenCountRequest.js';

export type RetentionProvider = 'openai' | 'google' | 'anthropic' | 'openai-chat' | 'groq';

export interface RetentionProviderFailure {
  name: string;
  status?: number;
  tokenLimit?: number;
  requestedTokens?: number;
}

export interface ContextRetentionDriver {
  provider: RetentionProvider;
  model: string;
  paddingPages?: number;
  adapter: RunContextAdapter<unknown>;
  initialItems: unknown[];
  padding(cycle: number): unknown[];
  requestTool(items: unknown[], prompt: string): Promise<{ items: unknown[]; arguments: unknown; callId: string }>;
  appendResult(items: unknown[], callId: string, result: Record<string, unknown>): unknown[];
  answer(items: unknown[]): Promise<{ items: unknown[]; text: string }>;
  assertCompaction(items: unknown[]): void;
  compactionEvidence?: { inputTokens: number; outputTokens: number; output: unknown[] }[];
  compactionFailures?: { name: string; status?: number; reason?: string }[];
  providerFailures?: RetentionProviderFailure[];
  summaryEvidence?: { text: string; maxTokens: number; finishReason?: string; thoughtTokens?: number }[];
}

export function createRetentionDriver(provider: RetentionProvider, options: { contextWindowTokens?: number } = {}): ContextRetentionDriver {
  const driver = resolveDriver(provider, options);
  const originalCompact = driver.adapter.compact.bind(driver.adapter);
  const evidence: NonNullable<ContextRetentionDriver['compactionEvidence']> = [];
  const failures: NonNullable<ContextRetentionDriver['compactionFailures']> = [];
  driver.compactionEvidence = evidence;
  driver.compactionFailures = failures;

  driver.adapter.compact = async (items, target, signal, effectiveContextWindowTokens) => {
    let output: unknown[];

    try {
      output = await originalCompact(items, target, signal, effectiveContextWindowTokens);
    } catch (error) {
      failures.push(compactionFailure(error));
      await preserveCompactionFailure(driver, target);

      throw error;
    }

    evidence.push({
      inputTokens: await driver.adapter.countTokens(items, signal),
      outputTokens: await driver.adapter.countTokens(output, signal),
      output: structuredClone(output),
    });

    return output;
  };

  return driver;
}

async function preserveCompactionFailure(driver: ContextRetentionDriver, targetInputTokens: number): Promise<void> {
  const directory = path.resolve('out/validation/context-retention/attempts');
  const model = driver.model.replace(/[^a-zA-Z0-9._-]/g, '_');

  // Only synthetic fixture summaries and classified failures are recorded. Never
  // serialize SDK exceptions: they may contain request headers or credentials.
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${driver.provider}-${model}-${randomUUID()}.json`), JSON.stringify({
    recordedAt: new Date().toISOString(),
    provider: driver.provider,
    model: driver.model,
    targetInputTokens,
    compactions: driver.compactionEvidence,
    compactionFailures: driver.compactionFailures,
    summaryEvidence: driver.summaryEvidence,
  }, null, 2));
}

function compactionFailure(error: unknown): { name: string; status?: number; reason?: string } {
  const name = error instanceof Error ? error.name : 'UnknownError';
  const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status : undefined;

  return { name, status, reason: error instanceof RunContextManagementError ? error.reason : undefined };
}

function resolveDriver(provider: RetentionProvider, options: { contextWindowTokens?: number }): ContextRetentionDriver {
  if (provider === 'openai') return openAI(options.contextWindowTokens);
  if (provider === 'google') return google();
  if (provider === 'anthropic') return anthropic();

  return createChatRetentionDriver(provider);
}

function openAI(contextWindowTokens = 128_000): ContextRetentionDriver {
  const client = new OpenAI({ apiKey: required('OPENAI_API_KEY'), maxRetries: 0, timeout: 120_000 });
  const model = required('GAIA_CONTEXT_OPENAI_MODEL');
  const tools = [{ type: 'function' as const, ...RETENTION_TOOL, strict: true }];
  const originalCompact = client.responses.compact.bind(client.responses);
  let completeWindow: unknown[] = [];

  client.responses.compact = (...args: Parameters<typeof originalCompact>) => {
    const response = originalCompact(...args);
    void response.then(result => { completeWindow = structuredClone(result.output); }, () => undefined);

    return response;
  };

  return {
    provider: 'openai',
    model,
    adapter: new OpenAIResponsesContextAdapter(client, model, contextWindowTokens, 4096, RETENTION_INSTRUCTIONS, tools) as RunContextAdapter<unknown>,
    initialItems: openAIEntries(retentionHistory()),
    padding: cycle => openAIEntries(retentionPadding(cycle)),
    requestTool: async (items, prompt) => {
      const input = [...items, { role: 'user', content: prompt }] as ResponseInputItem[];
      const response = await client.responses.create({
        model,
        instructions: RETENTION_INSTRUCTIONS,
        input,
        tools,
        tool_choice: 'required',
        parallel_tool_calls: false,
        store: false,
        max_output_tokens: 4096,
      });
      const calls = response.output.filter(item => item.type === 'function_call');

      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, RETENTION_TOOL.name);

      return { items: [...input, ...response.output], arguments: JSON.parse(calls[0].arguments), callId: calls[0].call_id };
    },
    appendResult: (items, callId, result) => [...items, { type: 'function_call_output', call_id: callId, output: JSON.stringify(result) }],
    answer: async items => {
      const response = await client.responses.create({
        model,
        instructions: RETENTION_INSTRUCTIONS,
        input: items as ResponseInputItem[],
        tools,
        tool_choice: 'none',
        store: false,
        max_output_tokens: 4096,
      });

      return { items: [...items, ...response.output], text: response.output_text };
    },
    assertCompaction: items => {
      assert.ok(items.some(item => typeof item === 'object' && item !== null && 'type' in item && item.type === 'compaction'));
      assert.deepEqual(items, completeWindow, 'Use the complete native compaction output without pruning retained items');
    },
  };
}

function google(): ContextRetentionDriver {
  const client = new GoogleGenAI({ apiKey: required('GOOGLE_AI_API_KEY') });
  const model = required('GAIA_CONTEXT_GOOGLE_MODEL');
  const profile = getGoogleModelProfile(model);
  assert(profile, 'The Google retention model must have a catalog profile');

  const thinkingLevels = {
    minimal: ThinkingLevel.MINIMAL,
    low: ThinkingLevel.LOW,
    medium: ThinkingLevel.MEDIUM,
    high: ThinkingLevel.HIGH,
    xhigh: "XHIGH" as ThinkingLevel,
  };
  const summaryThinkingLevel = profile.supportedThinkingLevels[0];
  const summaryEvidence: NonNullable<ContextRetentionDriver['summaryEvidence']> = [];
  const tools = [{
    functionDeclarations: [{
      name: RETENTION_TOOL.name,
      description: RETENTION_TOOL.description,
      parametersJsonSchema: RETENTION_TOOL.parameters,
    }],
  }];
  const summaryInput = (items: readonly Content[]): Content[] => [
    ...items, { role: 'user', parts: [{ text: 'Return the requested summary JSON.' }] },
  ];
  const adapter = new PortableContextAdapter(128_000, 4096, googleContextCodec, {
    maxSummaryOutputTokens: profile.info.maxOutputTokens,
    countTokens: async (items, signal) => (await client.models.countTokens(buildGoogleTokenCountRequest(
      model, items, { instructions: RETENTION_INSTRUCTIONS, tools }, signal,
    ))).totalTokens ?? Number.NaN,
    countSummaryTokens: async (items, signal) => (await client.models.countTokens(buildGoogleTokenCountRequest(
      model, summaryInput(items), { instructions: CONTEXT_SUMMARY_INSTRUCTIONS, tools: [], responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA }, signal,
    ))).totalTokens ?? Number.NaN,
    summarize: async (items, maxTokens, signal) => {
      const response = await client.models.generateContent({
        model,
        contents: summaryInput(items),
        config: {
          systemInstruction: CONTEXT_SUMMARY_INSTRUCTIONS,
          tools: [],
          maxOutputTokens: maxTokens,
          responseMimeType: 'application/json',
          responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
          thinkingConfig: summaryThinkingLevel ? { includeThoughts: true, thinkingLevel: thinkingLevels[summaryThinkingLevel] } : undefined,
          abortSignal: signal,
        },
      });

      summaryEvidence.push({
        text: response.text ?? '', maxTokens, finishReason: response.candidates?.[0]?.finishReason,
        thoughtTokens: response.usageMetadata?.thoughtsTokenCount,
      });
      assert.equal(response.candidates?.[0]?.finishReason, 'STOP', 'Summarization must reach a complete terminal response');
      assert.equal(response.functionCalls?.length ?? 0, 0, 'Summarization must not execute tools');

      return response.text ?? '';
    },
  });

  return {
    provider: 'google',
    model,
    summaryEvidence,
    adapter: adapter as RunContextAdapter<unknown>,
    initialItems: googleEntries(retentionHistory()),
    padding: cycle => googleEntries(retentionPadding(cycle)),
    requestTool: async (items, prompt) => {
      const input: Content[] = [...items as Content[], { role: 'user', parts: [{ text: prompt }] }];
      const response = await client.models.generateContent({
        model,
        contents: input,
        config: {
          systemInstruction: RETENTION_INSTRUCTIONS,
          tools,
          maxOutputTokens: 4096,
          toolConfig: {
            functionCallingConfig: {
              mode: FunctionCallingConfigMode.ANY,
              allowedFunctionNames: [RETENTION_TOOL.name],
            },
          },
        },
      });
      const calls = response.functionCalls ?? [];

      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, RETENTION_TOOL.name);
      const output = response.candidates?.[0]?.content;
      assert.ok(output);
      const callId = calls[0].id ?? randomUUID();

      for (const part of output.parts ?? []) {
        if (part.functionCall && !part.functionCall.id) part.functionCall.id = callId;
      }

      return { items: [...input, output], arguments: calls[0].args, callId };
    },
    appendResult: (items, callId, result) => [...items, {
      role: 'user',
      parts: [{ functionResponse: { id: callId, name: RETENTION_TOOL.name, response: result } }],
    }],
    answer: async items => {
      const response = await client.models.generateContent({
        model,
        contents: items as Content[],
        config: { systemInstruction: RETENTION_INSTRUCTIONS, tools: [], maxOutputTokens: 4096 },
      });
      const output = response.candidates?.[0]?.content;
      assert.ok(output);

      return { items: [...items, output], text: response.text ?? '' };
    },
    assertCompaction: assertPortableCompaction,
  };
}

function anthropic(): ContextRetentionDriver {
  const client = new Anthropic({ apiKey: required('ANTHROPIC_API_KEY'), maxRetries: 0, timeout: 120_000 });
  const model = required('GAIA_CONTEXT_ANTHROPIC_MODEL');
  const summaryEvidence: NonNullable<ContextRetentionDriver['summaryEvidence']> = [];
  const tools: Anthropic.Messages.Tool[] = [{
    name: RETENTION_TOOL.name,
    description: RETENTION_TOOL.description,
    input_schema: RETENTION_TOOL.parameters as Anthropic.Messages.Tool.InputSchema,
  }];
  const adapter = new PortableContextAdapter(128_000, 4096, anthropicContextCodec, {
    countTokens: async (items, signal) => (await client.messages.countTokens({ model, messages: [...items] }, { signal })).input_tokens,
    summarize: async (items, maxTokens, signal) => {
      const response = await client.messages.create({
        model,
        messages: [...items, { role: 'user', content: 'Return the requested summary JSON.' }],
        system: CONTEXT_SUMMARY_INSTRUCTIONS,
        tools: [],
        max_tokens: maxTokens,
      }, { signal });

      assert.equal(response.stop_reason, 'end_turn');
      assert.equal(response.content.filter(block => block.type === 'tool_use').length, 0);

      const text = response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
      summaryEvidence.push({ text, maxTokens, finishReason: response.stop_reason ?? undefined });

      return text;
    },
  });

  return {
    provider: 'anthropic',
    model,
    summaryEvidence,
    adapter: adapter as RunContextAdapter<unknown>,
    initialItems: anthropicEntries(retentionHistory()),
    padding: cycle => anthropicEntries(retentionPadding(cycle)),
    requestTool: async (items, prompt) => {
      const input: Anthropic.Messages.MessageParam[] = [...items as Anthropic.Messages.MessageParam[], { role: 'user', content: prompt }];
      const response = await client.messages.create({
        model,
        system: RETENTION_INSTRUCTIONS,
        messages: input,
        tools,
        tool_choice: { type: 'tool', name: RETENTION_TOOL.name, disable_parallel_tool_use: true },
        max_tokens: 4096,
      });
      const calls = response.content.filter(block => block.type === 'tool_use');

      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, RETENTION_TOOL.name);

      return { items: [...input, { role: 'assistant', content: response.content }], arguments: calls[0].input, callId: calls[0].id };
    },
    appendResult: (items, callId, result) => [...items, {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: callId, content: JSON.stringify(result) }],
    }],
    answer: async items => {
      const response = await client.messages.create({
        model,
        system: RETENTION_INSTRUCTIONS,
        messages: items as Anthropic.Messages.MessageParam[],
        tools: [],
        max_tokens: 4096,
      });

      assert.equal(response.stop_reason, 'end_turn');

      return { items: [...items, { role: 'assistant', content: response.content }],
        text: response.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') };
    },
    assertCompaction: assertPortableCompaction,
  };
}

export function openAIEntries(entries: RetentionHistoryEntry[]): ResponseInputItem[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { type: 'function_call_output', call_id: entry.toolCallId!, output: entry.text };
    if (entry.toolName) return { type: 'function_call', call_id: entry.toolCallId!, name: entry.toolName, arguments: JSON.stringify(entry.arguments) };

    return { role: entry.role, content: entry.text };
  });
}

function googleEntries(entries: RetentionHistoryEntry[]): Content[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { role: 'user', parts: [{ functionResponse: { id: entry.toolCallId, name: entry.toolName, response: { text: entry.text } } }] };
    if (entry.toolName) return { role: 'model', parts: [{ functionCall: { id: entry.toolCallId, name: entry.toolName, args: entry.arguments } }] };

    return { role: entry.role === 'assistant' ? 'model' : 'user', parts: [{ text: entry.text }] };
  });
}

function anthropicEntries(entries: RetentionHistoryEntry[]): Anthropic.Messages.MessageParam[] {
  return entries.map(entry => {
    if (entry.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: entry.toolCallId!, content: entry.text }] };
    if (entry.toolName) return { role: 'assistant', content: [{ type: 'tool_use', id: entry.toolCallId!, name: entry.toolName, input: entry.arguments }] };

    return { role: entry.role, content: entry.text };
  });
}

function assertPortableCompaction(items: unknown[]): void {
  assert.match(JSON.stringify(items[0]), /Historical context summary/);
}

function required(name: string): string {
  const value = process.env[name];

  if (!value) throw new Error(`Set ${name} to run the opt-in provider acceptance suite.`);

  return value;
}
