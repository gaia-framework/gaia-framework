import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { it as test } from 'mocha';
import { flushWebFixtureModelTraces } from '../../acceptance/web/support/tracing/WebAcceptanceTraceClient.ts';

type FlushRequest = { type: 'web_model_traces_flush'; requestId: string };

class TraceChannel extends EventEmitter {
  connected = true;
  requests: FlushRequest[] = [];
  action?: (message: FlushRequest, callback: (error: Error | null) => void) => void;

  send(message: FlushRequest, callback: (error: Error | null) => void): void {
    this.requests.push(message);
    this.action?.(message, callback);
  }
}

test('flush correlates an exact diagnostic reply and removes its IPC listener', async () => {
  const channel = new TraceChannel();

  channel.action = ({ requestId }, callback) => {
    channel.emit('message', { type: 'web_model_traces_flushed', requestId: 'another', result: { complete: true, pending: 0, failed: 0 } });
    channel.emit('message', { type: 'web_model_traces_flushed', requestId, result: { complete: true, pending: 0, failed: 0 } });
    callback(null);
  };

  assert.deepEqual(await flushWebFixtureModelTraces(channel), { complete: true, pending: 0, failed: 0 });
  assert.equal(channel.requests.length, 1);
  assert.equal(channel.listenerCount('message'), 0);
});

test('flush bounds missing or malformed replies without creating a backend request', async () => {
  const channel = new TraceChannel();

  channel.action = ({ requestId }) => {
    channel.emit('message', { type: 'web_model_traces_flushed', requestId, result: { complete: true, pending: 1, failed: 0 } });
  };

  assert.deepEqual(await flushWebFixtureModelTraces(channel, 10), { complete: false, pending: 0, failed: 1 });
  assert.equal(channel.requests.length, 1);
  assert.equal(channel.listenerCount('message'), 0);
});

test('flush preserves drained write failures as diagnostics', async () => {
  const channel = new TraceChannel();

  channel.action = ({ requestId }) => channel.emit('message', {
    type: 'web_model_traces_flushed', requestId, result: { complete: false, pending: 0, failed: 2 },
  });

  assert.deepEqual(await flushWebFixtureModelTraces(channel), { complete: false, pending: 0, failed: 2 });
  assert.equal(channel.listenerCount('message'), 0);
});

for (const failure of ['disconnected', 'throw', 'callback'] as const) {
  test(`flush reports ${failure} without leaking listeners or surfacing private errors`, async () => {
    const channel = new TraceChannel();

    channel.connected = failure !== 'disconnected';
    channel.action = (_request, callback) => {
      const error = new Error('PRIVATE_IPC_ERROR');

      if (failure === 'throw') throw error;

      callback(error);
    };

    const result = await flushWebFixtureModelTraces(channel);

    assert.deepEqual(result, { complete: false, pending: 0, failed: 1 });
    assert(!JSON.stringify(result).includes('PRIVATE_IPC_ERROR'));
    assert.equal(channel.listenerCount('message'), 0);
    assert.equal(channel.requests.length, failure === 'disconnected' ? 0 : 1);
  });
}
