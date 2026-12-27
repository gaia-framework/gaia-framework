import { expect } from 'chai';
import sinon from 'sinon';
import type Groq from 'groq-sdk';
import { ConfigService } from '@gaia-framework/config';
import type { ChatCompletionMessageParam } from 'groq-sdk/resources/chat/completions';
import { groqModelInfo } from './GroqConfig.js';
import { GroqService } from './GroqService.js';
import { GroqLLMProvider } from './GroqLLMProvider.js';
import { GroqChatMessageMapper } from '../../../../mappers/chat/groq/GroqChatMessageMapper.js';
import { ChatCompletionStreamService } from '../../../../services/chat/ChatCompletionStreamService.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { ToolRegistry } from '../../../tools/registry/ToolRegistry.js';
import { RunToolResultTool } from '../../../tools/implementations/run-results/RunToolResultTool.js';
import { TiktokenToolInputTokenCounter } from '../../../../services/chat/TiktokenToolInputTokenCounter.js';
import { RUN_TOOL_RESULT_FUNCTIONS } from '../../../../../domain/services/runs/RunToolResultContext.js';
import { RunContextManager } from '../../../../../application/services/runs/RunContextManager.js';
import { isProviderInputTextContentItem } from '../../../../../domain/models/messages/ContentItemGuards.js';
import type { Message } from '../../../../../domain/models/messages/Message.js';
import { MessageContextService } from '../../../../../domain/services/chat/MessageContextService.js';
import ModelServiceImpl from '../../../../../domain/services/models/ModelServiceImpl.js';
import { ToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import type { RunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.js';

const model = 'groq/openai/gpt-oss-20b';
const legacyModel = 'groq/llama-3.3-70b-versatile';

describe('Groq durable context', () => {
  afterEach(() => sinon.restore());

  it('supplies context windows for current and legacy models without an operator override', () => {
    const service = createService();
    for (const id of [model, legacyModel, 'groq/llama-3.1-8b-instant'])
      expect(service.createContextAdapter(id).contextWindowTokens).to.equal(131072);
  });

  it('labels legacy Llama selections without silently routing them to a different model', async () => {
    const service = createService();
    const client = (service as unknown as { groq: Groq }).groq;
    const create = sinon.stub(client.chat.completions, 'create').resolves(textResponse('Answer') as never);
    const [entry] = service.getModels(legacyModel);
    expect(entry.deprecated).to.equal(true);
    expect(entry.displayName).to.include('legacy');
    expect(await service.isValidModel(legacyModel)).to.equal(true);
    await service.getChatCompletion([{ role: 'user', content: 'Question' }], legacyModel);
    expect(create.firstCall.args[0]).to.include({ model: 'llama-3.3-70b-versatile', max_completion_tokens: 32_768 });
  });

  it('admits a long transcript with room for Groq framing and compacts it without losing the latest turn', async () => {
    const id = 'groq/llama-3.1-8b-instant';
    const config = sinon.createStubInstance(ConfigService);
    config.getString.returns('test-key');
    config.getString.withArgs('defaultModel').returns(id);
    const registry = new ToolRegistry(config, [new RunToolResultTool(async () => null)]);
    const processor = new ToolProcessor(registry);
    const service = new GroqService(processor, config);
    const provider = createProvider(service);
    sinon.stub(provider, 'getModels').resolves(groqModelInfo);
    const summarize = sinon.stub(service, 'getChatCompletion').resolves(textResponse(JSON.stringify({
      objective: 'Recall the orchard', constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [],
    })));
    const logger = { debug: sinon.stub(), warn: sinon.stub() } as never;
    const models = new ModelServiceImpl([provider], logger, config);
    const admission = new MessageContextService(logger, models, new TiktokenToolInputTokenCounter(processor));
    // At this boundary one more exchange fits only if the four implicit schemas are forgotten.
    const history: Message[] = Array.from({ length: 52 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: ' apple'.repeat(2_354) }],
    }));
    const trigger: Message = { role: 'user', content: [{ type: 'text', text: 'What fruit did we discuss?' }] };
    const admitted = await admission.trimToContextLimit('user', [...history, trigger], '', id, { tools: [], preserveProjection: true });
    const mapper = new GroqChatMessageMapper();
    const input = admitted.map(({ role, content }) => mapper.convertFromMessage({
      role, content: content.filter(isProviderInputTextContentItem),
    }));
    const readers = RUN_TOOL_RESULT_FUNCTIONS.map(name => ({ name }));
    expect(processor.toTools(readers)).to.have.length(4);
    const adapter = service.createContextAdapter(id, readers);
    const prepared = await new RunContextManager().prepareDefault(input, { mode: 'auto' }, adapter);

    expect(admitted.at(-1)).to.deep.equal(trigger);
    const inputBudget = await models.getMaxTokensForModel(id, undefined, undefined, {});

    expect(adapter.reservedOutputTokens).to.equal(8_192);
    expect(inputBudget + adapter.reservedOutputTokens).to.equal(adapter.contextWindowTokens);
    expect(await adapter.countTokens(input)).to.be.at.most(inputBudget);
    expect(adapter.countAccuracy).to.equal('estimated');
    expect(prepared.compacted).to.equal(true);
    sinon.assert.calledOnce(summarize);
    expect(prepared.items[0].content).to.include('Recall the orchard');
    expect(prepared.items.slice(-4)).to.deep.equal(input.slice(-4));
  });

  for (const streaming of [false, true]) {
    it(`preserves the delegated 1000-token reservation through ${streaming ? 'streaming' : 'buffered'} context preparation`, async () => {
      const service = createService();
      const request = sinon.stub(service, streaming ? 'getChatCompletionStream' : 'getChatCompletion')
        .resolves((streaming ? textStream() : textResponse('Finished')) as never);
      const chat = { getChatCompletion: async (send: (...args: unknown[]) => unknown, ...args: unknown[]) => send(...args) };
      const provider = createProvider(service, chat);
      const options = {
        model: 'groq/meta-llama/llama-4-scout-17b-16e-instruct',
        userId: 'user',
        settings: { maxTokens: 1000 },
        messages: [],
        toolExecutionContext: { userId: 'user', subagentBudget: true as const, executionSession: createSession() },
      };

      if (streaming) for await (const _event of provider.getResponseStream(options)) { /* consume */ }
      else await provider.getResponse(options);

      expect(request.firstCall.args[3]?.maxTokens).to.equal(1000);
    });
  }

  it('prepares every buffered request and allows the final answer after 120 rounds', async () => {
    const contextAdapter = { reservedOutputTokens: 500 };
    const providerService = { createContextAdapter: () => contextAdapter, getChatCompletion: sinon.stub() };
    const requests: unknown[] = [];
    const getChatCompletion = sinon.stub().callsFake(async (_request, input, _model, _tools, settings) => {
      requests.push(structuredClone(input));
      expect(settings).to.deep.equal({ maxTokens: 500 });

      return requests.length <= 120 ? toolResponse(requests.length) : textResponse('Finished');
    });
    const execute = sinon.stub().callsFake(async response => ({
      kind: 'completed',
      messages: [response.choices[0].message, {
        role: 'tool',
        tool_call_id: response.choices[0].message.tool_calls[0].id,
        content: 'Done',
      }],
      continuationTurns: [],
    }));
    const session = createSession();
    const provider = createProvider(providerService, { getChatCompletion, handleApprovalAwareToolCompletionResponse: execute });
    const result = await provider.getResponse({
      model,
      userId: 'user',
      runId: 'run',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Original history' }] }],
      toolExecutionContext: { userId: 'user', runId: 'run', executionSession: session },
    });

    expect(result).to.have.nested.property('content.0.text', 'Finished');
    expect(session.toolRoundBudget.consumed).to.equal(120);
    expect(execute.callCount).to.equal(120);
    expect(requests).to.have.length(121);
    expect(JSON.stringify(requests)).not.to.contain('Original history');
    expect(JSON.stringify(requests[120])).to.contain('Prepared history');
  });

  it('prepares the first streaming request before sending it to Groq', async () => {
    const session = createSession();
    const getChatCompletionStream = sinon.stub().callsFake(async (input, _model, _tools, settings) => {
      expect(input).to.deep.equal([{ role: 'user', content: 'Prepared history' }]);
      expect(settings).to.deep.equal({ maxTokens: 500 });

      return textStream();
    });
    const provider = createProvider({
      createContextAdapter: () => ({ reservedOutputTokens: 500 }),
      getChatCompletionStream,
    });
    const events = [];

    for await (const event of provider.getResponseStream({
      model,
      userId: 'user',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Original history' }] }],
      toolExecutionContext: { userId: 'user', executionSession: session },
    }))
      events.push(event);

    sinon.assert.calledOnce(getChatCompletionStream);
    expect(events.at(-1)).to.have.property('event', 'message.completed');
  });

  it('uses the same model without tools for portable summaries and retains recent exchanges', async () => {
    const service = createService();
    const summarize = sinon.stub(service, 'getChatCompletion').resolves(textResponse(JSON.stringify({
      objective: 'Preserve the project',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: [],
    })));
    const input: ChatCompletionMessageParam[] = [
      { role: 'system', content: 'Trusted instructions' },
      ...Array.from({ length: 10 }, (_, index) => ({ role: 'user' as const, content: `History ${index}` })),
    ];
    const adapter = service.createContextAdapter(model);
    const compacted = await adapter.compact(input, 8000);

    expect(adapter.contextWindowTokens).to.equal(131072);
    expect(summarize.firstCall.args[1]).to.equal(model);
    expect(summarize.firstCall.args[2]).to.deep.equal([]);
    expect(summarize.firstCall.args[3]?.maxTokens).to.be.within(128, 8192);
    expect(compacted[0]).to.deep.equal(input[0]);
    expect(compacted.slice(-4)).to.deep.equal(input.slice(-4));
    expect(compacted[1]).to.have.property('role', 'assistant');
    expect(input).to.have.length(11);
  });

  it('uses the same Groq output ceiling for compaction, buffered requests and streaming requests', async () => {
    const service = createService();
    const client = (service as unknown as { groq: Groq }).groq;
    const create = sinon.stub(client.chat.completions, 'create');

    create.onFirstCall().resolves(textResponse('Answer') as never);
    create.onSecondCall().resolves(textStream() as never);

    await service.getChatCompletion([{ role: 'user', content: 'Question' }], model);
    await service.getChatCompletionStream([{ role: 'user', content: 'Question' }], model);

    expect(service.createContextAdapter(model).reservedOutputTokens).to.equal(65_536);
    expect(create.firstCall.args[0]).to.include({ model: 'openai/gpt-oss-20b', max_completion_tokens: 65_536 });
    expect(create.secondCall.args[0]).to.include({ model: 'openai/gpt-oss-20b', max_completion_tokens: 65_536, stream: true });
    expect(service.createContextAdapter('groq/openai/gpt-oss-120b').reservedOutputTokens).to.equal(65_536);
  });

  it('keeps input space on a short-context delegated request without explicit settings', async () => {
    const service = createService();
    const client = (service as unknown as { groq: Groq }).groq;
    const create = sinon.stub(client.chat.completions, 'create').resolves(textResponse('Answer') as never);
    const context = { userId: 'owner', subagentBudget: true as const };
    const id = 'groq/llama3-8b-8192';

    const adapter = service.createContextAdapter(id, [], context);
    await service.getChatCompletion([{ role: 'user', content: 'Question' }], id, [], undefined, undefined, context);

    expect(adapter.reservedOutputTokens).to.equal(2_048);
    expect(create.firstCall.args[0]).to.include({ max_completion_tokens: adapter.reservedOutputTokens });
  });

  it('sends the reserved output limit in buffered and streaming SDK requests', async () => {
    const service = createService();
    const client = (service as unknown as { groq: Groq }).groq;
    const create = sinon.stub(client.chat.completions, 'create');

    create.onFirstCall().resolves(textResponse('Answer') as never);
    create.onSecondCall().resolves(textStream() as never);

    await service.getChatCompletion([{ role: 'user', content: 'Question' }], model, [], { maxTokens: 321 });
    await service.getChatCompletionStream([{ role: 'user', content: 'Question' }], model, [], { maxTokens: 456 });

    expect(create.firstCall.args[0]).to.include({ max_completion_tokens: 321 });
    expect(create.secondCall.args[0]).to.include({ max_completion_tokens: 456, stream: true });
  });

  it('budgets summaries from the model capability instead of the ordinary reply setting', async () => {
    const service = createService();
    const summarize = sinon.stub(service, 'getChatCompletion').resolves(textResponse(JSON.stringify({
      objective: 'Finish',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: [],
    })));
    const adapter = service.createContextAdapter('groq/openai/gpt-oss-120b', [], undefined, { maxTokens: 5000 });
    const input: ChatCompletionMessageParam[] = Array.from({ length: 8 }, () => ({ role: 'user', content: 'History' }));

    await adapter.compact(input, 100_000);

    expect(adapter.reservedOutputTokens).to.equal(5000);
    expect(summarize.firstCall.args[3]?.maxTokens).to.equal(65_536);
  });

});

function createService() {
  return new GroqService({ toTools: () => [] } as never, { getString: () => 'test-key' } as never);
}

function createProvider(service: object, chatService: object = {}) {
  const logger = { debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), info: sinon.stub() };
  const streamService = new ChatCompletionStreamService({} as never, logger as never, {} as never);

  return new GroqLLMProvider(logger as never, service as never, chatService as never,
    { transformChatMessage: async (message: unknown) => message } as never,
    new GroqChatMessageMapper(), streamService, { getNumber: () => 10 } as never);
}

function createSession(): RunExecutionSession {
  let prepared: unknown[] = [];

  return {
    authority: { runId: 'run', ownerId: 'worker' },
    toolRoundBudget: new ToolRoundBudget(120),
    prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
    getPreparedInput: () => prepared,
    prepareRequest: async <T>(_binding: unknown, input: readonly T[]): Promise<T[]> => {
      prepared = prepared.length ? [...input] : [{ role: 'user', content: 'Prepared history' }];

      return prepared as T[];
    },
  };
}

function textResponse(content: string) {
  return { object: 'chat.completion' as const, choices: [{ index: 0, logprobs: null, finish_reason: 'stop' as const, message: { role: 'assistant' as const, content } }] };
}

function toolResponse(round: number) {
  return { object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls', message: {
    role: 'assistant', content: null,
    tool_calls: [{ id: `call-${round}`, type: 'function', function: { name: 'read', arguments: '{}' } }],
  } }] };
}

async function* textStream() {
  yield { choices: [{ delta: { content: 'Finished' }, finish_reason: null }] };
  yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
}
