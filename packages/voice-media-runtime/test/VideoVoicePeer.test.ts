import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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

function solidFrame(channel: number) {
  const width = 64;
  const height = 48;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i + channel] = 255;
    data[i + 3] = 255;
  }

  return { width, height, data };
}

function decodeFrame(packets: RtpPacket[]) {
  const frame = dePacketizeRtpPackets('MPEG4/ISO/AVC', packets);
  assert.equal(frame.isKeyframe, true);

  const rgb = execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'h264', '-i', 'pipe:0', '-frames:v', '1',
    '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'
  ], { input: frame.data, timeout: 5000, windowsHide: true });
  assert.equal(rgb.length, 64 * 48 * 3);

  return rgb;
}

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

  await t.test('a change from red to blue survives encoding, RTP and independent decoding', async video => {
    const ffmpeg = spawnSync('ffmpeg', ['-version'], { timeout: 5000, windowsHide: true });
    const { error } = ffmpeg;
    if (error && 'code' in error && error.code === 'ENOENT' && !process.env.CI)
      return video.skip('Install FFmpeg to run the video codec check');

    assert.equal(ffmpeg.status, 0, 'FFmpeg is required for H.264 video');

    assert.equal(await peer.appendVideo(solidFrame(0), AbortSignal.abort()), false);
    assert.equal(await peer.appendVideo(solidFrame(0)), true);
    await video.waitFor(() => assert.equal(videoFrames.length, 1), { timeout: 3000 });

    await peer.appendVideo(solidFrame(2));
    await video.waitFor(() => assert.equal(videoFrames.length, 2), { timeout: 3000 });

    const [red, blue] = videoFrames.map(decodeFrame);
    assert.ok(red[0] > 230 && red[2] < 25);
    assert.ok(blue[2] > 230 && blue[0] < 25);
    assert.notEqual(videoFrames[0][0].header.timestamp, videoFrames[1][0].header.timestamp);

    // A client-encoded access unit must survive relaying without a transcode.
    const data = dePacketizeRtpPackets('MPEG4/ISO/AVC', videoFrames[0]).data;
    assert.equal(peer.appendH264({ data, sequence: 0, timestampMs: 0 }), true);
    await video.waitFor(() => assert.equal(videoFrames.length, 3), { timeout: 3000 });
    assert.deepEqual(decodeFrame(videoFrames[2]), red);
  });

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
