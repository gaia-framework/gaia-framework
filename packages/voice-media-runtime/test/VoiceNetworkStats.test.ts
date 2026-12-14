import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeVoicePeer } from '../src/NativeVoicePeer.js';
import { voiceNetworkStats } from '../src/VoiceNetworkStats.js';

test('only audio statistics and the selected audio pair RTT leave the native peer', () => {
  const report = new Map<string, unknown>([
    ['other', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 7 }],
    ['peer', { type: 'remote-inbound-rtp', kind: 'audio', packetsLost: 4, jitter: 0.0025 }],
    ['local', { type: 'inbound-rtp', kind: 'audio', transportId: 'path', packetsReceived: 117, packetsLost: 2,
      jitter: 0.003, audioLevel: 0.72, trackIdentifier: 'sensitive' }],
    ['path', { type: 'transport', selectedCandidatePairId: 'selected' }],
    ['selected', { type: 'candidate-pair', transportId: 'path', currentRoundTripTime: 0.025, localCandidateId: 'address' }],
    ['address', { type: 'local-candidate', address: '192.0.2.1', port: 1234 }],
    ['video', { type: 'inbound-rtp', kind: 'video', packetsReceived: 999, transportId: 'different' }],
    ['different', { type: 'transport', selectedCandidatePairId: 'other' }]
  ]);

  assert.deepEqual(voiceNetworkStats(report), {
    packetsReceived: 117, packetsLost: 2, jitterMs: 3,
    remotePacketsLost: 4, remoteJitterMs: 2.5, roundTripTimeMs: 25
  });
});

test('zero is a measurement, and outgoing audio can identify the transport before inbound RTP arrives', () => {
  const report = new Map<string, unknown>([
    ['sent', { type: 'outbound-rtp', mediaType: 'audio', transportId: 'path' }],
    ['peer', { type: 'remote-inbound-rtp', mediaType: 'audio', packetsLost: 0, jitter: 0 }],
    ['path', { type: 'transport', selectedCandidatePairId: 'selected' }],
    ['selected', { type: 'candidate-pair', currentRoundTripTime: 0 }]
  ]);

  assert.deepEqual(voiceNetworkStats(report), { remotePacketsLost: 0, remoteJitterMs: 0, roundTripTimeMs: 0 });
});

test('a missing or inconsistent transport link never substitutes a different candidate pair', () => {
  const report = new Map<string, unknown>([
    ['local', { type: 'inbound-rtp', kind: 'audio', packetsReceived: 0, transportId: 'path' }],
    ['other', { type: 'candidate-pair', transportId: 'different', nominated: true, currentRoundTripTime: 0.01 }]
  ]);

  assert.deepEqual(voiceNetworkStats(report), { packetsReceived: 0 });
  report.set('path', { type: 'transport', selectedCandidatePairId: 'other' });
  assert.deepEqual(voiceNetworkStats(report), { packetsReceived: 0 });
});

test('empty or malformed reports cannot introduce bogus metrics', () => {
  assert.equal(voiceNetworkStats(new Map()), undefined);
  assert.equal(voiceNetworkStats(new Map<string, unknown>([
    ['local', { type: 'inbound-rtp', kind: 'audio', transportId: 'path', packetsReceived: '123', packetsLost: -1, jitter: NaN }],
    ['peer', { type: 'remote-inbound-rtp', kind: 'audio', packetsLost: 3.5, jitter: Number.MAX_VALUE }],
    ['path', { type: 'transport', selectedCandidatePairId: 'selected' }],
    ['selected', { type: 'candidate-pair', currentRoundTripTime: Infinity }],
    ['unrecognized', null]
  ])), undefined);
});

function fixture(getStats?: () => Promise<RTCStatsReport>): NativeVoicePeer {
  return Object.assign(Object.create(NativeVoicePeer.prototype), { closed: false, handles: { peer: { getStats } } });
}

test('native stats failures and unsupported engines do not propagate into the voice path', async () => {
  assert.equal(await fixture().readNetworkStats(), undefined);
  assert.equal(await fixture(() => { throw new Error('unavailable'); }).readNetworkStats(), undefined);
  assert.equal(await fixture(async () => { throw new Error('aborted'); }).readNetworkStats(), undefined);
});

test('a snapshot finishing after peer shutdown is discarded and later reads skip the native handle', async () => {
  let reads = 0;
  const peer = fixture(async () => {
    reads++;

    return new Map([['local', { type: 'inbound-rtp', kind: 'audio', packetsReceived: 15 }]]);
  });
  assert.deepEqual(await peer.readNetworkStats(), { packetsReceived: 15 });
  const pending = peer.readNetworkStats();
  Object.assign(peer, { closed: true });
  assert.equal(await pending, undefined);
  assert.equal(await peer.readNetworkStats(), undefined);
  assert.equal(reads, 2);
});
