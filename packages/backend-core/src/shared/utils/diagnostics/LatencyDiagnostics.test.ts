import knex from 'knex';
import { expect } from 'chai';
import sinon from 'sinon';
import { LatencyRecorder, latencyFields, measureLatency, observeLatency, observeResponseStream, responseUsage, flushLatencyDiagnostics, observeLatencyQuery } from './LatencyDiagnostics.js';
import { BoundedVoiceQueue } from '../voice/BoundedVoiceQueue.js';

describe('Latency diagnostics', () => {
  const observations: Array<Record<string, unknown>> = [];
  const logger = { debug: (_message: string, fields: object) => observations.push(fields as Record<string, unknown>) };

  beforeEach(() => {
    sinon.stub(process, 'env').value({ ...process.env, LOG_LEVEL: 'debug' });
    observations.length = 0;
  });

  afterEach(() => {
    flushLatencyDiagnostics();

    sinon.restore();
  });

  it('keeps concurrent causal contexts separate and removes context after completion', async () => {
    await Promise.all(['first', 'second'].map(taskId => measureLatency(logger, 'parent', { taskId }, async () => {
      await Promise.resolve();
      await measureLatency(logger, 'child', {}, async () => taskId);
    })));

    observeLatency(logger, 'outside');
    flushLatencyDiagnostics();

    for (const taskId of ['first', 'second']) {
      const parent = observations.find(item => item.stage === 'parent' && item.taskId === taskId
        && item.phase === 'started')!;
      const child = observations.find(item => item.stage === 'child' && item.taskId === taskId
        && item.phase === 'started')!;

      expect(child.parentSpanId).to.equal(parent.spanId);
    }

    expect(observations.find(item => item.stage === 'outside')).not.to.have.property('taskId');
  });

  it('attributes controlled elapsed time to the owning span', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout'] });
    const pending = measureLatency(logger, 'injected_delay', {}, () => new Promise(resolve => setTimeout(resolve, 37)));

    await clock.tickAsync(37);
    await pending;

    flushLatencyDiagnostics();

    expect(observations.find(item => item.phase === 'finished')?.elapsedMs).to.equal(37);

    clock.restore();
  });

  it('bounds the buffer, reports overflow, redacts payloads and tolerates a broken sink', () => {
    const recorder = new LatencyRecorder(2);
    recorder.observe({
      debug: () => {
        throw Error('sink');
      }
    }, 'first', {});
    recorder.observe(logger, 'second', {
      taskId: 'task',
      prompt: 'secret',
      audio: 'secret',
      bytes: 2
    });
    recorder.observe(logger, 'dropped', {});

    expect(() => recorder.flush()).not.to.throw();
    expect(observations).to.have.length(1);
    expect(observations[0]).not.to.have.property('prompt');
    expect(observations[0]).not.to.have.property('audio');
    expect(latencyFields({ prompt: 'private', elapsedMs: NaN, runId: 'id' })).to.deep.equal({ runId: 'id' });
  });

  it('preserves rejection identity when diagnostics fail', async () => {
    const failure = new Error('original');
    let caught: unknown;

    try {
      await measureLatency({
        debug: () => {
          throw Error('logger');
        }
      }, 'failure', {}, async () => {
        throw failure;
      });
    }
    catch (error) {
      caught = error;
    }

    expect(caught).to.equal(failure);
    expect(() => flushLatencyDiagnostics()).not.to.throw();
  });

  it('honors the effective logger level and skips a failed level check', () => {
    observeLatency({ ...logger, isDebugEnabled: () => false }, 'filtered');
    observeLatency({ ...logger, isDebugEnabled: () => { throw Error('unavailable'); } }, 'broken');
    process.env.LOG_LEVEL = 'info';
    observeLatency({ ...logger, isDebugEnabled: () => true }, 'allowed');
    flushLatencyDiagnostics();
    expect(observations.map(row => row.stage)).to.deep.equal(['allowed']);
  });

  it('does not emit when disabled', async () => {
    process.env.LOG_LEVEL = 'info';

    expect(await measureLatency(logger, 'off', {}, async () => 42)).to.equal(42);

    flushLatencyDiagnostics();

    expect(observations).to.have.length(0);
  });

  it('observes streamed usage once without consuming or replacing events', async () => {
    const events = [
      { type: 'response.created' },
      { type: 'response.function_call_arguments.done' },
      {
        type: 'response.completed',
        response: {
          id: 'r1',
          output: [{ type: 'function_call', arguments: 'PRIVATE_ARGUMENTS' }],
          usage: {
            input_tokens: 12,
            output_tokens: 3,
            total_tokens: 15,
            input_tokens_details: { cached_tokens: 4 }
          }
        }
      }
    ];
    const stream = await observeResponseStream(logger, { runId: 'run' }, async () => (async function*() {
      yield* events;
    })());
    const received = [];

    for await (const event of stream)
      received.push(event);

    flushLatencyDiagnostics();

    expect(received).to.deep.equal(events);
    expect(received[0]).to.equal(events[0]);
    expect(observations.filter(item => item.responseId === 'r1')).to.have.length(1);
    expect(observations.find(item => item.phase === 'provider_complete')).to.include({
      inputTokens: 12,
      outputTokens: 3,
      cachedTokens: 4,
      outputFunctionCallCount: 1,
      outputToolCallCount: 1,
    });
    expect(JSON.stringify(observations)).not.to.contain('PRIVATE_ARGUMENTS');
    expect(observations.at(-1)).to.include({ outcome: 'completed' });
  });

  it('separates setup, delayed consumption, upstream waits and application backpressure', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance', 'Date'] });
    let pulls = 0;
    const stream = await observeResponseStream(logger, {}, async () => {
      clock.tick(11);

      return (async function*() {
        pulls++;
        clock.tick(17);
        yield { type: 'response.created' };
        pulls++;
        clock.tick(23);
        yield { type: 'response.completed' };
        clock.tick(5);
      })();
    });
    clock.tick(13);

    expect(pulls).to.equal(0);

    for await (const event of stream) {
      expect(pulls).to.equal(event.type === 'response.created' ? 1 : 2);
      clock.tick(19);
    }

    flushLatencyDiagnostics();

    expect(observations.find(item => item.phase === 'provider_complete')).to.include({
      upstreamWaitMs: 40, downstreamHoldMs: 19
    });
    expect(observations.at(-1)).to.include({
      elapsedMs: 107, streamSetupMs: 11, consumerStartDelayMs: 13,
      upstreamWaitMs: 45, downstreamHoldMs: 38, observerMs: 0, outcome: 'completed'
    });
  });

  it('retains upstream failures and accounts for their wait without consuming another event', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance', 'Date'] });
    const failure = new Error('upstream failed');
    const stream = await observeResponseStream(logger, {}, async () => (async function*() {
      yield { type: 'response.created' };
      clock.tick(29);
      throw failure;
    })());
    let caught: unknown;

    try {
      for await (const _event of stream)
        clock.tick(7);
    } catch (error) {
      caught = error;
    }

    flushLatencyDiagnostics();

    expect(caught).to.equal(failure);
    expect(observations.at(-1)).to.include({
      elapsedMs: 36, upstreamWaitMs: 29, downstreamHoldMs: 7, outcome: 'failed'
    });
  });

  it('accounts for cancellation cleanup and preserves request-creation failures', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance', 'Date'] });
    const stream = await observeResponseStream(logger, {}, async () => (async function*() {
      try {
        clock.tick(3);
        yield { type: 'response.created' };
      } finally {
        clock.tick(31);
      }
    })());

    for await (const _event of stream) {
      clock.tick(7);
      break;
    }

    flushLatencyDiagnostics();

    expect(observations.at(-1)).to.include({
      elapsedMs: 41, upstreamWaitMs: 34, downstreamHoldMs: 7, outcome: 'cancelled'
    });
    const failure = new Error('creation failed');
    let caught: unknown;

    try {
      await observeResponseStream(logger, {}, async () => { throw failure; });
    } catch (error) {
      caught = error;
    }

    flushLatencyDiagnostics();

    expect(caught).to.equal(failure);
    expect(observations.at(-1)).to.include({ outcome: 'failed' });
    expect(observations.at(-1)).not.to.have.property('upstreamWaitMs');
  });

  it('closes the upstream iterator when its consumer cancels', async () => {
    let closed = false;
    const stream = await observeResponseStream(logger, {}, async () => (async function*() {
      try {
        yield { type: 'response.created' };
        yield { type: 'response.completed' };
      } finally {
        closed = true;
      }
    })());

    for await (const _event of stream)
      break;

    flushLatencyDiagnostics();

    expect(closed).to.equal(true);
    expect(observations.at(-1)).to.include({ outcome: 'cancelled' });
  });


  it('keeps point events distinct from spans and counts only queries directly owned by each span', async () => {
    await measureLatency(logger, 'parent', { taskId: 'task', taskRevision: 2 }, async () => {
      observeLatencyQuery();
      observeLatency(logger, 'point', { contextRevision: 4 });

      await measureLatency(logger, 'child', {}, async () => {
        observeLatencyQuery();
        observeLatencyQuery();
      });
    });

    flushLatencyDiagnostics();
    const parent = observations.find(item => item.stage === 'parent' && item.phase === 'finished')!;
    const point = observations.find(item => item.stage === 'point')!;

    expect(point).to.include({
      phase: 'event',
      parentSpanId: parent.spanId,
      taskRevision: 2,
      contextRevision: 4
    });
    expect(point).not.to.have.property('spanId');
    expect(parent.directQueryCount).to.equal(1);
    expect(observations.find(item => item.stage === 'child' && item.phase === 'finished')?.directQueryCount).to.equal(2);
  });

  it('returns the original stream without wrapping or consuming it while disabled', async () => {
    process.env.LOG_LEVEL = 'info';
    const stream = (async function*() {
      yield { type: 'response.created' };
    })();

    expect(await observeResponseStream(logger, {}, async () => stream)).to.equal(stream);

    flushLatencyDiagnostics();

    expect(observations).to.have.length(0);
  });

  it('rejects invalid usage and preserves available request identity', () => {
    expect(responseUsage({ _request_id: 'request', usage: { input_tokens: -1, output_tokens: NaN, total_tokens: Infinity } }))
      .to.deep.equal({ requestId: 'request' });
  });


  it('counts real concurrent SQLite queries without recording SQL or bindings', async () => {
    const database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    database.on('query', observeLatencyQuery);

    try {
      await Promise.all(['first', 'second'].map(taskId => measureLatency(logger, 'database', { taskId }, async () => {
        await database.raw('SELECT ? as secret', ['private binding']);

        if (taskId === 'first')
          await database.raw('SELECT 1');
      })));

      flushLatencyDiagnostics();

      expect(observations.find(x => x.taskId === 'first' && x.phase === 'finished')?.directQueryCount).to.equal(2);
      expect(observations.find(x => x.taskId === 'second' && x.phase === 'finished')?.directQueryCount).to.equal(1);
      expect(JSON.stringify(observations)).not.to.include('SELECT');
      expect(JSON.stringify(observations)).not.to.include('private binding');
    } finally {
      database.removeListener('query', observeLatencyQuery);

      await database.destroy();
    }
  });

  it('reports overflow and bounded queue work even when rejection occurs during active work', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout'] });
    const samples: Array<{ count: number; workMs: number; maxPendingBytes: number }> = [];
    const queue = new BoundedVoiceQueue(4, () => undefined, value => samples.push(value));
    queue.enqueue(4, () => new Promise(resolve => setTimeout(resolve, 25)));

    await clock.tickAsync(5);

    expect(queue.enqueue(1, async () => undefined)).to.equal(false);

    await clock.tickAsync(20);
    await queue.drain();

    expect(samples.reduce((sum, sample) => sum + sample.count, 0)).to.equal(1);
    expect(samples.reduce((sum, sample) => sum + sample.workMs, 0)).to.equal(25);
    expect(Math.max(...samples.map(sample => sample.maxPendingBytes))).to.equal(4);

    const recorder = new LatencyRecorder(1);
    recorder.observe(logger, 'kept', {});
    recorder.observe(logger, 'overflow', {});
    recorder.flush();

    expect(observations.find(x => x.stage === 'kept')?.droppedObservations).to.equal(1);

    clock.restore();
  });

  it('keeps absent provider usage unavailable', () => {
    expect(responseUsage({ id: 'r' })).to.deep.equal({ responseId: 'r' });
    expect(responseUsage({ usage: { input_tokens: 0 } })).to.deep.equal({ inputTokens: 0 });
  });

  it('counts actual output proposals without recording arguments or treating them as execution', () => {
    expect(responseUsage({
      output: [
        { type: 'message', content: 'PRIVATE_TEXT' },
        {
          type: 'function_call',
          name: 'PRIVATE_NAME',
          arguments: 'PRIVATE_ARGUMENTS'
        },
        { type: 'custom_tool_call', input: 'PRIVATE_INPUT' },
      ]
    })).to.deep.equal({ outputFunctionCallCount: 1, outputToolCallCount: 2 });
    expect(responseUsage({ output: [] })).to.deep.equal({ outputFunctionCallCount: 0, outputToolCallCount: 0 });
    expect(responseUsage({})).not.to.have.property('outputFunctionCallCount');
  });

  it('accepts only hashes and fixed tool-choice values at the diagnostic boundary', () => {
    expect(latencyFields({
      toolNamesHash: 'private',
      toolSchemaHash: 'https://private.invalid',
      toolChoice: 'private'
    })).to.deep.equal({});
    expect(latencyFields({ toolNamesHash: 'a'.repeat(64), toolChoice: 'unspecified' })).to.deep.equal({
      toolNamesHash: 'a'.repeat(64), toolChoice: 'unspecified',
    });
  });

  it('retains only valid session and room digests and rejects raw identifiers', () => {
    const names = ['sessionHash', 'expectedRoomHash', 'actualRoomHash', 'expectedMicrophoneIdentityHash', 'microphoneTrackHash',
      'expectedLocalParticipantIdentityHash', 'actualLocalParticipantIdentityHash'];
    const valid = Object.fromEntries(names.map(name => [name, 'b'.repeat(64)]));

    expect(latencyFields(valid)).to.deep.equal(valid);

    for (const value of ['PRIVATE_ROOM', 'https://private.invalid', 'b'.repeat(63), 'g'.repeat(64)])
      expect(latencyFields(Object.fromEntries(names.map(name => [name, value])))).to.deep.equal({});
  });

  it('measures queue work without changing ordering, bounds or failure behavior', async () => {
    const order: number[] = [];
    const samples: unknown[] = [];
    let release!: () => void;
    const queue = new BoundedVoiceQueue(4, () => {
      throw Error('unexpected failure');
    }, value => {
      samples.push(value);

      throw Error('observer');
    });

    expect(queue.enqueue(2, async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });

      order.push(1);
    })).to.equal(true);
    expect(queue.enqueue(2, async () => {
      order.push(2);
    })).to.equal(true);
    expect(queue.enqueue(1, async () => {
      order.push(3);
    })).to.equal(false);

    await Promise.resolve();

    release();

    await queue.drain();

    expect(order).to.deep.equal([1, 2]);
    expect(queue.sizeBytes).to.equal(0);
    expect(samples.length).to.be.greaterThan(0);
  });
});
