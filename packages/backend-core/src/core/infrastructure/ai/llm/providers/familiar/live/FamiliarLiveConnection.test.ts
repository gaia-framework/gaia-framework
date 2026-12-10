import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import sinon from 'sinon';
import type { VoiceMediaPeerEvents } from '../../../../../../domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { FamiliarLiveConnection } from './FamiliarLiveConnection.js';

describe('Familiar Live WebRTC', () => {
  afterEach(() => sinon.restore());

  function fixture(response: Response) {
    const received: VoiceProviderEvent[] = [];
    let controls!: VoiceMediaPeerEvents;

    const peer = {
      controlReady: true,
      createOffer: sinon.stub().resolves('offer'),
      acceptAnswer: sinon.stub().resolves(),
      sendControl: sinon.stub(),
      close: sinon.stub(),
      appendAudio: sinon.stub(),
      setMicrophoneMuted: sinon.stub(),
    };

    const fetch = sinon.stub(globalThis, 'fetch').resolves(response);
    const connection = FamiliarLiveConnection.connect('https://api.example/v1/', 'test-key', {
      model: 'familiar-1',
      voice: 'mia',
      instructions: 'Greet the caller.',
      history: [],
      signal: new AbortController().signal,
    }, events => {
      controls = events;

      return peer;
    }, event => received.push(event));

    return { connection, controls, received, peer, fetch };
  }

  it('negotiates only WebRTC and handles audio, mute acknowledgments and expiration', async () => {
    const { connection, controls, received, peer, fetch } = fixture(Response.json({
      session: { id: 'call-a' },
      transport: { type: 'webrtc', sdp: 'answer' },
    }, { status: 201 }));

    await setImmediate();

    assert.equal(String(fetch.firstCall.args[0]), 'https://api.example/v1/live/sessions');
    assert.deepEqual(JSON.parse(String(fetch.firstCall.args[1]?.body)), {
      session: {
        model: 'familiar-1',
        instructions: 'Greet the caller.',
        audio: { output: { voice: 'mia' } },
      },
      transport: { type: 'webrtc', sdp: 'offer' },
    });
    sinon.assert.calledOnceWithExactly(peer.acceptAnswer, 'answer');

    controls.control({ type: 'session.started', session: { id: 'call-a', model: 'familiar-1' } });
    assert.equal(received[0].type, 'ready');

    const pcm = new Uint8Array([12, 0]);
    connection.appendAudio(pcm);
    controls.audio(pcm);
    sinon.assert.calledOnceWithExactly(peer.appendAudio, pcm);
    assert.deepEqual(received[1], { type: 'audio', pcm });

    connection.setMicrophoneMuted(true, 'mute-id');
    sinon.assert.calledWithExactly(peer.sendControl, { type: 'session.input_audio.mute', event_id: 'mute-id' });
    controls.control({ type: 'session.input_audio.muted', client_event_id: 'mute-id' });
    assert.equal(received[2].type, 'ack');

    controls.control({ type: 'session.closed', reason: 'expired', usage: { seconds: 300 } });
    assert.deepEqual(received.slice(3), [
      { type: 'usage', seconds: 300, final: true },
      { type: 'closed', reason: 'expired' },
    ]);

    await connection.close();
    sinon.assert.calledOnce(peer.close);
  });

  it('reports provider capacity without retrying or exposing the response body', async () => {
    const { received, fetch, peer } = fixture(Response.json({ error: { message: 'private provider data' } }, { status: 503 }));

    await setImmediate();

    assert.equal(received[0].type, 'error');
    assert.match(JSON.stringify(received[0]), /familiar_no_capacity/);
    assert(!JSON.stringify(received).includes('private provider data'));
    sinon.assert.calledOnce(fetch);
    sinon.assert.calledOnce(peer.close);
  });
});
