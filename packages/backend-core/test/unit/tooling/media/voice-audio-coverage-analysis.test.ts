import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { assessClipAudioGaps, uncoveredAudioRanges, associateAudioObservations } from '../../../acceptance/voice/support/voice-audio-coverage-analysis.ts';

test('coverage binds calls and reattached sockets to their exact saved provider epoch', () => {
  const epochs = [{ sessionId: 'call', epoch: 1, providerSessionId: 'first' },
    { sessionId: 'call', epoch: 2, providerSessionId: 'second' }];
  const observations = [{ providerSessionId: 'second', ranges: [] },
    { providerSessionId: 'first', ranges: [{ startMs: 0, endMs: 200 }] },
    { providerSessionId: 'second', ranges: [{ startMs: 400, endMs: 600 }] }];
  const groups = associateAudioObservations(observations, epochs);
  assert.deepEqual(groups.map(group => [group.epoch, group.observations.length]), [[2, 2], [1, 1]]);
  assert(!groups[0].observations.some(observation => observation.ranges.some(range => range.startMs === 0)));
  assert.throws(() => associateAudioObservations([{ providerSessionId: 'unknown' }], epochs));
});

test('legacy unlabelled coverage is accepted only for an unambiguous single epoch', () => {
  const epochs = [{ sessionId: 'call', epoch: 1, providerSessionId: 'first' }];
  assert.equal(associateAudioObservations([{}], epochs)[0].epoch, 1);
  assert.throws(() => associateAudioObservations([{}, {}], epochs));
  assert.throws(() => associateAudioObservations([{}], [...epochs, { sessionId: 'other', epoch: 1 }]));
});

const clip = { startSample: 264000, endSample: 321600,
  sources: [{ startSample: 264000, endSample: 288000 }, { startSample: 292800, endSample: 321600 }] };

test('the reported 200 ms hole remains unattributed without a raw observation', () => {
  assert.deepEqual(assessClipAudioGaps(clip), [{ startSample: 288000, endSample: 292800,
    durationMs: 200, missingReceivedSamples: null, attribution: 'unobserved' }]);
});
test('a provider reflection hole does not count as GAIA losing received samples', () => {
  assert.equal(assessClipAudioGaps(clip, clip.sources)[0].attribution, 'absent_from_provider_reflection');
  assert.equal(assessClipAudioGaps(clip, clip.sources)[0].missingReceivedSamples, 0);
});
test('a received frame missing from a clip is an application integrity failure', () => {
  const gap = assessClipAudioGaps(clip, [{ startSample: 264000, endSample: 321600 }])[0];
  assert.equal(gap.attribution, 'received_but_missing_from_clip');
  assert.equal(gap.missingReceivedSamples, 4800);
});
test('partial loss is not hidden by a larger provider hole', () => {
  const gap = assessClipAudioGaps(clip, [...clip.sources, { startSample: 288000, endSample: 290400 }])[0];
  assert.equal(gap.missingReceivedSamples, 2400);
  assert.equal(gap.attribution, 'received_but_missing_from_clip');
});
test('out-of-order backfill and duplicate frames do not leave a false gap', () => {
  assert.deepEqual(uncoveredAudioRanges(0, 100, [
    { startSample: 80, endSample: 120 }, { startSample: 0, endSample: 20 },
    { startSample: 20, endSample: 80 }, { startSample: 0, endSample: 40 },
  ]), []);
});
test('normal gaps outside a required clip range are irrelevant', () => {
  assert.deepEqual(uncoveredAudioRanges(40, 60, [{ startSample: 40, endSample: 60 }]), []);
});
