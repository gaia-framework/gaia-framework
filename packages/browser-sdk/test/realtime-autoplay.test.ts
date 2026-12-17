import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserRealtimeClient } from '../dist/index.js';

test('a blocked fallback player can be resumed without creating another peer or taking ownership of custom tracks', async t => {
  const track = {} as RTCTrackEvent;
  const stream = { getAudioTracks: () => [{ readyState: 'live' }] } as unknown as MediaStream;
  class Peer {
    ontrack?: (event: RTCTrackEvent) => void;
    addTrack() {}
    createDataChannel() { return { addEventListener() {} }; }
    async createOffer() { return { sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
  }
  let attempts = 0;
  class Player {
    play() {
      attempts++;
      return attempts === 1 ? Promise.reject(new DOMException('Gesture required', 'NotAllowedError')) : Promise.resolve();
    }
  }
  const previousPeer = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection');
  const previousAudio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  t.after(() => {
    if (previousPeer) Object.defineProperty(globalThis, 'RTCPeerConnection', previousPeer);
    else Reflect.deleteProperty(globalThis, 'RTCPeerConnection');
    if (previousAudio) Object.defineProperty(globalThis, 'Audio', previousAudio);
    else Reflect.deleteProperty(globalThis, 'Audio');
  });
  Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: Peer });
  Object.defineProperty(globalThis, 'Audio', { configurable: true, value: Player });
  const client = new BrowserRealtimeClient({ request: async () => new Response('answer') });
  let resume!: (audio: HTMLAudioElement) => void;
  const blocked = new Promise<HTMLAudioElement>(resolve => { resume = resolve; });
  const peer = await client.createRealtimeWebRtcSession(stream, undefined, { onPlaybackBlocked: resume });
  peer.ontrack!.call(peer, { streams: [stream] } as unknown as RTCTrackEvent);
  const audio = await blocked;
  assert.equal(audio.srcObject, stream);
  await audio.play();
  assert.equal(attempts, 2);
  const onTrack = t.mock.fn();
  const owned = await client.createRealtimeWebRtcSession(stream, undefined, { onTrack });
  owned.ontrack!.call(owned, track);
  assert.equal(onTrack.mock.calls[0].arguments[0], track);
  assert.equal(attempts, 2);
});
