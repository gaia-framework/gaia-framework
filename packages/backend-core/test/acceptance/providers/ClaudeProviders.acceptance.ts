import 'reflect-metadata';
import assert from 'node:assert/strict';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { describe, it } from 'mocha';
import sinon from 'sinon';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicFoundry } from '@anthropic-ai/foundry-sdk';
import { ConfigService } from '@gaia-framework/config';
import { AnthropicService } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicService.js';
import {
  AzureAnthropicService,
  toAnthropicFoundryBaseURL,
} from '../../../src/core/infrastructure/ai/llm/providers/azure/services/AzureAnthropicService.js';
import {
  runAnthropicToolLoop,
  streamAnthropicNativeToolLoop,
} from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicToolLoop.js';
import { getAzureModelInfo } from '../../../src/core/infrastructure/ai/llm/providers/azure/AzureConfig.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { DefaultToolExecutor } from '../../../src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';
import { createAcceptanceBudget } from './support/ProviderRequestBudget.ts';
import { PortableContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { anthropicContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../../../src/core/infrastructure/ai/llm/context/counting/ChatContextTokenEstimator.js';
import { getAnthropicReasoningEfforts, isClaude56Model, resolveClaudeContextSummaryInstructions, usesSummarizedClaudeThinking } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicModelCapabilities.js';
import { getAnthropicTextContent } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicResponsePolicy.js';

const suite = process.env.GAIA_RUN_CLAUDE_PROVIDER_ACCEPTANCE === 'true' ? describe : describe.skip;
const marker = 'ORCHID724';
const toolNonce = 'TULIP318';
const requestLimit = Number(process.env.GAIA_CLAUDE_ACCEPTANCE_REQUEST_LIMIT ?? 32);
const logger: LoggerService = { info() {}, warn() {}, error() {}, debug() {} };

suite('Claude Messages release contract', function () {
  this.timeout(300_000);

  const targets = (process.env.GAIA_CLAUDE_ACCEPTANCE_TARGETS ?? 'anthropic,azure').split(',');

  for (const target of targets) {
    for (const model of acceptanceModels(target)) {
      registerMessageCases(target, model);
      registerEffortCases(target, model);
      it(`${target}/${model} compacts history around a tool exchange and preserves any signed blocks`, () => withSanitizedFixture(target, model, assertCompactionContinues));
    }
  }
});

function acceptanceModels(target: string): string[] {
  const variable = target === 'azure' ? 'GAIA_AZURE_CLAUDE_ACCEPTANCE_MODELS' : 'GAIA_ANTHROPIC_ACCEPTANCE_MODELS';

  return (process.env[variable] ?? '').split(',');
}

function registerMessageCases(target: string, model: string): void {
  for (const streaming of [false, true]) {
    for (const toolsEnabled of [false, true]) {
      it(`${target}/${model} ${streaming ? 'stream' : 'response'} ${toolsEnabled ? 'tool continuation' : 'text'}`, () => withSanitizedFixture(target, model,
        fixture => assertMessageCase(fixture, streaming, toolsEnabled)));
    }
  }
}

function registerEffortCases(target: string, model: string): void {
  for (const effort of getAnthropicReasoningEfforts(model)?.filter(level => level === 'xhigh' || level === 'max') ?? []) {
    it(`${target}/${model} forwards ${effort} effort`, () => withSanitizedFixture(target, model, fixture => assertEffortForwarded(fixture, effort)));
  }
}

async function assertMessageCase(fixture: ReturnType<typeof createFixture>, streaming: boolean, toolsEnabled: boolean): Promise<void> {
  const signal = AbortSignal.timeout(100_000);
  const messages: Anthropic.Messages.MessageParam[] = [{
    role: 'user',
    content: toolsEnabled
      ? 'Call release_lookup exactly once with no arguments. Reply with its returned marker only.'
      : 'What is the release marker?',
  }];
  let result: Anthropic.Messages.MessageParam;

  if (toolsEnabled) {
    result = await runToolCase(fixture, messages, streaming, signal);
    sinon.assert.calledOnce(fixture.executor.execute);
    assert.equal(fixture.executor.execute.firstCall.args[0].toolName, 'release_lookup');
  } else {
    result = await runTextCase(fixture, messages, streaming, signal);
  }

  assert(visibleText(result).includes(marker), 'Claude must return the synthetic marker');
}

async function assertEffortForwarded(fixture: ReturnType<typeof createFixture>, effort: 'xhigh' | 'max'): Promise<void> {
  const messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: 'What is the release marker?' }];
  const signal = AbortSignal.timeout(280_000);
  const instructions = `The release marker is ${marker}. Answer questions about it briefly.`;
  const response = fixture.target === 'azure'
    ? await (fixture.service as AzureAnthropicService).createMessage(messages, fixture.model.id, instructions, 12_000, signal, undefined, effort)
    : await (fixture.service as AnthropicService).createMessage(messages, fixture.model.id, instructions, 12_000, signal, effort);

  assert.equal(response.stop_reason, 'end_turn', responseOutcome(response));
  assert.deepEqual(Reflect.get(fixture.wire.at(-1) ?? {}, 'output_config'), { effort });
  assert(visibleText({ role: 'assistant', content: response.content }).includes(marker));
}

async function assertCompactionContinues(fixture: ReturnType<typeof createFixture>): Promise<void> {
  const signal = AbortSignal.timeout(280_000);
  const requestArgs = [fixture.model, [{ name: 'release_lookup' }], undefined, 12_000, signal] as const;
  const history: Anthropic.Messages.MessageParam[] = [
    { role: 'user', content: `Remember this project fact for later: the release codename is ${marker}.` },
    { role: 'assistant', content: 'Noted.' },
    { role: 'user', content: 'Also remember that the rollout is limited to the staging ring.' },
    { role: 'assistant', content: 'Understood.' },
  ];
  const prompt: Anthropic.Messages.MessageParam = {
    role: 'user',
    content: 'Please look up the release with release_lookup, then tell me its nonce and the release codename I mentioned earlier.',
  };
  const first = await fixture.service.createToolMessage([...history, prompt], ...requestArgs);
  const toolUse = first.content.find(block => block.type === 'tool_use');

  assert(toolUse?.type === 'tool_use', `Claude must request the synthetic tool (${responseOutcome(first)})`);
  const original = structuredClone(first.content);

  const items: Anthropic.Messages.MessageParam[] = [
    ...history,
    prompt,
    { role: 'assistant', content: first.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: JSON.stringify({ nonce: toolNonce }) }] },
  ];
  const adapter = new PortableContextAdapter(fixture.model.maxContextLength, 12_000, anthropicContextCodec, {
    countTokens: messages => Promise.resolve(estimateChatRequestTokens({ messages })),
    maxSummaryOutputTokens: 8_000,
    summarize: async (messages, maxTokens, summarySignal) => {
      const summary = await fixture.service.summarizeContext(
        [...messages, { role: 'user', content: 'Return the historical summary JSON now.' }],
        fixture.model, resolveClaudeContextSummaryInstructions(fixture.model.providerModel), maxTokens, summarySignal,
      );

      assert.equal(summary.stop_reason, 'end_turn', `Summary: ${responseOutcome(summary)}`);

      return getAnthropicTextContent(summary.content).map(block => block.text).join('');
    },
  });
  const compacted = await adapter.compact(items, 100_000, signal);

  assert(compacted.length < items.length, 'Compaction must replace older history');
  // Compare the complete assistant turn without printing signatures in failure output.
  assert(compacted.some(item => item.role === 'assistant' && isDeepStrictEqual(item.content, original)),
    'Compaction must preserve the tool call and any signed blocks in their original order');
  assert(compacted.some(item => item.role === 'user' && Array.isArray(item.content)
    && item.content.some(block => block.type === 'tool_result' && block.tool_use_id === toolUse.id)),
    'Compaction must preserve the matching tool result');

  const continued = await fixture.service.createToolMessage(compacted, ...requestArgs);
  const text = visibleText({ role: 'assistant', content: continued.content });

  assert.equal(continued.stop_reason, 'end_turn', `Continuation: ${responseOutcome(continued)}`);
  assert(text.includes(toolNonce), 'The continuation must use the retained tool result');
  assert(text.includes(marker), 'The continuation must use the compacted historical fact');
}

async function withSanitizedFixture(
  target: string,
  model: string,
  run: (fixture: ReturnType<typeof createFixture>) => Promise<void>,
): Promise<void> {
  const sandbox = sinon.createSandbox();

  try {
    await run(createFixture(sandbox, target, model));
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Claude acceptance request failed (HTTP ${error.status}).`);
    }

    throw error;
  } finally {
    sandbox.restore();
  }
}

function assertThinkingPolicy(model: string, body: Anthropic.Messages.MessageStreamParams, headers: Headers) {
  const summary = body.system === resolveClaudeContextSummaryInstructions(model);
  const replay = isClaude56Model(model) && body.messages.some(item => item.role === 'assistant'
    && Array.isArray(item.content) && item.content.some(block => block.type === 'thinking' || block.type === 'redacted_thinking'));

  if (summary) assert(!Object.hasOwn(body, 'tools'), 'Summaries must not offer tools');
  if (replay) assert.equal(headers.get('anthropic-beta'), 'thinking-binding-controls-2026-08-01');

  if (summary && !replay) {
    assert(!Object.hasOwn(body, 'thinking'), 'Summaries without signed history must not select a thinking mode');
  } else if (usesSummarizedClaudeThinking(model)) {
    assert.deepEqual(body.thinking, {
      type: 'adaptive',
      ...(!summary && { display: 'summarized' }),
      ...(replay && { block_binding: { prefix_mismatch_behavior: 'drop_block' } }),
    });
  }
}

function createFixture(sandbox: sinon.SinonSandbox, target: string, model: string) {
  assert(target === 'anthropic' || target === 'azure', 'Select anthropic or azure');
  assert(model, 'Set explicit Claude model identifiers');
  const output = process.env.GAIA_CLAUDE_PROVIDER_OUTPUT_DIRECTORY;
  assert(output && path.isAbsolute(output), 'An absolute private evidence directory is required');

  const key = process.env[target === 'azure' ? 'AZURE_FOUNDRY_PROJECT_API_KEY' : 'ANTHROPIC_API_KEY'];
  assert(key, 'An explicit provider credential is required');
  const endpoint = process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT;
  if (target === 'azure') assert(endpoint, 'The Foundry endpoint is required');
  const reserve = createAcceptanceBudget(output, { requestLimit, imageLimit: 0 });

  const config = sandbox.createStubInstance(ConfigService);
  config.getString.withArgs('ai.llm.providers.anthropic.apiKey').returns(key);
  config.getString.withArgs('ai.llm.providers.azure.project.apiKey').returns(key);
  config.getString.withArgs('ai.llm.providers.azure.project.endpoint').returns(endpoint ?? '');
  config.getOptional.withArgs('ai.llm.providers.azure.deployments').returns({ [model]: {} });

  const tools = sandbox.createStubInstance(ToolProcessor);
  tools.getSchemasForTools.returns([{
    name: 'release_lookup',
    description: 'Return a synthetic release marker.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  }]);
  const executor = sandbox.createStubInstance(DefaultToolExecutor);
  executor.execute.resolves({ marker });

  const wire: object[] = [];
  const options = {
    apiKey: key,
    maxRetries: 0,
    timeout: 240_000,
    logLevel: 'off' as const,
    fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('anthropic-version'), '2026-10-21');
      const body: unknown = JSON.parse(String(init?.body));
      assert(body && typeof body === 'object');
      wire.push(body);
      for (const field of ['temperature', 'top_p', 'top_k']) assert(!Object.hasOwn(body, field));
      assertThinkingPolicy(model, body as Anthropic.Messages.MessageStreamParams, headers);
      const toolChoice: unknown = Reflect.get(body, 'tool_choice');
      if (toolChoice !== undefined) {
        assert(toolChoice && typeof toolChoice === 'object');
        assert(['auto', 'none'].includes(String(Reflect.get(toolChoice, 'type'))), 'The release contract must not force tool choice');
      }
      await reserve(`${target}/${model}`, 0, 'claude-messages');

      return fetch(input, init);
    },
  };
  const service = target === 'azure'
    ? new AzureAnthropicService(logger, tools, config)
    : new AnthropicService(logger, tools, config);
  const client = target === 'azure'
    ? new AnthropicFoundry({ ...options, baseURL: toAnthropicFoundryBaseURL(endpoint!) })
    : new Anthropic(options);
  if (target === 'azure') Reflect.set(service, 'getAnthropicClient', () => client);
  else Reflect.set(service, 'anthropic', client);
  const modelInfo = target === 'azure'
    ? getAzureModelInfo(config)[0]
    : service instanceof AnthropicService
      ? service.getModels().find(entry => entry.providerModel === model)
      : undefined;
  assert(modelInfo, 'Select a model supported by the production catalog');

  return { service, model: modelInfo, executor, target, wire };
}

async function runTextCase(
  fixture: ReturnType<typeof createFixture>,
  messages: Anthropic.Messages.MessageParam[],
  streaming: boolean,
  signal: AbortSignal,
): Promise<Anthropic.Messages.MessageParam> {
  const args = [messages, fixture.model.id, `The release marker is ${marker}. Answer questions about it briefly.`, 12_000, signal] as const;
  let response: Anthropic.Messages.Message;

  if (streaming) {
    const stream = fixture.service.createMessageStream(...args);
    let text = '';

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') text += event.delta.text;
    }

    response = await stream.finalMessage();
    assert(text.includes(marker), `Stream must contain the synthetic marker (${responseOutcome(response)}, text length ${text.length})`);
  } else {
    response = await fixture.service.createMessage(...args);
  }

  assert.equal(response.stop_reason, 'end_turn');
  assert(response.usage.output_tokens > 0);

  return { role: 'assistant', content: response.content };
}

async function runToolCase(
  fixture: ReturnType<typeof createFixture>,
  messages: Anthropic.Messages.MessageParam[],
  streaming: boolean,
  signal: AbortSignal,
): Promise<Anthropic.Messages.MessageParam> {
  const options = {
    messages,
    maxIterations: 2,
    toolExecutor: fixture.executor,
    toolExecutionContext: { userId: 'claude-release-fixture', abortSignal: signal },
    provider: fixture.target === 'azure' ? 'azure_anthropic' as const : 'anthropic' as const,
    loggerService: logger,
  };
  const requestArgs = [fixture.model, [{ name: 'release_lookup' }], undefined, 12_000, signal] as const;

  if (!streaming) {
    const result = await runAnthropicToolLoop({
      ...options,
      request: context => fixture.service.createToolMessage(context, ...requestArgs),
    });

    return result.message;
  }

  for await (const update of streamAnthropicNativeToolLoop({
    ...options,
    textContentItemId: 'release-text',
    request: context => fixture.service.createToolMessageStream(context, ...requestArgs),
  })) {
    if (update.kind === 'completed') return update.message;
  }

  throw new Error('Claude tool stream did not complete');
}

function responseOutcome(response: Anthropic.Messages.Message): string {
  return `stop ${response.stop_reason}, category ${response.stop_details?.category ?? 'none'}, blocks ${response.content.map(block => block.type).join('+') || 'none'}`;
}

function visibleText(message: Anthropic.Messages.MessageParam): string {
  return typeof message.content === 'string'
    ? message.content
    : message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
}
