import assert from 'node:assert/strict';
import { boundRunToolResult, type RetainedRunToolResult } from '../../../../../domain/services/runs/RunToolResultContext.js';
import { anthropicToolResultProjector, chatToolResultProjector, googleToolResultProjector, responsesToolResultProjector } from './RunToolResultCodecs.js';

const result: RetainedRunToolResult = {
  reference: { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'call' },
  toolName: 'subagent_wait', value: 'long'.repeat(12_000),
};

describe('Native tool result projections', () => {
  it('preserves Responses call IDs, opaque reasoning and native media output', () => {
    const media = [{ type: 'input_image', image_url: 'https://example.test/image.png' }];
    const original = [
      { type: 'reasoning' as const, id: 'reasoning', summary: [], encrypted_content: 'opaque' },
      { type: 'function_call_output' as const, call_id: 'call', output: 'preview' },
    ];
    const projection = responsesToolResultProjector(original, [{ ...result, value: media }]);
    const projected = projection.apply(new Map([['call', media]]));

    assert.deepEqual(projected[0], original[0]);
    assert.deepEqual(projected[1], { type: 'function_call_output', call_id: 'call', output: media });
    assert.equal(original[1].output, 'preview');
  });

  it('preserves Anthropic error state and signed thinking blocks', () => {
    const original = [
      { role: 'assistant' as const, content: [{ type: 'thinking' as const, thinking: 'retained', signature: 'signature' }] },
      { role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: 'call', content: 'preview', is_error: true }] },
    ];
    const projected = anthropicToolResultProjector(original, [result]).apply(new Map([['call', result.value]]));

    assert.deepEqual(projected[0], original[0]);
    assert.deepEqual(projected[1], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: JSON.stringify(result.value), is_error: true }] });
  });

  it('rejects duplicate native call IDs rather than rewriting two unrelated slots', () => {
    assert.throws(() => chatToolResultProjector()([
      { role: 'tool', tool_call_id: 'call' }, { role: 'tool', tool_call_id: 'call' },
    ], [result]), /recovery/i);
    assert.throws(() => googleToolResultProjector([{ role: 'user', parts: [
      { functionResponse: { id: 'call', name: 'subagent_wait', response: { output: 'first' } } },
      { functionResponse: { id: 'call', name: 'subagent_wait', response: { output: 'second' } } },
    ] }], [result]), /recovery/i);
  });

  it('uses provider call order when executions finish in a different order', () => {
    const second = { ...result, reference: { ...result.reference, providerCallId: 'second' } };
    const projection = chatToolResultProjector()([
      { role: 'tool', tool_call_id: 'call' }, { role: 'tool', tool_call_id: 'second' },
    ], [second, result]);

    assert.deepEqual(projection.results.map(item => item.reference.providerCallId), ['call', 'second']);
  });

  it('leaves an older completed call unchanged when a compatible provider reuses its ID in a later batch', () => {
    const input = [
      { role: 'assistant', tool_calls: [{ id: 'call' }] },
      { role: 'tool', tool_call_id: 'call', content: 'old result' },
      { role: 'assistant', tool_calls: [{ id: 'call' }] },
      { role: 'tool', tool_call_id: 'call', content: 'current preview' },
    ];
    const prepared = chatToolResultProjector<typeof input[number]>()(input, [result])
      .apply(new Map([['call', result.value]]));

    assert.equal(prepared[1].content, 'old result');
    assert.equal(prepared[3].content, JSON.stringify(result.value));
  });

  it('matches ID-less Google outputs only in the latest batch with exact retained content', () => {
    const first = { ...result, reference: { ...result.reference, providerCallId: 'batch:call:0' } };
    const second = { ...first, reference: { ...first.reference, providerCallId: 'batch:call:1' }, value: 'second'.repeat(10_000) };
    const parts = [first, second].map(value => ({ functionResponse: {
      name: 'subagent_wait', response: { output: boundRunToolResult(value.value, value.reference) },
    } }));
    const history = { role: 'user', parts };
    const input = [history, { role: 'user', parts }];
    const projection = googleToolResultProjector(input, [first, second]);
    const prepared = projection.apply(new Map([[first.reference.providerCallId, first.value], [second.reference.providerCallId, second.value]]));

    assert.equal(projection.results.length, 2);
    assert.deepEqual(prepared[0], history);
    assert.equal(prepared[1].parts![0].functionResponse!.response!.output, first.value);
    assert.equal(prepared[1].parts![1].functionResponse!.response!.output, second.value);
  });

  it('does not bind ID-less Google results by tool name alone', () => {
    const retained = { ...result, reference: { ...result.reference, providerCallId: 'batch:call:0' } };
    const input = [{ role: 'user', parts: [{ functionResponse: { name: 'subagent_wait', response: { output: 'unrelated' } } }] }];

    assert.equal(googleToolResultProjector(input, [retained]).results.length, 0);
  });

  it('preserves Google error envelopes and thought signatures', () => {
    const input = [{ role: 'user', parts: [{ thoughtSignature: 'opaque', functionResponse: { id: 'call', name: 'subagent_wait', response: { error: 'preview' } } }] }];
    const prepared = googleToolResultProjector(input, [result]).apply(new Map([['call', result.value]]));

    assert.deepEqual(prepared[0].parts![0], { thoughtSignature: 'opaque', functionResponse: { id: 'call', name: 'subagent_wait', response: { error: result.value } } });
  });
});
