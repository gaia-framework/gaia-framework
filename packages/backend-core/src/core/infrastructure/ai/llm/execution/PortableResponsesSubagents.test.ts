import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LLMResponseOptions } from '../../../../domain/ports/ai/llm/LLMProvider.js';
import { hasToolCoordinator, supportsSubagentCoordination } from '../../../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { createRunExecutionSession } from '../../../../domain/services/runs/RunExecutionSession.test.fixture.js';
import { AlibabaLLMProvider } from '../providers/alibaba/AlibabaLLMProvider.js';
import { SilkComputeLLMProvider } from '../providers/silkcompute/SilkComputeLLMProvider.js';
import { AbliterationLLMProvider } from '../providers/abliteration/AbliterationLLMProvider.js';
import { EmperoLLMProvider } from '../providers/empero/EmperoLLMProvider.js';
import { HuggingFaceLLMProvider } from '../providers/huggingface/HuggingFaceLLMProvider.js';
import { MiniMaxLLMProvider } from '../providers/minimax/MiniMaxLLMProvider.js';
import { PerplexityLLMProvider } from '../providers/perplexity/PerplexityLLMProvider.js';
import { RequestyLLMProvider } from '../providers/requesty/RequestyLLMProvider.js';
import type { OpenAIResponsesApiService } from '../providers/openai/responses/OpenAIResponsesApiService.js';
import type { ResponsesApiStreamService } from '../../../services/chat/ResponsesApiStreamService.js';

describe('Portable Responses delegated execution', () => {
  afterEach(() => sinon.restore());

  const config = {
    getString: () => 'https://example.test/v1',
    getOptionalBoolean: () => true,
    getOptionalStringArray: () => [],
    getOptionalString: (key: string) => key.endsWith('.apiKey') ? 'test' : 'https://example.test/compatible-mode/v1',
  } as unknown as ConfigService;

  for (const Provider of [AlibabaLLMProvider, AbliterationLLMProvider, EmperoLLMProvider, HuggingFaceLLMProvider,
    MiniMaxLLMProvider, PerplexityLLMProvider, RequestyLLMProvider, SilkComputeLLMProvider]) {
    it(`${Provider.name} keeps the approval coordinator, tool selection, budget cap and checkpoint on both call paths`, async () => {
      const pause = new SubagentWaitSuspended(['child'], 'tool_wait', undefined, 'any');
      const suspended = sinon.stub().callsFake(async function* () { yield* []; throw pause; });
      const streams = sinon.stub().callsFake(async function* () { yield* []; throw pause; });
      const responses = {
        getResponseEvents: suspended,
        getContinuationIdentity: () => 'saved-transport',
        buildResponsesTools: () => [{ type: 'function', name: 'subagent_wait' }],
        createContextAdapter: () => ({ countTokens: async () => 7 }),
      } as unknown as OpenAIResponsesApiService;
      const provider = new Provider(config, responses,
        { getResponseStream: streams } as unknown as ResponsesApiStreamService, null!, null!);
      const model = provider.id + '/model';
      const info = { id: model, providerModel: 'model', supportsTools: true, maxOutputTokens: 8192, maxContextLength: 65536 };
      const catalog = Reflect.get(provider, 'catalog');
      sinon.stub(catalog, 'list').resolves([info]);
      sinon.stub(provider as unknown as { transformAndMapMessages: () => Promise<unknown[]> }, 'transformAndMapMessages').resolves([]);
      const options = {
        userId: 'owner', runId: 'parent', model, messages: [], settings: { maxTokens: 512 },
        tools: [{ name: 'subagent_wait' }],
        toolExecutionContext: { userId: 'owner', runId: 'parent', subagentCoordination: true,
          executionSession: createRunExecutionSession('parent') },
      } as LLMResponseOptions;
      assert(hasToolCoordinator(provider));
      assert(supportsSubagentCoordination(provider, model));
      assert(provider.supportsBoundedSubagentExecution(model));
      assert(!provider.supportsBoundedSubagentExecution('other/model'));
      await assert.rejects(provider.getResponse(options), error => error === pause);
      await assert.rejects(provider.getResponseStream(options).next(), error => error === pause);
      for (const [params, transport] of [suspended.firstCall.args, streams.firstCall.args.slice(1)]) {
        assert.equal(params.toolExecutionContext, options.toolExecutionContext);
        assert.deepEqual(params.tools, options.tools);
        assert.equal(transport.maxRetries, 0);
        assert.equal(transport.contextAdapter.reservedOutputTokens, 512);
        assert.equal(transport.contextAdapter.continuationIdentity, 'saved-transport');
        assert.ok(await transport.contextAdapter.countTokens([]) > 0);
        assert.equal(transport.contextAdapter.countAccuracy, 'estimated');
        const payload = transport.requestPolicy({
          model: 'model', input: [], max_output_tokens: 512, tools: [{ name: 'subagent_wait', type: 'function' }],
        });
        assert.equal(payload.max_output_tokens, 512);
        assert.equal(payload.tools[0].name, 'subagent_wait');
      }
    });
  }
});
