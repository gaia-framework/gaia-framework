import assert from 'node:assert/strict';
import { associateAudioObservations } from '../../acceptance/voice/support/voice-audio-coverage-analysis.ts';

describe('Provider observation startup identities', () => {
  const epochs = [{ sessionId: 'call', epoch: 1, providerSessionId: 'admitted' }];
  const startup = { sessionId: 'call', epoch: 2, providerSessionId: 'starting', admitted: false,
    provenance: 'worker provider-ready identity before application admission' };

  it('keeps every unadmitted frame associated with its observed worker epoch', () => {
    const observation = { providerSessionId: 'starting', ranges: [{ startMs: 200, endMs: 400, samples: 4800 }] };
    const groups = associateAudioObservations([observation], epochs, [startup]);
    assert.equal(groups[0].epoch, 2);
    assert.equal(groups[0].admission, 'not_admitted');
    assert.deepEqual(groups[0].observations, [observation]);
  });

  it('rejects absent, ambiguous, falsely admitted and conflicting identities', () => {
    const observation = [{ providerSessionId: 'starting', ranges: [] }];
    assert.throws(() => associateAudioObservations(observation, epochs));
    assert.throws(() => associateAudioObservations(observation, epochs, [startup, startup]));
    assert.throws(() => associateAudioObservations(observation, epochs, [{ ...startup, admitted: true }]));
    assert.throws(() => associateAudioObservations(observation, epochs, [{ ...startup, epoch: 1 }]));
  });
});
