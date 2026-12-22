import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import sinon from 'sinon';
import { ToolProcessor } from '../../../../tools/processing/ToolProcessor.js';
import { RunContextManagementError } from '../../../../../../domain/errors/RunContextManagementError.js';
import { OpenAIChatCompletionsService } from './OpenAIChatCompletionsService.js';

describe('OpenAI Chat Completions summary budgeting', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function createService() {
    const tools = sandbox.createStubInstance(ToolProcessor);

    tools.toTools.returns([]);

    return new OpenAIChatCompletionsService({
      debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(),
    }, tools, new OpenAI({ apiKey: 'test-key' }), sandbox.createStubInstance(ConfigService));
  }

  it('rejects removed and unknown chat IDs without substituting a default model', () => {
    const service = createService();

    for (const id of ['openai/gpt-4o-audio-preview', 'openai/gpt-4o-transcribe', 'openai/not-a-model']) {
      assert.equal(service.isValidModel(id), false);
      assert.throws(() => service.createContextAdapter(id), /not found/);
    }
  });

  for (const finishReason of ['stop', 'length'] as const) {
    it(`uses model output capacity and accepts only complete summaries (${finishReason})`, async () => {
      const service = createService();
      const summary = JSON.stringify({ objective: 'Finish', constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [] });
      const summarize = sandbox.stub(service, 'getChatCompletion').resolves({
        object: 'chat.completion',
        choices: [{ index: 0, logprobs: null, finish_reason: finishReason, message: { role: 'assistant', content: summary } }],
      });
      // Exercise the transport directly with a known model independently of its chat catalog route.
      const adapter = service.createContextAdapter('openai/gpt-5', [], { maxTokens: 128 });
      const input: ChatCompletionMessageParam[] = Array.from({ length: 8 }, () => ({ role: 'user', content: 'History' }));

      if (finishReason === 'stop') {
        assert.equal((await adapter.compact(input, 200_000)).length, 5);
      } else {
        await assert.rejects(adapter.compact(input, 200_000), RunContextManagementError);
      }

      assert.equal(adapter.reservedOutputTokens, 128);
      assert.equal(summarize.firstCall.args[3]?.maxTokens, 128_000);
      assert.deepEqual(summarize.firstCall.args[2], []);
    });
  }
});
