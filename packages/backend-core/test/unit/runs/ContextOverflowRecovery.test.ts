import { readFetchChatCompletionResponse } from '../../../src/core/infrastructure/models/chat/completions/FetchChatCompletionResponse.js';
import assert from 'node:assert/strict';
import { withContextOverflowRecovery, isContextSizeRejection, openContextManagedStream } from '../../../src/core/infrastructure/ai/llm/execution/ContextOverflowRecovery.js';
import type { ToolExecutionContext } from '../../../src/core/domain/models/tools/ToolExecutionContext.js';
import { RunContextManagementError } from '../../../src/core/domain/errors/RunContextManagementError.js';

describe('Context rejection admission recovery', () => {
  const rejection = { status: 400, code: 'context_length_exceeded' };

  function fixture() {
    const events: string[] = [];
    const context = {
      userId: 'user', execution: { durable: true, context: { mode: 'auto' } },
      executionSession: { recoverRejectedContext: async () => { events.push('persist-reduction'); return ['reduced']; } },
      onModelUsage: async (usage: unknown) => { assert.deepEqual(usage, {}); events.push('unknown-usage'); },
      beforeModelContinuation: async () => { events.push('admit-new-call'); },
    } as unknown as ToolExecutionContext;

    return { events, context };
  }

  it('recovers an actual non-streaming HTTP context rejection through the response reader', async () => {
    const f = fixture();
    let calls = 0;
    let input = ['large'];
    const response = await withContextOverflowRecovery(f.context, async () => {
      calls++;
      if (calls === 1) return readFetchChatCompletionResponse(new Response(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'private prompt text' } }), { status: 400 }));
      assert.deepEqual(input, ['reduced']);
      return 'complete';
    }, items => { input = [...items] as string[]; });

    assert.equal(response, 'complete');
    assert.equal(calls, 2);
  });

  it('retries once after persisted input reduction and a new accounted admission', async () => {
    const f = fixture();
    let input = ['large'];
    let calls = 0;
    const result = await withContextOverflowRecovery(f.context, async () => {
      calls++;

      if (calls === 1) throw rejection;

      assert.deepEqual(input, ['reduced']);

      return 'completed';
    }, items => { input = [...items] as string[]; f.events.push('replace-input'); });

    assert.equal(result, 'completed');
    assert.equal(calls, 2);
    assert.deepEqual(f.events, ['unknown-usage', 'persist-reduction', 'replace-input', 'admit-new-call']);
  });
  it('parks a second context rejection without a third call', async () => {
    const f = fixture();
    let calls = 0;

    await assert.rejects(withContextOverflowRecovery(f.context, async () => { calls++; throw rejection; }, () => {}), RunContextManagementError);
    assert.equal(calls, 2);
  });
  it('never retries authentication, rate limits, transient errors or an output ceiling', async () => {
    for (const error of [{ status: 401 }, { status: 429 }, { status: 500 }, { status: 400, code: 'max_output_tokens' },
      { status: 413, message: 'Payload too large' }, { message: 'context_length_exceeded' }]) {
      const f = fixture();

      await assert.rejects(withContextOverflowRecovery(f.context, async () => { throw error; }, () => {}), value => value === error);
      assert.deepEqual(f.events, []);
      assert.equal(isContextSizeRejection(error), false);
    }
  });

  it('recovers a stream admission rejected before its first event', async () => {
    const f = fixture();
    let calls = 0;
    let closed = 0;
    const stream = await openContextManagedStream(f.context, async () => {
      const attempt = ++calls;

      return (async function* () {
        try {
          if (attempt === 1) throw rejection;

          yield 'accepted';
          yield 'finished';
        } finally { closed++; }
      })();
    }, () => {});
    const events = [];

    for await (const event of stream) events.push(event);

    assert.deepEqual(events, ['accepted', 'finished']);
    assert.equal(calls, 2);
    assert.equal(closed, 2);
  });

  it('does not replay a stream after any event has been accepted', async () => {
    const f = fixture();
    let calls = 0;
    const stream = await openContextManagedStream(f.context, async () => {
      calls++;

      return (async function* () { yield 'accepted'; throw rejection; })();
    }, () => {});

    assert.deepEqual(await stream.next(), { done: false, value: 'accepted' });
    await assert.rejects(stream.next(), error => error === rejection);
    assert.equal(calls, 1);
    assert.deepEqual(f.events, []);
  });

  it('closes a prefetched provider stream when returned before the first consumer read', async () => {
    const f = fixture();
    let closed = 0;
    const stream = await openContextManagedStream(f.context, async () => (async function* () {
      try { yield 'accepted'; yield 'finished'; }
      finally { closed++; }
    })(), () => {});

    await stream.return(undefined);
    assert.equal(closed, 1);
    assert.deepEqual(f.events, []);
  });

  it('closes a prefetched provider stream when the consumer throws before reading', async () => {
    const f = fixture();
    const failure = new Error('consumer stopped');
    let closed = 0;
    const stream = await openContextManagedStream(f.context, async () => (async function* () {
      try { yield 'accepted'; }
      finally { closed++; }
    })(), () => {});

    await assert.rejects(stream.throw(failure), error => error === failure);
    assert.equal(closed, 1);
    assert.deepEqual(f.events, []);
  });
});
