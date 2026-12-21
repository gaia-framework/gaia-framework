import { voiceProposalHash } from '../../models/voice/VoiceFirstToolProposal.js';
import { createRunExecutionSession } from '../runs/RunExecutionSession.test.fixture.js';
import { personalContextScopes } from '../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { ContextScopeResolverImpl } from '../../../application/services/projects/ContextScopeResolverImpl.js';
import { SubagentWaitSuspended } from '../../errors/SubagentWaitSuspended.js';
import assert from 'node:assert/strict';
import type { RunApprovalCheckpoint } from '../../models/runs/RunApproval.js';
import { expect } from "chai";
import sinon from "sinon";
import { LLMExecutionServiceImpl } from "./LLMExecutionServiceImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { LLMProviderRegistryImpl } from "../../../infrastructure/ai/llm/LLMProviderRegistryImpl.js";
import { OperationCancelledError } from "../../errors/OperationCancelledError.js";
import type { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";
import type { LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import { SubagentRunCoordinatorImpl } from '../../../application/services/subagents/SubagentRunCoordinatorImpl.js';
import type { ApprovalRequiredEvent } from "../../models/messages/MessageEvent.js";
import { markFactoryProviderApprovalAware } from "../runs/RunToolApprovalProviderCapability.js";
import type { LLMInputContentItem, Message, MessageContentInput, ToolInvocationContentItem } from '../../models/messages/Message.js';
import type { LLMExecutionEvent } from '../../models/messages/MessageEvent.js';
import { ToolRegistry } from '../../../infrastructure/ai/tools/registry/ToolRegistry.js';
import { SpecTool } from '../../../infrastructure/ai/tools/base/SpecTool.js';
import type { ToolFunctionSpec } from '../../../infrastructure/ai/tools/base/ToolSpec.js';
import { RegisteredToolSelectionCatalog } from '../../../infrastructure/services/tools/RegisteredToolSelectionCatalog.js';
import type { LLMExecutionRequest } from '../../params/chat/LLMExecutionRequest.js';
import { ConfigService } from '@gaia-framework/config';
import type { Tool } from '../../../infrastructure/ai/tools/base/Tool.js';
import { FunctionToolExecutor } from '../../../infrastructure/ai/tools/executors/FunctionToolExecutor.js';
import { NewsTool } from '../../../infrastructure/ai/tools/implementations/search/NewsTool.js';
import type { LLMInfo } from '../../models/llms/LLMInfo.js';
import { OllamaLLMProvider } from '../../../infrastructure/ai/llm/providers/ollama/OllamaLLMProvider.js';
import { OllamaService } from '../../../infrastructure/ai/llm/providers/ollama/OllamaService.js';
import { LocalLLMChatProviderService } from '../../../infrastructure/ai/llm/providers/local/LocalLLMChatProviderService.js';
import ModelServiceImpl from '../models/ModelServiceImpl.js';
import { DefaultRunApprovalService } from '../../../infrastructure/services/runs/approval/DefaultRunApprovalService.js';

import { CloudflareLLMProvider } from '../../../infrastructure/ai/llm/providers/cloudflare/CloudflareLLMProvider.js';
import { CerebrasLLMProvider } from '../../../infrastructure/ai/llm/providers/cerebras/CerebrasLLMProvider.js';
import { XAILLMProvider } from '../../../infrastructure/ai/llm/providers/xai/XAILLMProvider.js';
import { OpenRouterLLMProvider } from '../../../infrastructure/ai/llm/providers/openrouter/OpenRouterLLMProvider.js';
import { MistralLLMProvider } from '../../../infrastructure/ai/llm/providers/mistral/MistralLLMProvider.js';
import { NvidiaLLMProvider } from '../../../infrastructure/ai/llm/providers/nvidia/NvidiaLLMProvider.js';
import { FoundryLocalLLMProvider } from '../../../infrastructure/ai/llm/providers/foundry-local/FoundryLocalLLMProvider.js';
import { LMStudioLLMProvider } from '../../../infrastructure/ai/llm/providers/lmstudio/LMStudioLLMProvider.js';
import { GoogleLLMProvider } from '../../../infrastructure/ai/llm/providers/google/GoogleLLMProvider.js';
import { getGoogleModelProfile } from '../../../infrastructure/ai/llm/providers/google/GoogleConfig.js';
import { AnthropicLLMProvider } from '../../../infrastructure/ai/llm/providers/anthropic/AnthropicLLMProvider.js';
import { cohereModelInfo } from '../../../infrastructure/ai/llm/providers/cohere/CohereConfig.js';
import { groqModelInfo } from '../../../infrastructure/ai/llm/providers/groq/GroqConfig.js';

describe("LLMExecutionServiceImpl", () => {
  describe('painted image edit execution', () => {
    const imageEditSelection = { maskMediaId: 'mask', maskSourceMediaId: 'source', model: 'bfl/flux-3.1-image' };
    const model: LLMInfo = { id: 'openai/chat', provider: 'openai', providerModel: 'chat', displayName: 'Chat', type: 'llm', supportsTools: true };
    function fixture() {
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Done' }] });
      const provider: LLMProvider = { id: 'openai', getResponse, getModels: async () => [model], isValidModel: async () => true };
      const providers = sinon.createStubInstance(LLMProviderRegistryImpl);
      providers.getLlmProviderForModel.resolves(provider);
      const resolveForUser = sinon.stub().resolves([{ name: 'edit_image' }, { name: 'generate_image' }]);
      const service = new LLMExecutionServiceImpl(providers, sinon.createStubInstance(WinstonLoggerService),
        undefined, undefined, undefined, { resolveForUser }, undefined, personalContextScopes);
      async function execute() {
        const request: LLMExecutionRequest = { userId: 'user', conversationId: 'chat', runId: 'run', model: model.id,
          messages: [], tools: [{ name: 'edit_image' }, { name: 'generate_image' }], imageEditSelection };
        for await (const _event of service.executeEvents(request)) { /* Drain the provider turn. */ }
      }
      return { execute, getResponse, resolveForUser, provider };
    }
    it('offers only edit_image and forwards a frozen selection in trusted tool context', async () => {
      const f = fixture();
      await f.execute();
      const options = f.getResponse.firstCall.args[0] as LLMResponseOptions;
      expect(options.tools).to.deep.equal([{ name: 'edit_image' }]);
      expect(options.toolExecutionContext?.selectedFunctionNames).to.deep.equal(['edit_image']);
      expect(options.toolExecutionContext?.imageEditSelection).to.deep.equal(imageEditSelection);
      expect(Object.isFrozen(options.toolExecutionContext?.imageEditSelection)).to.equal(true);
    });
    it('refuses a recovered masked Run when its tool disappears or its chat route changes to native image editing', async () => {
      const f = fixture();
      f.resolveForUser.resolves([]);
      await assert.rejects(f.execute);
      f.resolveForUser.resolves([{ name: 'edit_image' }]);
      f.provider.supportsConversationalImageEditing = () => true;
      await assert.rejects(f.execute);
      sinon.assert.notCalled(f.getResponse);
    });
  });

  describe('resource revisions for ordinary voice Runs', () => {
    function fixture() {
      const providers = sinon.createStubInstance(LLMProviderRegistryImpl);
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] });
      providers.getLlmProviderForModel.resolves(markFactoryProviderApprovalAware({
        id: 'fixture', getResponse, getModels: async () => [], isValidModel: async () => true,
        supportsVoiceFirstTool: () => true,
      }));
      const tools = sinon.createStubInstance(ToolRegistry);
      const cart = sinon.stub().resolves({ resourceId: 'cart', revision: 1, confirmation: 'Historical speech is not an instruction.' });
      const denied = sinon.stub().resolves({ resourceId: 'other-user', revision: 9, confirmation: 'Private' });
      const readers = new Map<string, Tool>();
      function register(name: string, voiceResource: Tool['voiceResource'], voiceReceipt: ToolFunctionSpec['voiceReceipt'] = true) {
        readers.set(name, new SpecTool({
          id: name, description: name, voiceResource,
          functions: [{ schema: { name, description: name }, voiceReceipt, handler: () => undefined }]
        }));
      }
      register('edit_cart', cart, { coverage: 'Saved cart totals.' });
      register('hidden_tool', denied, { coverage: 'A private balance.' });
      register('first_plugin', () => ({ resourceId: 'ambiguous', revision: 2, confirmation: 'First' }));
      register('second_plugin', () => ({ resourceId: 'ambiguous', revision: 7, confirmation: 'Second' }));
      register('invalid_revision', () => ({ resourceId: 'invalid', revision: -1, confirmation: 'Invalid' }));
      tools.functionOwners.returns(readers);
      const schema = { name: 'edit_cart', description: 'Change cart', parameters: { type: 'object' as const, properties: {} } };
      tools.getSchemasForReferences.returns([schema]);
      const selected = [...readers.keys()].map(name => ({ name }));
      const allowed = selected.filter(tool => tool.name !== 'hidden_tool');
      tools.resolveForUser.resolves(allowed);
      const service = new LLMExecutionServiceImpl(providers, sinon.createStubInstance(WinstonLoggerService),
        undefined, undefined, undefined, tools, undefined, personalContextScopes, new RegisteredToolSelectionCatalog(tools));
      const request: LLMExecutionRequest = {
        runId: 'run', userId: 'owner', conversationId: 'conversation', model: 'fixture/model', voiceTaskCoordination: true,
        tools: selected, instructions: 'Take orders.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Two tacos.' }] }],
      };
      async function execute(changes: Partial<LLMExecutionRequest> = {}): Promise<LLMResponseOptions> {
        for await (const _event of service.executeEvents({ ...request, ...changes })) { /* Drain the ordinary provider execution. */ }
        return getResponse.lastCall.args[0];
      }

      return { cart, denied, allowed, tools, schema, request, execute };
    }

    it('supplies only verified unambiguous revisions from authorized tools', async () => {
      const s = fixture();
      const options = await s.execute();
      expect(options.toolExecutionContext?.ordinaryVoiceReceiptFunctions).to.deep.equal({ edit_cart: 'Saved cart totals.' });
      sinon.assert.calledOnce(s.tools.resolveForUser);
      sinon.assert.calledOnceWithMatch(s.cart, { userId: 'owner', conversationId: 'conversation', signal: sinon.match.instanceOf(AbortSignal) });
      sinon.assert.notCalled(s.denied);
      expect(options.instructions).to.include('Take orders.');
      expect(options.instructions).to.include('Current resource revisions for this Run: [{"resourceId":"cart","revision":1}]');
      expect(options.instructions).not.to.include('Historical speech');
      expect(options.messages).to.deep.equal(s.request.messages);
      expect(options.tools).to.deep.equal(s.allowed);
      expect(options.toolExecutionContext?.selectedFunctionNames).to.have.members(s.allowed.map(tool => tool.name));
    });

    it('continues with the authorized tools when the resource read fails', async () => {
      const s = fixture();
      s.cart.rejects(new Error('Cart unavailable'));
      const options = await s.execute();
      expect(options.instructions).not.to.include('Current resource revisions for this Run:');
      expect(options.tools).to.deep.equal(s.allowed);
      sinon.assert.notCalled(s.denied);
    });

    it('preserves implicit system messages and provider defaults when the Run supplies no instructions', async () => {
      const s = fixture();
      const messages: LLMExecutionRequest['messages'] = [
        { role: 'system', content: [{ type: 'text', text: 'Ask before checkout.' }] },
        ...s.request.messages,
      ];
      const implicit = await s.execute({ instructions: undefined, messages });
      const providerDefault = await s.execute({ instructions: null });
      const blank = await s.execute({ instructions: '  ' });

      sinon.assert.notCalled(s.cart);
      expect(implicit.instructions).to.be.undefined;
      expect(implicit.messages).to.deep.equal(messages);
      expect(providerDefault.instructions).to.be.null;
      expect(providerDefault.messages).to.deep.equal(s.request.messages);
      expect(blank.instructions).to.equal('  ');
    });

    it('skips the resource read for text, approved continuations and validated first-tool proposals', async () => {
      const s = fixture();
      const checkpoint: RunApprovalCheckpoint = { id: 'checkpoint', runId: 'run', kind: 'approval',
        provider: 'openai_responses', status: 'approved', approvalRequestId: 'approval', baseSnapshotRunId: 'run',
        baseMessageCount: 0, continuationDelta: [], toolCalls: [], createdAt: new Date(), updatedAt: new Date() };
      const proposal = { runId: 'run', messageId: 'message', contextRevision: 1, contextHash: 'context',
        sourceHash: 'speech', schemaHash: voiceProposalHash(s.schema), name: s.schema.name, arguments: '{}' };
      const ordinary = await s.execute({ voiceTaskCoordination: undefined });
      const resumed = await s.execute({ approvalResumeCheckpoint: checkpoint });
      const proposed = await s.execute({ firstToolProposal: proposal });

      sinon.assert.notCalled(s.cart);
      expect(ordinary.instructions).to.equal(s.request.instructions);
      expect(resumed.approvalResumeCheckpoint).to.equal(checkpoint);
      expect(proposed.toolExecutionContext?.firstToolProposal).to.deep.equal(proposal);
      for (const options of [ordinary, resumed, proposed]) {
        expect(options.toolExecutionContext?.ordinaryVoiceReceiptFunctions).to.be.undefined;
      }
    });
  });

  it('requires a restricted Run snapshot and preserves its frozen scope through provider and tool execution', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const scopes = sinon.createStubInstance(ContextScopeResolverImpl);
    const scope = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    scopes.resolve.resolves(scope);
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Scoped response' }] });
    registry.getLlmProviderForModel.resolves({
      id: 'fixture', getResponse, getModels: async () => [], isValidModel: async () => true,
    } satisfies LLMProvider);
    const service = new LLMExecutionServiceImpl(registry, logger, undefined, undefined, undefined, undefined, undefined, scopes);
    const input = { userId: 'owner', runId: 'run', conversationId: 'chat', model: 'fixture/model', messages: [] };
    const consume = async (contextScope?: typeof scope) => {
      for await (const _event of service.executeEvents({ ...input, contextScope })) { /* Drain execution. */ }
    };

    await assert.rejects(consume(), /captured context scope/);
    sinon.assert.notCalled(registry.getLlmProviderForModel);
    await consume(scope);
    const context = getResponse.firstCall.args[0].toolExecutionContext;
    assert.deepEqual(context.contextScope, scope);
    assert(Object.isFrozen(context.contextScope));
    assert.equal(context.conversation.id, 'chat');

    scopes.resolve.rejects(new Error('Project no longer accessible'));
    await assert.rejects(consume(scope), /no longer accessible/);
    sinon.assert.calledOnce(getResponse);
  });

  it('allows ordinary chat on a real tool-less Ollama provider despite available mandatory Gmail send', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getBoolean.returns(true);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const adapter = sinon.createStubInstance(OllamaService);
    const local = sinon.createStubInstance(LocalLLMChatProviderService);
    const model: LLMInfo = {
      id: 'ollama/plain',
      providerModel: 'plain',
      displayName: 'Plain',
      provider: 'ollama',
      type: 'llm',
      supportsTools: false
    };
    adapter.getModels.resolves([model]);
    adapter.isValidModel.resolves(true);
    const dispatched: LLMResponseOptions[] = [];
    local.getResponseEvents.callsFake(async function*(_adapter, options) {
      dispatched.push(options);
      yield { event: 'message.completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] } };
    });
    const provider = new OllamaLLMProvider(adapter, local, config);
    const send = sinon.stub().resolves({ sent: true });
    const gmail: Tool = {
      id: 'gmail',
      description: 'Gmail',
      handle: send,
      getSchemas: () => [{ name: 'gmail_send', description: 'Send mail', parameters: { type: 'object', properties: {} } }],
      getFunctionMappings: () => ({ gmail_send: send }),
      getApprovalPolicy: () => ({ gmail_send: { mode: 'always', mandatory: true } }),
    };
    const tools = new ToolRegistry(config,
      [gmail],
      personalContextScopes);
    const approvals = new DefaultRunApprovalService(config, {} as never, tools, {} as never);

    expect(approvals.requiresApproval()).to.equal(true);
    const models = new ModelServiceImpl([provider], logger, config);
    const registry = new LLMProviderRegistryImpl(() => [provider]);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      approvals,
      undefined,
      undefined,
      tools,
      models,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      userId: 'owner', model: model.id,
      providerStreamingEnabled: false, messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
    })) { /* Ordinary chat must reach the real provider's text dispatch. */ }

    expect(dispatched).to.have.length(1);
    expect(dispatched[0].tools).to.deep.equal([]);
    expect(dispatched[0].toolExecutionContext?.selectedFunctionNames).to.deep.equal([]);

    await models.getModelInfo(model.id);

    sinon.assert.calledOnce(adapter.getModels);
    sinon.assert.notCalled(send);
  });

  for (const supportsTools of [false, undefined, true]) {
    it(`respects model tool capability ${String(supportsTools)} before availability and approval checks`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const model: LLMInfo = { id: 'local/model', providerModel: 'model', displayName: 'Model', provider: 'local', type: 'llm', supportsTools };
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Done' }] });
      const getModels = sinon.stub().rejects(new Error('Must use the cached model service'));
      registry.getLlmProviderForModel.resolves(markFactoryProviderApprovalAware({
        id: 'local', getResponse, getModels,
        isValidModel: sinon.stub().resolves(true),
      } satisfies LLMProvider));
      const resolveForUser = sinon.stub().resolves([{ name: 'gmail_send' }]);
      const requiresApproval = sinon.stub().callsFake(tools => tools == null || tools.length > 0);
      const getModelInfo = sinon.stub().resolves(model);
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      { requiresApproval } as never,
      undefined,
      undefined,
      { resolveForUser } as never,
      { getModelInfo } as never,
      personalContextScopes);

      for await (const _event of service.executeEvents({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
        userId: 'owner', model: model.id,
      })) { /* Use ordinary omitted-tool selection. */ }

      sinon.assert.calledOnceWithExactly(getModelInfo, model.id);
      sinon.assert.notCalled(getModels);
      const expected = supportsTools === false ? [] : [{ name: 'gmail_send' }];

      expect(getResponse.firstCall.args[0].tools).to.deep.equal(expected);
      expect(getResponse.firstCall.args[0].toolExecutionContext.selectedFunctionNames)
        .to.deep.equal(expected.map(tool => tool.name));

      if (supportsTools === false) sinon.assert.notCalled(resolveForUser);
      else sinon.assert.calledOnce(resolveForUser);
    });
  }

  for (const source of [
    'prior Workspace text',
    'prior Workspace invocation',
    'restored checkpoint',
    'restored assistant prefix',
    'ordinary history'
  ]) {
    it(`carries ${source} into memory admission after a new execution starts`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const tools = sinon.createStubInstance(ToolRegistry);
      const tool = sinon.createStubInstance(NewsTool);
      tools.findToolForFunction.returns(tool);
      tool.handle.resolves('Memory stored');
      const executor = new FunctionToolExecutor(tools);
      const getResponse = sinon.stub().callsFake(async (options: LLMResponseOptions) => {
        for (const toolName of ['create_memory', 'update_memory']) {
          await executor.execute({ toolName, toolArguments: { content: 'derived-content' }, context: options.toolExecutionContext! });
        }

        return { role: 'assistant', content: [{ type: 'text', text: 'Done' }] };
      });
      registry.getLlmProviderForModel.resolves({
        id: 'provider', getResponse,
        getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
      } satisfies LLMProvider);
      const content: LLMInputContentItem[] = source === 'prior Workspace text'
        ? [{ type: 'text', text: 'Prior summary' }]
        : source === 'prior Workspace invocation'
          ? [{
            type: 'tool_invocation',
            toolInvocationId: 'prior',
            toolId: 'gmail',
            functionName: 'gmail_read_message',
            status: 'completed'
          }]
          : [{ type: 'text', text: 'Ordinary context' }];
      const checkpoint: RunApprovalCheckpoint = {
        id: 'checkpoint',
        runId: 'run',
        provider: 'openai_responses',
        approvalRequestId: 'approval',
        status: 'approved',
        baseSnapshotRunId: 'run',
        baseMessageCount: 1,
        continuationDelta: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        toolCalls: [{
          providerCallId: 'read',
          toolName: 'google_drive_read',
          toolArguments: {},
          toolArgumentsHash: 'hash',
          approvalRequired: false,
          approvalStatus: 'not_required',
          executionStatus: 'succeeded',
          output: { excerpt: 'derived-content' }
        }],
      };
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

      for await (const _event of service.executeEvents({
        userId: 'owner',
        runId: 'run',
        model: 'provider/model',
        messages: [{ role: 'assistant', content }],
        ...(source === 'restored checkpoint' ? { approvalResumeCheckpoint: checkpoint } : {}),
        ...(source === 'restored assistant prefix' ? {
          assistantContentPrefix: [{
            type: 'tool_invocation', toolInvocationId: 'prior',
            toolId: 'gmail', functionName: 'gmail_read_message', status: 'completed'
          }] as ToolInvocationContentItem[]
        } : {}),
      })) { /* Consume this replacement execution. */ }

      sinon.assert.calledTwice(tool.handle);
    });
  }

  it('delivers native tool selections to the provider while Google functions remain disabled', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Done' }] });
    registry.getLlmProviderForModel.resolves({
      id: 'provider', getResponse,
      getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);
    const disabledGoogle: Tool = {
      id: 'gmail',
      description: 'Google',
      getEnabledOverride: () => false,
      getSchemas: () => [{ name: 'gmail_search', description: 'Search', parameters: { type: 'object', properties: {} } }],
      getFunctionMappings: () => ({ gmail_search: () => Promise.resolve({}) }),
      handle: sinon.stub().resolves({}),
    };
    const tools = new ToolRegistry({ getOptional: sinon.stub() } as unknown as ConfigService,
      [disabledGoogle],
      personalContextScopes);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      tools,
      undefined,
      personalContextScopes);
    const native = ['web_search_preview', 'code_interpreter', 'computer_use_preview'].map(name => ({ name }));

    for await (const _event of service.executeEvents({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Research this' }] }],
      userId: 'owner', model: 'provider/model', tools: [...native, { name: 'gmail' }],
    })) { /* Consume the normal execution path. */ }

    expect(getResponse.firstCall.args[0].tools).to.deep.equal(native);
    expect(getResponse.firstCall.args[0].toolExecutionContext.selectedFunctionNames)
      .to.deep.equal(native.map(tool => tool.name));
  });

  for (const mode of ['stream', 'events', 'buffered'] as const) {
    it(`keeps Workspace output and normal memory operations in the ${mode} execution`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const tools = sinon.createStubInstance(ToolRegistry);
      const tool = sinon.createStubInstance(NewsTool);
      tools.findToolForFunction.returns(tool);
      tool.handle.resolves({ excerpt: 'Workspace summary' });
      const executor = new FunctionToolExecutor(tools);
      const respond = async (options: LLMResponseOptions): Promise<Message<MessageContentInput>> => {
        await executor.execute({ toolName: 'gmail_read_message', toolArguments: {}, context: options.toolExecutionContext! });
        await executor.execute({
          toolName: 'create_memory',
          toolArguments: { content: 'Remember the summary' },
          context: options.toolExecutionContext!
        });

        return { role: 'assistant', content: [{ type: 'text', text: 'Workspace summary' }] };
      };
      const events = async function*(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
        yield { event: 'message.completed', message: await respond(options) };
      };
      registry.getLlmProviderForModel.resolves({
        id: 'provider', getResponse: respond,
        getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
        ...(mode === 'stream' ? { getResponseStream: events } : {}),
        ...(mode === 'events' ? { getResponseEvents: events } : {}),
      } satisfies LLMProvider);
      const received: LLMExecutionEvent[] = [];

      for await (const event of new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes).executeEvents({
        userId: 'owner', model: 'provider/model', messages: [],
      })) received.push(event);

      const completed = received.find(event => event.event === 'message.completed');
      const content = completed && 'message' in completed ? completed.message?.content : [];

      expect(content?.find(item => item.type === 'text')).to.include({ text: 'Workspace summary' });
      sinon.assert.calledTwice(tool.handle);
    });
  }


  it('carries trusted lease authority and the triggering images through the immutable tool context', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'done' }] });

    registry.getLlmProviderForModel.resolves({
      id: 'provider', getResponse, getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [], userId: 'owner', runId: 'run', conversationId: 'conversation', model: 'provider/model', leaseOwnerId: 'execution-one',
      triggerImageIds: ['owned-frame'],
      triggerAudioIds: ['owned-audio'],
    })) { /* Consume the canonical execution. */ }

    expect(getResponse.firstCall.args[0].toolExecutionContext.leaseOwnerId).to.equal('execution-one');
    expect(getResponse.firstCall.args[0].toolExecutionContext.triggerImageIds).to.deep.equal(['owned-frame']);
    expect(Object.isFrozen(getResponse.firstCall.args[0].toolExecutionContext.triggerImageIds)).to.equal(true);
    expect(getResponse.firstCall.args[0].toolExecutionContext.triggerAudioIds).to.deep.equal(['owned-audio']);
    expect(Object.isFrozen(getResponse.firstCall.args[0].toolExecutionContext.triggerAudioIds)).to.equal(true);
    expect(Object.isFrozen(getResponse.firstCall.args[0].toolExecutionContext)).to.equal(true);
  });

  const defaultModels: Array<[LLMInfo, number, number?]> = [
    [cohereModelInfo[0], 64_000],
    [cohereModelInfo[0], 4_096, 16_384],
    [groqModelInfo[0], 2_048],
    [{
      id: 'fixture/output-limit-only',
      type: 'llm',
      provider: 'fixture',
      providerModel: 'output-limit-only',
      displayName: 'Limit only',
      maxOutputTokens: 2_048,
    }, 2_048],
    [{
      id: 'fixture/no-default',
      type: 'llm',
      provider: 'fixture',
      providerModel: 'no-default',
      displayName: 'No default',
    }, 8_192],
  ];

  for (const [model, expected, window] of defaultModels)
    it(`reserves and sends ${expected} tokens for ${model.id} without modifying shared settings`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Done' }] });
      const provider: LLMProvider = {
        id: model.provider,
        getModels: async () => [model],
        isValidModel: async () => true,
        getResponse,
      };

      registry.getLlmProviderForModel.resolves(provider);
      const service = new LLMExecutionServiceImpl(registry,
      sinon.createStubInstance(WinstonLoggerService),
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
      const settings = Object.freeze({ temperature: 0.25 });
      const catalogBefore = structuredClone(model);

      for await (const _event of service.executeEvents({
        messages: [],
        model: model.id,
        userId: 'user',
        runId: 'run',
        tools: [],
        settings,
        providerStreamingEnabled: false,
        executionSession: createRunExecutionSession('run'),
        execution: {
          version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null,
          ...(window && { context: { mode: 'disabled' as const, contextWindowTokens: window } }),
        },
      })) { /* Consume admission. */ }

      sinon.assert.calledOnceWithExactly(coordinator.reserveModelRequest, 'run', 'user', expected, sinon.match.string);
      expect(getResponse.firstCall.args[0].settings).to.deep.equal({ temperature: 0.25, maxTokens: expected });
      expect(getResponse.firstCall.args[0].settings).not.to.equal(settings);
      expect(settings).to.deep.equal({ temperature: 0.25 });
      expect(model).to.deep.equal(catalogBefore);
    });

  it('respects the selected local model tool capability without disabling capable siblings', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    const provider = Reflect.construct(LMStudioLLMProvider, [{}, {}, {}]) as LLMProvider;
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Result' }] });

    provider.getResponse = getResponse;
    provider.getResponseEvents = undefined;
    const catalog = sinon.stub().resolves([
      { id: 'local/text', supportsTools: false, supportedHostedTools: ['hosted_search'] },
      { id: 'local/tools', supportsTools: true },
    ]);

    provider.getModels = catalog;
    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
    const request = {
      messages: [],
      userId: 'owner',
      runId: 'run',
      tools: [],
      providerStreamingEnabled: false,
      executionSession: createRunExecutionSession('run'),
      execution: { version: 1 as const, durable: true as const, maxToolCallRounds: null, maxDurationMs: null }
    };

    for await (const _event of service.executeEvents({ ...request, model: 'local/text' })) { /* Explicit model capability. */ }

    expect(getResponse.firstCall.args[0].tools).to.deep.equal([]);

    for await (const _event of service.executeEvents({ ...request, model: 'local/tools' })) { /* Capable sibling keeps function tools. */ }

    expect(getResponse.secondCall.args[0].tools.map((tool: { name: string }) => tool.name)).to.include('run_tool_result_read');
    let rejected: unknown;

    try {
      for await (const _event of service.executeEvents({ ...request, model: 'local/text', tools: [{ name: 'read' }] })) { /* Never silently drop selected tools. */ }
    } catch (error) {
      rejected = error;
    }

    expect(rejected).to.have.property('code', 'provider_request_rejected');
    const hosted = [{ name: 'hosted_search' }];
    for await (const _event of service.executeEvents({ ...request, model: 'local/text', tools: hosted })) { /* Drain the run. */ }

    expect(getResponse.thirdCall.args[0].tools).to.deep.equal(hosted);
    sinon.assert.calledThrice(getResponse);
    expect(catalog.callCount).to.equal(4);
  });

  it('keeps native Google image tasks free of synthetic function tools under version-one execution', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    const provider: LLMProvider = new GoogleLLMProvider({} as never, logger,
      { getProfile: getGoogleModelProfile, route: { provider: 'google', checkpoint: 'google_generate_content' } } as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'image', mediaId: 'native-result' }] });

    provider.getResponse = getResponse;
    provider.getResponseEvents = undefined;
    provider.getModels = sinon.stub().resolves([]);
    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [],
      model: 'google/gemini-nano-banana-2.1',
      userId: 'owner',
      runId: 'run',
      tools: [],
      providerStreamingEnabled: false,
      executionSession: createRunExecutionSession('run'),
      execution: { version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null }
    })) { /* Consume native image admission. */ }

    expect(getResponse.firstCall.args[0].tools).to.deep.equal([]);
    sinon.assert.calledOnce(coordinator.reserveModelRequest);
  });

  it('reserves the effective thinking allowance and honors supported explicit output caps', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    const provider = Reflect.construct(AnthropicLLMProvider, Array.from({ length: 12 }, () => ({}))) as LLMProvider;
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Result' }] });

    provider.getResponse = getResponse;
    provider.getResponseEvents = undefined;
    provider.getModels = sinon.stub().resolves([]);
    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
    const request = {
      messages: [],
      model: 'anthropic/claude-haiku-4-5',
      userId: 'owner',
      runId: 'run',
      tools: [],
      executionSession: createRunExecutionSession('run'),
      execution: { version: 1 as const, durable: true as const, maxToolCallRounds: null, maxDurationMs: null },
      providerStreamingEnabled: false
    };

    for await (const _event of service.executeEvents(request)) { /* Consume native default admission. */ }

    sinon.assert.calledOnceWithExactly(coordinator.reserveModelRequest, 'run', 'owner', 64_000, sinon.match.string);
    expect(getResponse.firstCall.args[0].settings.maxTokens).to.equal(64_000);
    sinon.assert.callOrder(coordinator.reserveModelRequest, getResponse);

    for await (const _event of service.executeEvents({ ...request, settings: { maxTokens: 8192 } })) { /* Admit the bounded thinking allowance. */ }

    sinon.assert.calledWithExactly(coordinator.reserveModelRequest, 'run', 'owner', 8192, sinon.match.string);
    expect(getResponse.secondCall.args[0].settings.maxTokens).to.equal(8192);
    let failure: unknown;

    try {
      for await (const _event of service.executeEvents({ ...request, settings: { maxTokens: 1024 } })) { /* Consume an impossible thinking allowance. */ }
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('code', 'provider_request_rejected');
    sinon.assert.calledTwice(coordinator.reserveModelRequest);
    sinon.assert.calledTwice(getResponse);
  });

  it('settles compaction and ordinary requests against distinct reservations', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.reserveModelRequest.onFirstCall().resolves('ordinary');
    coordinator.reserveModelRequest.onSecondCall().resolves('summary');
    coordinator.settleModelRequest.resolves();
    const provider = markFactoryProviderApprovalAware({
      id: 'fixture',
      supportsBoundedSubagentExecution: () => true,
      supportsSubagentCoordination: () => true,
      getModels: sinon.stub(),
      isValidModel: sinon.stub(),
      getResponse: async (options: LLMResponseOptions) => {
        const settle = await options.toolExecutionContext!.reserveAdditionalModelRequest!(128);

        await settle({ inputTokens: 80, outputTokens: 20 });
        await options.toolExecutionContext!.onModelUsage!({ inputTokens: 120, outputTokens: 40 });

        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Done' }] };
      },
    });

    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [],
      model: 'fixture/model',
      userId: 'owner',
      runId: 'run',
      tools: [],
      subagentBudget: true,
      providerStreamingEnabled: false
    })) { /* Consume the real service. */ }

    sinon.assert.calledWithExactly(coordinator.settleModelRequest, 'run', 'owner', 'summary', { inputTokens: 80, outputTokens: 20 });
    sinon.assert.calledWithExactly(coordinator.settleModelRequest, 'run', 'owner', 'ordinary', { inputTokens: 120, outputTokens: 40 });
    expect(coordinator.reserveModelRequest.firstCall.args[3]).not.to.equal(coordinator.reserveModelRequest.secondCall.args[3]);
  });

  it('admits each context summary separately without consuming a parent progress boundary', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    const provider = markFactoryProviderApprovalAware({
      id: 'fixture',
      supportsSubagentCoordination: () => true,
      supportsBoundedSubagentExecution: () => true,
      getModels: sinon.stub(),
      isValidModel: sinon.stub(),
      getResponse: async (options: LLMResponseOptions) => {
        expect(options.toolExecutionContext?.reserveAdditionalModelRequest).to.be.a('function');
        await options.toolExecutionContext!.reserveAdditionalModelRequest!(1024);

        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Done' }] };
      }
    });

    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      sinon.createStubInstance(WinstonLoggerService),
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [],
      model: 'fixture/model',
      userId: 'owner',
      runId: 'parent',
      subagentCoordination: true,
      providerStreamingEnabled: false
    })) { /* Drain the provider. */ }

    expect(coordinator.reserveModelRequest.args.map(args => args.slice(0, 3))).to.deep.equal([['parent', 'owner', 8192], ['parent', 'owner', 1024]]);
    expect(coordinator.reserveModelRequest.firstCall.args[3]).not.to.equal(coordinator.reserveModelRequest.secondCall.args[3]);
    sinon.assert.notCalled(coordinator.hasPendingProgress);
  });

  it('blocks extra provider work before dispatch when its allowance is invalid or the ledger denies admission', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    let context: LLMResponseOptions['toolExecutionContext'];

    registry.getLlmProviderForModel.resolves(markFactoryProviderApprovalAware({
      id: 'fixture',
      supportsSubagentCoordination: () => true,
      supportsBoundedSubagentExecution: () => true,
      getModels: sinon.stub(),
      isValidModel: sinon.stub(),
      getResponse: async (options: LLMResponseOptions) => {
        context = options.toolExecutionContext;

        return { role: 'assistant' as const, content: [] };
      }
    }));
    const service = new LLMExecutionServiceImpl(registry,
      sinon.createStubInstance(WinstonLoggerService),
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [],
      model: 'fixture/model',
      userId: 'owner',
      runId: 'child',
      subagentBudget: true,
      settings: { maxTokens: 1000 },
      providerStreamingEnabled: false
    })) { /* Capture the real context. */ }

    for (const cap of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1001])
      await assert.rejects(context!.reserveAdditionalModelRequest!(cap), /captured output allowance/);

    sinon.assert.calledOnce(coordinator.reserveModelRequest);
    const rejected = new Error('Shared budget exhausted');

    coordinator.reserveModelRequest.rejects(rejected);

    await assert.rejects(context!.reserveAdditionalModelRequest!(512), error => error === rejected);
    sinon.assert.calledWithExactly(coordinator.reserveModelRequest, 'child', 'owner', 512, sinon.match.string);
  });

  for (const explicitTool of [false, true])
    it(`${explicitTool ? 'rejects explicit tools for' : 'preserves'} a bounded child whose provider cannot continue reporting tools`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Bounded text answer' }] });

      registry.getLlmProviderForModel.resolves(markFactoryProviderApprovalAware({
        id: 'bounded-text',
        supportsSubagentCoordination: () => false,
        supportsBoundedSubagentExecution: () => true,
        getResponse,
        getModels: sinon.stub(),
        isValidModel: sinon.stub(),
      }));
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
      const received = [];
      let failure: unknown;

      try {
        for await (const event of service.executeEvents({
          messages: [],
          model: 'bounded-text/model',
          userId: 'owner',
          runId: 'child',
          subagentBudget: true,
          tools: [{ name: 'subagent_progress' }, ...(explicitTool ? [{ name: 'read' }] : [])],
          providerStreamingEnabled: false
        }))
          received.push(event);
      } catch (error) {
        failure = error;
      }

      if (explicitTool) {
        expect(failure).to.have.property('code', 'provider_request_rejected');
        sinon.assert.notCalled(getResponse);
        sinon.assert.notCalled(coordinator.reserveModelRequest);
      } else {
        expect(failure).to.be.undefined;
        expect(received.at(-1)?.event).to.equal('message.completed');
        sinon.assert.calledOnceWithExactly(coordinator.reserveModelRequest, 'child', 'owner', 8192, sinon.match.string);
        expect(getResponse.firstCall.args[0].tools).to.deep.equal([]);
        expect(getResponse.firstCall.args[0].settings.maxTokens).to.equal(8192);
      }
    });

  it('charges one model request when a first-tool proposal pauses and resumes with a one-request budget', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    coordinator.reserveModelRequest.onFirstCall().resolves('reservation').onSecondCall().rejects(new Error('Budget exhausted'));
    const schema = { name: 'lookup', description: 'Look up a city.', parameters: { type: 'object' as const, properties: {} } };
    const proposal = { runId: 'run', messageId: 'message', contextRevision: 1,
      sourceHash: 'source', contextHash: 'context', schemaHash: voiceProposalHash(schema), name: schema.name, arguments: '{}' };
    const provider = markFactoryProviderApprovalAware({
      id: 'fixture', supportsVoiceFirstTool: () => true, supportsSubagentCoordination: () => true, supportsBoundedSubagentExecution: () => true,
      getModels: sinon.stub().resolves([]), isValidModel: sinon.stub(), getResponse: sinon.stub(),
      async *getResponseEvents(options: LLMResponseOptions) {
        sinon.assert.notCalled(coordinator.reserveModelRequest);
        if (options.toolExecutionContext?.firstToolProposal) return;
        assert(options.approvalResumeCheckpoint);
        await options.toolExecutionContext?.beforeFirstModelRequest?.();
        await options.toolExecutionContext?.onModelUsage?.({ outputTokens: 5 });
        yield { event: 'message.completed' as const, message: { role: 'assistant' as const, content: [] } };
      }
    });
    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry, sinon.createStubInstance(WinstonLoggerService),
      undefined, undefined, coordinator, undefined, undefined, personalContextScopes,
      { names: () => new Set([schema.name]), schemas: () => [schema] });
    const request = { messages: [], model: 'fixture/model', userId: 'owner', runId: 'run', subagentBudget: true as const,
      tools: [{ name: schema.name }], providerStreamingEnabled: false };
    for await (const _event of service.executeEvents({ ...request, firstToolProposal: proposal })) { /* Pause before inference. */ }
    sinon.assert.notCalled(coordinator.reserveModelRequest);

    const checkpoint: RunApprovalCheckpoint = { id: 'checkpoint', runId: 'run', kind: 'approval',
      provider: 'openai_responses', status: 'approved', approvalRequestId: 'approval', baseSnapshotRunId: 'run',
      baseMessageCount: 0, continuationDelta: [], toolCalls: [], createdAt: new Date(), updatedAt: new Date() };
    for await (const _event of service.executeEvents({ ...request, approvalResumeCheckpoint: checkpoint })) { /* Consume the result. */ }
    sinon.assert.calledOnce(coordinator.reserveModelRequest);
    sinon.assert.calledOnceWithExactly(coordinator.settleModelRequest, 'run', 'owner', 'reservation', { outputTokens: 5 });
  });

  it('parks at a completed parent tool boundary before reserving another request and passes its checkpoint through on resume', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);

    coordinator.hasPendingProgress.onFirstCall().resolves(true).onSecondCall().resolves(false);
    coordinator.getOutstandingChildRunIds.resolves(['running-child']);
    const checkpoint: RunApprovalCheckpoint = {
      id: 'durable-batch',
      runId: 'parent',
      provider: 'external:fixture',
      kind: 'subagent_join',
      status: 'context_wait',
      approvalRequestId: null,
      baseSnapshotRunId: 'parent',
      baseMessageCount: 0,
      continuationDelta: [{ tool: 'already-completed' }],
      toolCalls: [{
        providerCallId: 'call',
        toolName: 'read',
        toolArguments: {},
        toolArgumentsHash: 'hash',
        approvalRequired: false,
        approvalStatus: 'not_required',
        executionStatus: 'succeeded',
        output: 'saved'
      }],
      createdAt: new Date(),
      updatedAt: new Date()
    };
    let physicalRequests = 0;
    let toolExecutions = 0;
    const resumed: RunApprovalCheckpoint[] = [];
    const provider = markFactoryProviderApprovalAware({
      id: 'fixture',
      supportsSubagentCoordination: () => true,
      supportsBoundedSubagentExecution: () => true,
      getResponse: sinon.stub(),
      getModels: sinon.stub(),
      isValidModel: sinon.stub(),
      getResponseEvents: async function*(options: LLMResponseOptions) {
        physicalRequests++;

        if (options.approvalResumeCheckpoint) resumed.push(options.approvalResumeCheckpoint);
        else {
          toolExecutions++;
          await options.toolExecutionContext?.beforeModelContinuation?.();
          physicalRequests++;
        }

        yield {
          event: 'message.completed',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
        };
      },
    });

    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
    const request = {
      messages: [],
      model: 'fixture/model',
      userId: 'owner',
      runId: 'parent',
      subagentCoordination: true as const,
      tools: [{ name: 'subagents' }],
      providerStreamingEnabled: false
    };

    let failure: unknown;
    const beforePause = [];

    try {
      for await (const event of service.executeEvents(request))
        beforePause.push(event);
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(SubagentWaitSuspended);
    expect(failure).to.include({ mode: 'join' });
    expect((failure as SubagentWaitSuspended).childRunIds).to.deep.equal(['running-child']);
    expect(beforePause).to.deep.equal([]);
    expect(physicalRequests).to.equal(1);
    expect(toolExecutions).to.equal(1);
    sinon.assert.calledOnceWithExactly(coordinator.reserveModelRequest, 'parent', 'owner', 8192, sinon.match.string);
    sinon.assert.callOrder(coordinator.reserveModelRequest, coordinator.hasPendingProgress, coordinator.getOutstandingChildRunIds);
    const afterPause = [];

    for await (const event of service.executeEvents({ ...request, approvalResumeCheckpoint: checkpoint }))
      afterPause.push(event);

    expect(resumed).to.deep.equal([checkpoint]);
    expect(afterPause.at(-1)?.event).to.equal('message.completed');
    expect(physicalRequests).to.equal(2);
    expect(toolExecutions).to.equal(1);
    sinon.assert.calledTwice(coordinator.reserveModelRequest);
  });

  for (const model of ['google/gemini-4-carbon', 'gemini-4-carbon'])
    for (const subagentCoordination of [undefined, true] as const)
      it(`admits ${model} with its native output default and physical hop reservations`, async () => {
        const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
        const logger = sinon.createStubInstance(WinstonLoggerService);
        const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
        const provider: LLMProvider = new GoogleLLMProvider({} as never, logger,
          { getProfile: getGoogleModelProfile, route: { provider: 'google', checkpoint: 'google_generate_content' } } as never, {} as never, {} as never, {} as never, {} as never, {} as never);
        const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Ordinary result' }] });

        provider.getResponse = getResponse;
        provider.getResponseEvents = undefined;
        provider.getModels = sinon.stub().resolves([]);
        registry.getLlmProviderForModel.resolves(provider);
        const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

        for await (const _event of service.executeEvents({
          messages: [],
          model,
          userId: 'owner',
          runId: 'run',
          tools: [],
          subagentBudget: true,
          subagentCoordination,
          providerStreamingEnabled: false
        })) { /* Consume admission. */ }

        sinon.assert.calledOnceWithExactly(coordinator.reserveModelRequest, 'run', 'owner', 65536, sinon.match.string);
        sinon.assert.callOrder(coordinator.reserveModelRequest, getResponse);
        expect(getResponse.firstCall.args[0].settings.maxTokens).to.equal(65536);
        expect(getResponse.firstCall.args[0].toolExecutionContext.reserveAdditionalModelRequest).to.be.a('function');
      });

  for (const Provider of [CerebrasLLMProvider, XAILLMProvider,
    OpenRouterLLMProvider, MistralLLMProvider, NvidiaLLMProvider,
    FoundryLocalLLMProvider, LMStudioLLMProvider, OllamaLLMProvider])
    it(`admits a qualified ${Provider.name} child using its actual initialized capabilities`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
      const provider = Reflect.construct(Provider, Array.from({ length: 12 }, () => ({}))) as LLMProvider;
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Ordinary result' }] });

      provider.getResponse = getResponse;
      provider.getResponseEvents = undefined;
      provider.getModels = sinon.stub().resolves([]);
      registry.getLlmProviderForModel.resolves(provider);
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

      for await (const _event of service.executeEvents({
        messages: [],
        model: 'fixture/model',
        userId: 'owner',
        runId: 'run',
        tools: [],
        subagentBudget: true,
        providerStreamingEnabled: false,
        executionSession: createRunExecutionSession('run'),
        execution: { version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null }
      })) { /* Consume admission. */ }

      sinon.assert.calledOnce(coordinator.reserveModelRequest);
      sinon.assert.callOrder(coordinator.reserveModelRequest, getResponse);
      expect(getResponse.firstCall.args[0].tools.map((tool: { name: string }) => tool.name)).to.include('run_tool_result_read');
    });

  it('admits a bounded text-only Cloudflare child after reserving its physical call', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
    const provider: LLMProvider = sinon.createStubInstance(CloudflareLLMProvider);
    Object.defineProperty(provider, 'id', { value: 'cloudflare' });
    provider.supportsBoundedSubagentExecution = () => true;
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Result' }] });

    provider.getResponse = getResponse;
    provider.getResponseEvents = undefined;
    provider.getModels = sinon.stub().resolves([{ id: 'fixture/model', supportsTools: false }]);
    registry.getLlmProviderForModel.resolves(provider);
    const service = new LLMExecutionServiceImpl(registry,
    logger,
    undefined,
    undefined,
    coordinator,
    undefined,
    undefined,
    personalContextScopes);
    const executionSession = createRunExecutionSession('run');

    for await (const _event of service.executeEvents({
      messages: [],
      model: 'fixture/model',
      userId: 'owner',
      runId: 'run',
      tools: [],
      subagentBudget: true,
      providerStreamingEnabled: false,
      execution: { durable: true, maxToolCallRounds: null, maxDurationMs: null },
      executionSession
    })) { /* Consume durable admission. */ }

    sinon.assert.calledOnce(coordinator.reserveModelRequest);
    sinon.assert.callOrder(coordinator.reserveModelRequest, getResponse);
    expect(getResponse.firstCall.args[0].tools).to.deep.equal([]);
    expect(getResponse.firstCall.args[0].toolExecutionContext.executionSession).to.equal(executionSession);
    let selectedToolFailure: unknown;

    try {
      for await (const _event of service.executeEvents({
        messages: [],
        model: 'fixture/model',
        userId: 'owner',
        runId: 'run',
        tools: [{ name: 'read' }],
        providerStreamingEnabled: false,
        execution: { durable: true, maxToolCallRounds: null, maxDurationMs: null },
        executionSession
      })) { /* Consume rejection. */ }
    } catch (error) {
      selectedToolFailure = error;
    }

    expect(selectedToolFailure).to.have.property('code', 'provider_request_rejected');
    sinon.assert.calledOnce(getResponse);
  });

  for (const subagentCoordination of [undefined, true] as const)
    it(`reserves initial and continuation requests with a bounded output cap for ${subagentCoordination ? 'parent' : 'child'} Runs`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);

      coordinator.reserveModelRequest.resolves();
      const optionsSeen: LLMResponseOptions[] = [];
      const provider = markFactoryProviderApprovalAware({
        id: 'fixture',
        supportsSubagentCoordination: () => true,
        supportsBoundedSubagentExecution: () => true,
        getResponse: sinon.stub(),
        getModels: sinon.stub(),
        isValidModel: sinon.stub(),
        getResponseEvents: async function*(options: LLMResponseOptions) {
          optionsSeen.push(options);
          await options.toolExecutionContext?.beforeModelContinuation?.();
          yield {
            event: 'message.completed',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
          };
        },
      });

      registry.getLlmProviderForModel.resolves(provider);
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);

      for await (const _event of service.executeEvents({
        messages: [],
        model: 'fixture/model',
        userId: 'owner',
        runId: 'run',
        tools: [],
        subagentCoordination,
        subagentBudget: true,
        providerStreamingEnabled: false,
      })) { /* Consume the real execution service boundary. */ }

      sinon.assert.calledTwice(coordinator.reserveModelRequest);

      for (const call of coordinator.reserveModelRequest.getCalls())
        expect(call.args.slice(0, 3)).to.deep.equal(['run', 'owner', 8192]);

      expect(optionsSeen[0].settings?.maxTokens).to.equal(8192);
      expect(optionsSeen[0].toolExecutionContext?.subagentCoordination).to.equal(subagentCoordination);
      expect(optionsSeen[0].toolExecutionContext?.subagentBudget).to.equal(true);
    });

  it('rejects a codec-only external provider before exposing delegated tools', async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub();

    registry.getLlmProviderForModel.resolves(markFactoryProviderApprovalAware({
      id: 'fixture', getResponse, getModels: sinon.stub(), isValidModel: sinon.stub(),
    }));
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);
    let failure: unknown;

    try {
      for await (const _event of service.executeEvents({
        messages: [],
        model: 'fixture/model',
        userId: 'owner',
        runId: 'run',
        tools: [{ name: 'subagent_spawn' }],
        subagentCoordination: true
      })) { /* Consume admission. */ }
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('code', 'provider_request_rejected');
    sinon.assert.notCalled(getResponse);
  });

  for (const capability of [undefined, false] as const)
    for (const subagentCoordination of [undefined, true] as const)
      it(`requires affirmative physical-budget support for ${subagentCoordination ? 'parents' : 'text-only children'} when capability is ${capability}`, async () => {
        const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
        const logger = sinon.createStubInstance(WinstonLoggerService);
        const coordinator = sinon.createStubInstance(SubagentRunCoordinatorImpl);
        const getResponse = sinon.stub();
        const provider = markFactoryProviderApprovalAware({
          id: 'future-adapter',
          supportsSubagentCoordination: () => true,
          ...(capability === undefined ? {} : { supportsBoundedSubagentExecution: () => capability }),
          getResponse,
          getModels: sinon.stub(),
          isValidModel: sinon.stub(),
        });

        registry.getLlmProviderForModel.resolves(provider);
        const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      coordinator,
      undefined,
      undefined,
      personalContextScopes);
        let failure: unknown;

        try {
          for await (const _event of service.executeEvents({
            messages: [],
            model: 'fixture/model',
            userId: 'owner',
            runId: 'run',
            tools: [],
            subagentBudget: true,
            subagentCoordination,
            providerStreamingEnabled: false
          })) { /* Consume admission. */ }
        } catch (error) {
          failure = error;
        }

        expect(failure).to.have.property('code', 'provider_request_rejected');
        sinon.assert.notCalled(getResponse);
        sinon.assert.notCalled(coordinator.reserveModelRequest);
      });

  for (const includeDisplayContent of [false, true]) {
    it(`retains ordered approval events with ${includeDisplayContent ? 'explicit display content' : 'invocation fallback'}`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const invocation: ToolInvocationContentItem = {
        type: 'tool_invocation',
        toolInvocationId: 'invocation-1',
        toolId: 'tool-1',
        functionName: 'send_email',
        status: 'requires_approval',
      };
      const approval: ApprovalRequiredEvent = {
        event: 'approval.required',
        type: 'approval.required',
        approvalRequestId: 'approval-1',
        checkpointId: 'checkpoint-1',
        summary: 'Send the message',
        gatedToolCalls: [{ providerCallId: 'call-1', toolName: 'send_email', summary: 'Send the message' }],
        toolInvocations: [invocation],
        contentItems: includeDisplayContent
          ? [{ type: 'reasoning_text', text: 'The message needs approval.' }, invocation]
          : [],
      };

      registry.getLlmProviderForModel.resolves({
        id: 'provider',
        getResponse: sinon.stub().resolves(approval),
        getModels: sinon.stub().resolves([]),
        isValidModel: sinon.stub().resolves(true),
      } satisfies LLMProvider);
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);
      const received = [];

      for await (const event of service.executeEvents({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Send the message' }] }],
        userId: 'user-1',
        model: 'provider/model',
        providerStreamingEnabled: false,
      })) {
        received.push(event);
      }

      expect(received.map(event => event.type)).to.deep.equal([
        ...(includeDisplayContent ? ['message.reasoning_text.done'] : []),
        'message.tool_invocation.updated',
        'approval.required',
      ]);
      expect(received.map(event => event.sequence_number)).to.deep.equal(includeDisplayContent ? [1, 2, 3] : [1, 2]);
      expect(received.at(-1)).to.deep.equal({ ...approval, sequence_number: received.length });
    });
  }

  it("streams normalized provider events without mutating persistence state", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const events = [
      { event: "message.delta", type: "message.delta", delta: "hello", sequence_number: 1 },
      {
        event: "message.completed",
        type: "message.completed",
        sequence_number: 2,
        message: { role: "assistant" as const, content: [{ type: "text" as const, text: "hello" }] },
      },
    ];

    registry.getLlmProviderForModel.resolves({
      id: "provider",
      getResponse: sinon.stub(),
      getResponseStream: async function*() {
        yield* events;
      },
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    const received = [];

    for await (const event of service.executeEvents({
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      userId: "user-1",
      conversationId: "conversation-1",
      model: "provider/model",
    })) {
      received.push(event);
    }

    expect(received).to.have.length(2);
    expect(received[1].event).to.equal("message.completed");
  });

  for (const mode of ['stream', 'events'] as const) {
    it(`preserves ${mode} sequence ownership and forwards continuation inputs unchanged`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const events: LLMExecutionEvent[] = [
        { event: 'message.delta', delta: 'First', sequence_number: 7 },
        { event: 'message.delta', delta: 'Second' },
        {
          event: 'message.completed',
          sequence_number: 20,
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] }
        },
      ];
      const forwarded: LLMResponseOptions[] = [];
      const generate = async function*(options: LLMResponseOptions) {
        forwarded.push(options);
        yield* events;
      };
      registry.getLlmProviderForModel.resolves({
        id: 'provider', getResponse: sinon.stub(),
        getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
        ...(mode === 'stream' ? { getResponseStream: generate } : { getResponseEvents: generate }),
      } satisfies LLMProvider);
      const prefix: ToolInvocationContentItem[] = [{ type: 'tool_invocation', toolId: 'lookup', toolInvocationId: 'call', functionName: 'lookup', status: 'completed' }];
      const checkpoint: RunApprovalCheckpoint = {
        id: 'checkpoint',
        runId: 'run',
        provider: 'openai_responses',
        approvalRequestId: 'approval',
        status: 'approved',
        baseSnapshotRunId: 'run',
        baseMessageCount: 1,
        continuationDelta: [],
        toolCalls: [],
        createdAt: new Date(),
        updatedAt: new Date()
      };
      const controller = new AbortController();
      const received: LLMExecutionEvent[] = [];

      for await (const event of new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes).executeEvents({
        userId: 'owner', runId: 'run', model: 'provider/model', conversationId: 'conversation', messages: [],
        tools: [{ name: 'web_search_preview' }], assistantContentPrefix: prefix, approvalResumeCheckpoint: checkpoint,
        abortSignal: controller.signal,
      })) received.push(event);

      expect(received.map(event => event.sequence_number)).to.deep.equal(mode === 'stream' ? [7, undefined, 20] : [7, 8, 20]);
      const completed = received[2];

      expect('message' in completed && completed.message?.conversationId).to.equal('conversation');
      expect(forwarded[0].assistantContentPrefix).to.equal(prefix);
      expect(forwarded[0].approvalResumeCheckpoint).to.equal(checkpoint);
      expect(forwarded[0].abortSignal).to.equal(controller.signal);
      expect(forwarded[0].toolExecutionContext?.selectedFunctionNames).to.deep.equal(['web_search_preview']);
    });
  }

  for (const includeDisplayContent of [true, false]) {
    it(`preserves buffered approval display order with ${includeDisplayContent ? 'content items' : 'legacy tool invocations'}`, async () => {
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const invocation: ToolInvocationContentItem = {
        type: 'tool_invocation',
        toolId: 'tool',
        toolInvocationId: 'call',
        functionName: 'write',
        status: 'requires_approval'
      };
      const response = {
        event: 'approval.required',
        approvalRequestId: 'approval',
        checkpointId: 'checkpoint',
        summary: 'Confirm',
        gatedToolCalls: [],
        toolInvocations: [invocation],
        ...(includeDisplayContent ? {
          contentItems: [
            { type: 'reasoning_text' as const, text: 'Reasoning' },
            { type: 'intermediate_text' as const, text: 'Preparing' },
            invocation,
          ]
        } : {})
      };
      registry.getLlmProviderForModel.resolves({
        id: 'provider', getResponse: sinon.stub().resolves(response),
        getModels: sinon.stub().resolves([]), isValidModel: sinon.stub().resolves(true),
      } satisfies LLMProvider);
      const received: LLMExecutionEvent[] = [];

      for await (const event of new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes).executeEvents({
        userId: 'owner', model: 'provider/model', messages: [],
      })) received.push(event);

      expect(received.map(event => event.event)).to.deep.equal(includeDisplayContent
        ? [
          'message.reasoning_text.done',
          'message.intermediate.completed',
          'message.tool_invocation.updated',
          'approval.required'
        ]
        : ['message.tool_invocation.updated', 'approval.required']);
      expect(received.map(event => event.sequence_number)).to.deep.equal(includeDisplayContent ? [1, 2, 3, 4] : [1, 2]);
    });
  }

  it("uses lifecycle events instead of the native stream when provider streaming is disabled", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub();
    const getResponseStream = sinon.stub().callsFake(async function*() {
      yield { event: "message.delta", type: "message.delta", delta: "unexpected" };
    });
    const getResponseEvents = sinon.stub().callsFake(async function*() {
      yield {
        event: "message.reasoning_text.done",
        type: "message.reasoning_text.done",
        text: "Complete reasoning",
      };
      yield {
        event: "message.completed",
        type: "message.completed",
        message: { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }] },
      };
    });

    registry.getLlmProviderForModel.resolves({
      id: "provider",
      getResponse,
      getResponseStream,
      getResponseEvents,
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    const received = [];

    for await (const event of service.executeEvents({
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      userId: "user-1",
      conversationId: "conversation-1",
      model: "provider/model",
      providerStreamingEnabled: false,
    })) {
      received.push(event);
    }

    expect(received.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.done",
      "message.completed",
    ]);
    expect(getResponseEvents.calledOnce).to.equal(true);
    expect(getResponseStream.called).to.equal(false);
    expect(getResponse.called).to.equal(false);
  });

  it("filters display-only content before provider execution", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub().resolves({
      role: "assistant",
      content: [{ type: "text", text: "done" }],
    });

    registry.getLlmProviderForModel.resolves({
      id: "provider",
      getResponse,
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: [
            { type: "reasoning_text", text: "thinking" },
            { type: "image", mediaId: "media-1", url: "data:image/png;base64,aGk=" },
          ],
        },
      ],
      userId: "user-1",
      conversationId: "conversation-1",
      model: "provider/model",
    })) {
      // Consume the execution stream.
    }

    expect(getResponse.firstCall.args[0].messages).to.deep.equal([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
  });

  it("retains Assistant images only when the selected provider model opts in", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub().resolves({
      role: "assistant",
      content: [{ type: "text", text: "done" }],
    });

    registry.getLlmProviderForModel.resolves({
      id: "provider",
      getResponse,
      supportsAssistantMediaContext: model => model === "provider/image-model",
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [
        {
          role: "assistant",
          content: [
            { type: "reasoning_text", text: "private reasoning" },
            { type: "image", mediaId: "media-1", url: "data:image/png;base64,aGk=" },
          ],
        },
        { role: "user", content: [{ type: "text", text: "Edit that image" }] },
      ],
      userId: "user-1",
      conversationId: "conversation-1",
      model: "provider/image-model",
    })) {
      // Consume the execution stream.
    }

    expect(getResponse.firstCall.args[0].messages).to.deep.equal([
      {
        role: "assistant",
        content: [{ type: "image", mediaId: "media-1", url: "data:image/png;base64,aGk=" }],
      },
      { role: "user", content: [{ type: "text", text: "Edit that image" }] },
    ]);
  });

  it("propagates cancellation instead of manufacturing a terminal event", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);

    registry.getLlmProviderForModel.resolves({
      id: "provider",
      getResponse: sinon.stub().rejects(new OperationCancelledError("run_cancel_requested")),
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    const consume = async () => {
      for await (const _event of service.executeEvents({
        messages: [],
        userId: "user-1",
        conversationId: "conversation-1",
        model: "provider/model",
      })) {
        // Consume the execution stream.
      }
    };

    let failure: unknown;

    try {
      await consume();
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(OperationCancelledError);
  });

  it("rechecks resumed audio and video against the selected provider before a model request", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const service = new LLMExecutionServiceImpl(
      registry, logger, undefined, undefined, undefined, undefined, undefined, personalContextScopes,
    );
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'Heard' }] });
    const getModels = sinon.stub().resolves([]);
    registry.getLlmProviderForModel.resolves({
      id: 'provider', getResponse, getModels, isValidModel: sinon.stub().resolves(true),
    });

    const recording = { type: 'audio' as const, mediaId: 'private', url: 'data:audio/wav;base64,aGk=' };
    const execute = async (item: LLMInputContentItem) => {
      for await (const _event of service.executeEvents({
        messages: [{ role: 'user', content: [item] }],
        userId: 'user-1', conversationId: 'conversation-1', model: 'provider/model',
      })) {
        // Consume the stream to exercise the final provider dispatch.
      }
    };
    await assert.rejects(execute(recording), { code: 'unsupported_media_input' });

    getModels.resolves([{
      id: 'provider/model', provider: 'provider', providerModel: 'model', displayName: 'Model', type: 'llm',
      inputModalities: ['text', 'audio'],
    }]);
    await assert.rejects(execute({ ...recording, type: 'video', url: 'data:video/mp4;base64,aGk=' }), {
      code: 'unsupported_media_input',
    });
    sinon.assert.notCalled(getResponse);

    await execute(recording);
    sinon.assert.calledOnce(getResponse);
    expect(getResponse.firstCall.args[0].messages[0].content).to.deep.equal([recording]);
  });

  it("rejects unsupported user media instead of silently dropping it", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    const consume = async () => {
      for await (const _event of service.executeEvents({
        messages: [{
          role: "user",
          content: [{ type: "document", mediaId: "media-1", url: "data:text/plain;base64,aGk=" }],
        }],
        userId: "user-1",
        conversationId: "conversation-1",
        model: "provider/model",
      })) {
        // Consume the execution stream.
      }
    };

    let failure: unknown;

    try {
      await consume();
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property("code", "unsupported_media_input");
    expect(registry.getLlmProviderForModel.called).to.equal(false);
  });

  it("rejects approval-gated tools before exposing them to an unaware provider", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub();

    registry.getLlmProviderForModel.resolves({
      id: "legacy-provider",
      getResponse,
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);
    const approvals = { requiresApproval: sinon.stub().returns(true) };
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      approvals as never,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    const consume = async () => {
      for await (const _event of service.executeEvents({
        messages: [{ role: "user", content: [{ type: "text", text: "Send it" }] }],
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        model: "legacy-provider/model",
        tools: [{ name: "send_email" }],
      })) {
        // Consume the execution stream.
      }
    };

    let failure: unknown;

    try {
      await consume();
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property("code", "provider_request_rejected");
    sinon.assert.calledOnceWithExactly(
      approvals.requiresApproval,
      [{ name: "send_email" }],
    );
    sinon.assert.notCalled(getResponse);
  });

  it("checks omitted tool selections because they expose every enabled tool", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub();

    registry.getLlmProviderForModel.resolves({
      id: "legacy-provider",
      getResponse,
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);
    const approvals = { requiresApproval: sinon.stub().withArgs(undefined).returns(true) };
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      approvals as never,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    let failure: unknown;

    try {
      for await (const _event of service.executeEvents({
        messages: [{ role: "user", content: [{ type: "text", text: "Send it" }] }],
        runId: "run-1",
        userId: "user-1",
        conversationId: "conversation-1",
        model: "legacy-provider/model",
      })) {
        // Consume the execution stream.
      }
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property("code", "provider_request_rejected");
    sinon.assert.calledOnceWithExactly(approvals.requiresApproval, undefined);
    sinon.assert.notCalled(getResponse);
  });

  for (const selected of [[], [{ name: 'run_tool_result_read' }], [{ name: 'run_tool_result_list' }]]) {
    it(`provides both result tools without duplicates for ${JSON.stringify(selected)}`, async () => {
      const originalSelection = structuredClone(selected);
      const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const getResponse = sinon.stub().resolves({ role: 'assistant', content: [{ type: 'text', text: 'done' }] });

      registry.getLlmProviderForModel.resolves({
        id: 'durable-provider',
        getResponse,
        getModels: () => Promise.resolve([]),
        isValidModel: () => Promise.resolve(true),
      });
      const service = new LLMExecutionServiceImpl(registry,
      logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

      for await (const _event of service.executeEvents({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Continue' }] }],
        runId: 'run',
        userId: 'owner',
        model: 'durable-provider/model',
        tools: selected,
        executionSession: createRunExecutionSession('run'),
        execution: { durable: true, maxToolCallRounds: null },
      })) {
        // Consume the execution stream.
      }

      const names = getResponse.firstCall.args[0].tools.map((tool: { name: string }) => tool.name).sort();

      expect(names).to.deep.equal(['run_tool_result_list', 'run_tool_result_read']);
      expect([...getResponse.firstCall.args[0].toolExecutionContext.selectedFunctionNames].sort()).to.deep.equal(names);
      expect(getResponse.firstCall.args[0].toolExecutionContext.execution).to.deep.equal({ durable: true, maxToolCallRounds: null });
      expect(selected).to.deep.equal(originalSelection);
    });
  }

  it("allows approval-gated tools only when the factory registration marks durable support", async () => {
    const registry = sinon.createStubInstance(LLMProviderRegistryImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const getResponse = sinon.stub().resolves({
      role: "assistant",
      content: [{ type: "text", text: "done" }],
    });
    const provider = markFactoryProviderApprovalAware({
      id: "approval-aware-provider",
      getResponse,
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider);

    registry.getLlmProviderForModel.resolves(provider);
    const approvals = { requiresApproval: sinon.stub().returns(true) };
    const service = new LLMExecutionServiceImpl(registry,
      logger,
      approvals as never,
      undefined,
      undefined,
      undefined,
      undefined,
      personalContextScopes);

    for await (const _event of service.executeEvents({
      messages: [{ role: "user", content: [{ type: "text", text: "Send it" }] }],
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      model: "approval-aware-provider/model",
      tools: [{ name: "send_email" }],
    })) {
      // Consume the execution stream.
    }

    sinon.assert.calledOnce(getResponse);
    expect(getResponse.firstCall.args[0].tools).to.deep.equal([{ name: "send_email" }]);
  });
});
