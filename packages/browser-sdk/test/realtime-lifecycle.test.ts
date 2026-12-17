import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { BrowserRealtimeClient } from '../dist/index.js';

function fixture(t: TestContext, response: Response) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'RTCPeerConnection', original);
    else Reflect.deleteProperty(globalThis, 'RTCPeerConnection');
  });

  const channel = new EventTarget();
  const close = t.mock.fn();
  const addTrack = t.mock.fn();
  const stop = t.mock.fn();
  const mic = { readyState: 'live', stop };
  const stream = {
    getTracks: () => [{ kind: 'video' }, mic],
    getAudioTracks: () => [{ readyState: 'ended' }, mic],
  } as unknown as MediaStream;
  class Peer {
    close = close;
    addTrack = addTrack;
    createDataChannel() { return channel; }
    async createOffer() { return { sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
  }
  Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: Peer });
  const client = new BrowserRealtimeClient({ request: async () => response });
  return { stream, client, addTrack, mic, close, stop, channel };
}

test('failed SDP exchange closes the peer and leaves the caller’s audio track alone', async t => {
  const f = fixture(t, new Response(null, { status: 502 }));
  const onError = t.mock.fn();
  await assert.rejects(f.client.createRealtimeWebRtcSession(f.stream, undefined, { onError }), /502/);
  assert.equal(f.addTrack.mock.calls[0].arguments[0], f.mic);
  assert.equal(f.close.mock.calls.length, 1);
  assert.equal(f.stop.mock.calls.length, 0);
  assert.equal(onError.mock.calls.length, 1);
});

test('interrupted responses with no output and partial usage still reach the client', async t => {
  const f = fixture(t, new Response('answer'));
  const onEvent = t.mock.fn();
  const onError = t.mock.fn();
  const onUsage = t.mock.fn();
  const peer = await f.client.createRealtimeWebRtcSession(f.stream, undefined, { onEvent, onError, onUsage });
  const event = { type: 'response.done', response: { status: 'cancelled', output: [], usage: {} } };
  f.channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  assert.equal(onError.mock.calls.length, 0);
  assert.deepEqual(onEvent.mock.calls[0].arguments[0], event);
  assert.deepEqual(Object.values(onUsage.mock.calls[0].arguments[0]), [0, 0, 0, 0, 0]);
  peer.close();
});
