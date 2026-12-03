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

  for (const finishReason of ['stop', 'length'] as const) {
    it(`uses model output capacity and accepts only complete summaries (${finishReason})`, async () => {
      const tools = sandbox.createStubInstance(ToolProcessor);
      tools.toTools.returns([]);
      const service = new OpenAIChatCompletionsService({
        debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(),
      }, tools, new OpenAI({ apiKey: 'test-key' }), sandbox.createStubInstance(ConfigService));
      const summary = JSON.stringify({ objective: 'Finish', constraints: [], decisions: [], completedWork: [], remainingWork: [], resources: [] });
      const summarize = sandbox.stub(service, 'getChatCompletion').resolves({
        object: 'chat.completion',
        choices: [{ index: 0, logprobs: null, finish_reason: finishReason, message: { role: 'assistant', content: summary } }],
      });
      const adapter = service.createContextAdapter('openai/gpt-4o-audio-preview', [], { maxTokens: 128 });
      const input: ChatCompletionMessageParam[] = Array.from({ length: 8 }, () => ({ role: 'user', content: 'History' }));

      if (finishReason === 'stop') {
        assert.equal((await adapter.compact(input, 100_000)).length, 5);
      } else {
        await assert.rejects(adapter.compact(input, 100_000), RunContextManagementError);
      }

      assert.equal(adapter.reservedOutputTokens, 128);
      assert.equal(summarize.firstCall.args[3]?.maxTokens, 16_384);
      assert.deepEqual(summarize.firstCall.args[2], []);
    });
  }
});
