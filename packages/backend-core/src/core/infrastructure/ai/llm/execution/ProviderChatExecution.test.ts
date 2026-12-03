import { executeCompatibleToolChat } from './CompatibleToolChat.js';
import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { executeProviderChat, createProviderChatContextAdapter, prepareProviderSingleCall } from './ProviderChatExecution.js';
import { ChatCompletionService } from '../../../services/chat/ChatCompletionService.js';
import { createOpenAICompatibleMessageCodec } from '../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js';
import type { ChatCompletion } from '../../../models/chat/completions/ChatCompletion.js';
import type { LLMResponseOptions } from '../../../../domain/ports/ai/llm/LLMProvider.js';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import type { ApprovalRequiredEvent } from '../../../../domain/models/messages/MessageEvent.js';
import type { ToolInvocationContentItem } from '../../../../domain/models/messages/Message.js';
import { ToolRoundBudget } from '../../../../domain/services/runs/ToolRoundBudget.js';

const codec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();
const completed = (content: string): ChatCompletion => ({
  id: 'response',
  object: 'chat.completion',
  created: 1,
  model: 'native-model',
  choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content } }],
});

describe('provider durable chat execution', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const service = sandbox.createStubInstance(ChatCompletionService);
    const budget = new ToolRoundBudget(null);
    const prepare = sandbox.stub().callsFake(async (_binding, messages) => [...messages]);
    const options: LLMResponseOptions = {
      model: 'fixture/native-model',
      userId: 'owner',
      runId: 'run',
      conversationId: 'conversation',
      messages: [],
      toolExecutionContext: {
        userId: 'owner',
        execution: { version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null },
        executionSession: { toolRoundBudget: budget, prepareRequest: prepare } as unknown as NonNullable<NonNullable<LLMResponseOptions['toolExecutionContext']>['executionSession']>
      },
    };
    const request = sandbox.stub().resolves(completed('summary'));
    const input = {
      messages: [{ role: 'user', content: 'task' }] as ChatCompletionMessageParam[],
      options,
      request,
      codec,
      service,
      toMessage: (message: ChatCompletion['choices'][number]['message']) => ({ role: 'assistant' as const, content: [{ type: 'text' as const, text: message.content ?? '' }] })
    };

    return { service, options, prepare, input, budget, request };
  }

  it('dispatches the checkpoint-restored native input rather than the stale admission history', async () => {
    const f = fixture();
    const restored: ChatCompletionMessageParam[] = [{ role: 'user', content: 'restored task' }];

    f.prepare.resolves(restored);
    f.service.getChatCompletion.resolves(completed('done'));
    await executeProviderChat(f.input);
    expect(f.service.getChatCompletion.firstCall.args[1]).to.deep.equal(restored);
    sinon.assert.callOrder(f.prepare, f.service.getChatCompletion);
  });

  it('uses the persisted shared round budget across native tool turns', async () => {
    const f = fixture();
    const toolCompletion = completed('');

    toolCompletion.choices[0].message.tool_calls = [{ id: 'call', type: 'function', function: { name: 'test', arguments: '{}' } }];
    f.service.getChatCompletion.onFirstCall().resolves(toolCompletion);
    f.service.getChatCompletion.onSecondCall().resolves(completed('done'));
    const invocation: ToolInvocationContentItem = {
      type: 'tool_invocation',
      toolInvocationId: 'canonical',
      toolId: 'test',
      functionName: 'test',
      status: 'completed'
    };

    f.service.handleApprovalAwareToolCompletionResponse.resolves({
      kind: 'continued',
      messages: [
        { role: 'assistant', tool_calls: toolCompletion.choices[0].message.tool_calls },
        { role: 'tool', tool_call_id: 'call', content: 'saved result' },
      ],
      continuationTurns: [],
      toolInvocationContent: [invocation]
    });
    const response = await executeProviderChat(f.input);

    expect(response).to.have.property('content').that.deep.includes(invocation);
    expect(f.budget.consumed).to.equal(1);
    expect(f.prepare.callCount).to.equal(2);
    expect(f.prepare.secondCall.args[1]).to.have.length(3);
    expect(f.service.handleApprovalAwareToolCompletionResponse.firstCall.args[7]).to.equal('run');
  });

  it('sends the upstream model, selected tool schema and capped settings on the compatibility transport', async () => {
    const { service, options } = fixture();
    const schema = { type: 'function' as const, function: { name: 'lookup', description: 'Look up a fixture.', parameters: { type: 'object' as const, properties: {} } } };
    const endpoint = 'https://fixture.invalid/v1/chat/completions';
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json(completed('done')));

    options.instructions = 'Use the selected function.';
    options.tools = [{ name: 'lookup' }];
    options.settings = { maxTokens: 123, temperature: 0.2 };
    service.getToolDefinitions.returns([schema]);
    service.getChatCompletion.callsFake((request, messages, model, tools, settings, signal) =>
      request(messages, model, tools, settings, signal));

    const result = await executeCompatibleToolChat(options, {
      id: options.model, provider: 'fixture', providerModel: 'upstream', type: 'llm', displayName: 'Fixture',
    }, [], service, endpoint, 'fixture-key');

    expect(result).to.have.property('content').that.deep.equals([{ type: 'text', text: 'done' }]);
    sinon.assert.calledOnce(fetch);
    const [url, init] = fetch.firstCall.args;
    expect(url).to.equal(endpoint);
    expect(init?.redirect).to.equal('error');
    expect(JSON.parse(String(init?.body))).to.deep.equal({
      model: 'upstream', messages: [{ role: 'system', content: options.instructions }],
      tools: [schema], max_tokens: 123, temperature: 0.2,
    });
  });

  it('reports a token-limited blank reply as incomplete and retains tool-only approval requests', async () => {
    const { options, service } = fixture();
    const model = { id: options.model, provider: 'fixture', providerModel: 'upstream', type: 'llm' as const, displayName: 'Fixture' };
    service.getToolDefinitions.returns([]);
    service.getChatCompletion.callsFake((request, messages, model, tools, settings, signal) =>
      request(messages, model, tools, settings, signal));

    const blank = completed('   ');
    blank.choices[0].finish_reason = 'length';
    const proposal = completed('');
    proposal.choices[0].finish_reason = 'tool_calls';
    proposal.choices[0].message.content = null;
    proposal.choices[0].message.tool_calls = [{ id: 'call', type: 'function', function: { name: 'lookup', arguments: '{}' } }];
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json(blank));
    const empty = completed('');
    empty.choices[0].message.content = null;
    fetch.onSecondCall().resolves(Response.json(empty));
    fetch.onThirdCall().resolves(Response.json(proposal));
    const event: ApprovalRequiredEvent = {
      event: 'approval.required', type: 'approval.required', approvalRequestId: 'review', checkpointId: 'checkpoint',
      summary: 'Review lookup', gatedToolCalls: [],
    };
    service.handleApprovalAwareToolCompletionResponse.resolves({ kind: 'approval_required', event });
    const run = () => executeCompatibleToolChat(options, model, [], service, 'https://fixture.invalid', 'fixture-key');

    await rejects(run, { code: 'llm_response_incomplete' });
    await rejects(run, { code: 'llm_response_incomplete' });
    expect(await run()).to.equal(event);
    sinon.assert.calledOnce(service.handleApprovalAwareToolCompletionResponse);
  });

  it('validates a resumed batch against the original selection and excludes a declined function from the next request', async () => {
    const f = fixture();
    f.options.tools = [{ name: 'mail' }];
    f.options.approvalResumeCheckpoint = {
      durableExecution: true, toolCalls: [{ toolName: 'send_mail', approvalStatus: 'rejected' }],
    } as NonNullable<LLMResponseOptions['approvalResumeCheckpoint']>;
    f.service.resumeToolCompletionResponse.resolves({ kind: 'continued', messages: [], continuationTurns: [], remainingTools: [{ name: 'read_mail' }] });
    f.service.getChatCompletion.resolves(completed('Skipped sending.'));

    await executeProviderChat(f.input);

    expect(f.service.resumeToolCompletionResponse.firstCall.args[4]).to.deep.equal([{ name: 'mail' }]);
    expect(f.service.getChatCompletion.firstCall.args[3]).to.deep.equal([{ name: 'read_mail' }]);
    expect(f.options.tools).to.deep.equal([{ name: 'mail' }]);
  });

  it('returns approval suspension without making another model request', async () => {
    const f = fixture();
    const response = completed('');

    response.choices[0].message.tool_calls = [{ id: 'call', type: 'function', function: { name: 'test', arguments: '{}' } }];
    f.service.getChatCompletion.resolves(response);
    const event: ApprovalRequiredEvent = {
      event: 'approval.required',
      type: 'approval.required',
      approvalRequestId: 'approval',
      checkpointId: 'checkpoint',
      summary: 'Review',
      gatedToolCalls: []
    };

    f.service.handleApprovalAwareToolCompletionResponse.resolves({ kind: 'approval_required', event });
    expect(await executeProviderChat(f.input)).to.equal(event);
    sinon.assert.calledOnce(f.service.getChatCompletion);
  });

  it('checkpoints no-tools provider calls without altering native media', async () => {
    const f = fixture();
    const native: ChatCompletionMessageParam[] = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }];
    const result = await prepareProviderSingleCall({
      messages: native,
      options: f.options,
      summaryMessage: text => ({ role: 'assistant' as const, content: text }),
      summarize: async () => ''
    });

    expect(result).to.deep.equal(native);
    sinon.assert.calledOnce(f.prepare);
  });

  it('leaves legacy single calls unchanged when no execution session exists', async () => {
    const f = fixture();
    const options = { ...f.options, toolExecutionContext: undefined };

    expect(await prepareProviderSingleCall({
      messages: f.input.messages,
      options,
      summaryMessage: text => ({ role: 'assistant' as const, content: text }),
      summarize: async () => ''
    })).to.deep.equal(f.input.messages);
    sinon.assert.notCalled(f.prepare);
  });

  it('retains the caller output setting and the exact selected model context limit', () => {
    const f = fixture();

    f.options.settings = { maxTokens: 1024 };
    const adapter = createProviderChatContextAdapter({
      ...f.input,
      modelInfo: {
        id: 'fixture/native-model',
        type: 'llm',
        provider: 'fixture',
        providerModel: 'native',
        displayName: 'Native',
        maxContextLength: 32768
      }
    });

    expect(adapter.reservedOutputTokens).to.equal(1024);
    expect(adapter.contextWindowTokens).to.equal(32768);
  });

  it('reserves and settles a tool-free summary independently of the ordinary request', async () => {
    const f = fixture();

    f.options.settings = { maxTokens: 1024 };
    const settle = sandbox.stub().resolves();
    const reserve = sandbox.stub().resolves(settle);
    const ordinary = sandbox.stub().resolves();

    f.options.toolExecutionContext = {
      ...f.options.toolExecutionContext!,
      reserveAdditionalModelRequest: reserve,
      onModelUsage: ordinary
    };
    const response = completed(JSON.stringify({
      objective: 'Continue task',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: ['Finish task'],
      resources: []
    }));

    response.usage = { prompt_tokens: 14, completion_tokens: 7, total_tokens: 21 };
    f.request.resolves(response);
    const adapter = createProviderChatContextAdapter({
      ...f.input,
      modelInfo: {
        id: f.options.model,
        type: 'llm',
        provider: 'fixture',
        providerModel: 'native',
        displayName: 'Native',
        maxContextLength: 32000,
        maxOutputTokens: 8192
      }
    });

    await adapter.compact(Array.from({ length: 10 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'history' }) as ChatCompletionMessageParam), 20000);
    sinon.assert.callOrder(reserve, f.request, settle);
    expect(f.request.firstCall.args[1]).to.equal(f.options.model);
    expect(f.request.firstCall.args[2]).to.deep.equal([]);
    expect(f.request.firstCall.args[3].maxTokens).to.equal(reserve.firstCall.args[0]);
    sinon.assert.calledOnceWithExactly(reserve, 1024);
    expect(settle.firstCall.args[0]).to.include({ inputTokens: 14, outputTokens: 7 });
    sinon.assert.notCalled(ordinary);
  });

  it('bounds single-call portable summaries to the captured allowance', async () => {
    const f = fixture();

    f.options.settings = { maxTokens: 1024 };
    const summarize = sandbox.stub().resolves(JSON.stringify({
      objective: 'Finish',
      constraints: [],
      decisions: [],
      completedWork: [],
      remainingWork: [],
      resources: []
    }));

    f.prepare.callsFake(async (_binding, input, adapter) => adapter.compact(input, 100_000));
    await prepareProviderSingleCall<ChatCompletionMessageParam>({
      messages: Array.from({ length: 8 }, () => ({ role: 'user' as const, content: 'History' })),
      options: f.options,
      modelInfo: {
        id: f.options.model,
        type: 'llm',
        provider: 'fixture',
        providerModel: 'native',
        displayName: 'Native',
        maxOutputTokens: 8192
      },
      summaryMessage: text => ({ role: 'assistant' as const, content: text }),
      summarize
    });
    expect(summarize.firstCall.args[1]).to.equal(1024);
  });
});
