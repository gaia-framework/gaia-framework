import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { dePacketizeRtpPackets, MediaStreamTrack, RTCPeerConnection, type RtpPacket, useH264, useOPUS } from 'werift';
import { VideoVoicePeer } from '../src/VideoVoicePeer.js';
function loopback(t: TestContext, video: 'recvonly' | 'inactive' = 'recvonly') {
  const remote = new RTCPeerConnection({
    codecs: { audio: [useOPUS({ payloadType: 111 })], video: [useH264({ payloadType: 108 })] },
    bundlePolicy: 'max-bundle',
    iceUseDefaultStunServer: false,
    iceServers: []
  });
  const echo = new MediaStreamTrack({ kind: 'audio' });
  remote.addTransceiver(echo, { direction: 'sendrecv' });
  remote.addTransceiver('video', { direction: video });

  const controls: unknown[] = [];
  const states: string[] = [];
  const timestamps: number[] = [];
  const videoFrames: RtpPacket[][] = [];
  const fragments: RtpPacket[] = [];
  let heardTone = false;

  remote.onDataChannel.subscribe(channel => {
    if (channel.label === 'oai-events')
      channel.onMessage.subscribe(message => channel.send(message));
  });

  remote.onTrack.subscribe(track => {
    track.onReceiveRtp.subscribe(packet => {
      if (track.kind === 'audio') {
        timestamps.push(packet.header.timestamp);
        echo.writeRtp(packet.clone());
        return;
      }

      fragments.push(packet);
      if (packet.header.marker)
        videoFrames.push(fragments.splice(0));
    });
  });

  const peer = new VideoVoicePeer({
    control: event => controls.push(event),
    audio: pcm => {
      const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
      heardTone ||= samples.some(sample => Math.abs(sample) > 1000);
    },
    state: state => states.push(state),
    dropped: () => {}
  });

  t.after(async () => {
    peer.close();
    echo.stop();
    await remote.close();
  });

  async function negotiate() {
    const offer = await peer.createOffer(t.signal);
    assert.match(offer, /a=rtpmap:\d+ H264\/90000/i);
    assert.match(offer, /a=rtpmap:\d+ opus\/48000/i);

    await remote.setRemoteDescription({ type: 'offer', sdp: offer });
    await remote.setLocalDescription(await remote.createAnswer());
    await peer.acceptAnswer(remote.localDescription!.sdp);
  }

  return { peer, negotiate, controls, states, timestamps, videoFrames, heardTone: () => heardTone };
}

// Two independent 64 × 48 baseline IDRs encoded with libx264, with SEI removed.
const headers = '000000016742c01fd9047b011000000300100000030320f18324800000000168cb83cb20';
const red = Buffer.from(headers + '000000016588840af118a00024031c00043ae3800097c49c9c9d75d75d75d75e', 'hex');
const blue = Buffer.from(headers + '000000016588840af118a00027a71c0004be23800082ec9c9c9d75d75d75d75e', 'hex');

test('the video peer exchanges control, Opus audio and changing H.264 frames over one connection', { timeout: 30_000 }, async t => {
  const { peer, negotiate, controls, states, timestamps, videoFrames, heardTone } = loopback(t);
  assert.equal(peer.controlReady, false);
  await negotiate();
  await t.waitFor(() => assert.ok(peer.controlReady), { timeout: 5000 });
  assert.ok(states.includes('connected'));

  const control = { type: 'session.update', session: { instructions: 'Loopback' } };
  peer.sendControl(control);
  await t.waitFor(() => assert.deepEqual(controls, [control]), { timeout: 3000 });

  const tone = Int16Array.from({ length: 2400 }, (_, i) => 12000 * Math.sin(2 * Math.PI * i / 48));
  assert.equal(heardTone(), false);
  peer.setMicrophoneMuted(false);
  peer.appendAudio(new Uint8Array(tone.buffer));
  await t.waitFor(() => assert.ok(heardTone()), { timeout: 3000 });
  assert.equal((timestamps[1] - timestamps[0]) >>> 0, 480, '10 ms of Opus uses a 48 kHz RTP clock');

  for (const [sequence, data] of [red, blue].entries()) {
    assert.equal(peer.appendH264({ data, sequence, timestampMs: sequence * 33 }), true);
    await t.waitFor(() => assert.equal(videoFrames.length, sequence + 1), { timeout: 3000 });
    const frame = dePacketizeRtpPackets('MPEG4/ISO/AVC', videoFrames[sequence]);
    assert.equal(frame.isKeyframe, true);
    assert.deepEqual(frame.data, data);
  }
  assert.notEqual(videoFrames[0][0].header.timestamp, videoFrames[1][0].header.timestamp);

  assert.ok(!states.includes('failed'));
  peer.close();
  peer.close();
  assert.equal(peer.controlReady, false);
  assert.throws(() => peer.sendControl(control), /unavailable/);
  assert.throws(() => peer.appendAudio(new Uint8Array(tone.buffer)), /Invalid voice PCM/);
  assert.equal(await peer.readNetworkStats(), undefined);
});

test('a rejected video direction fails setup instead of silently starting an audio-only call', { timeout: 15_000 }, async t => {
  const { negotiate } = loopback(t, 'inactive');
  await assert.rejects(negotiate, /rejected the H\.264 camera track/);
});
