import assert from 'node:assert/strict';
import type { VoiceModel } from '../../../../src/core/domain/models/voice/VoiceSession.js';
import {
  callOptions,
  permittedProvider,
  speechParts,
  validateChoice,
  type Choice,
} from '../../../../src/infrastructure/code/speech/SpeechCatalog.js';

describe('Code speech selection and segmentation', () => {
  it('offers only models that can return delegated work over the configured transport', () => {
    const model = {
      id: 'google:test',
      provider: 'google',
      runtime: 'live',
      voices: [{ id: 'one' }],
      availability: { configured: true },
      audio: { sampleRate: 24000, channels: 1, encoding: 'pcm16le' },
      appTransports: {
        supported: ['websocket', 'webrtc'],
        preferred: 'webrtc',
        websocketFallbackEnabled: false,
      },
      capabilities: { delegatedWork: true, delegationModes: ['client'] },
    } as VoiceModel;
    assert.deepEqual(callOptions([model]), []);
    model.appTransports!.websocketFallbackEnabled = true;
    assert.equal(callOptions([model])[0].textInput, false);
    model.capabilities.delegationModes = ['responses'];
    assert.deepEqual(callOptions([model]), []);
    model.capabilities.delegationModes = ['client'];
    model.capabilities.delegatedWork = false;
    assert.deepEqual(callOptions([model]), []);
  });

  it('honors a deployment allowlist, including an explicitly empty list', () => {
    assert.equal(permittedProvider(undefined, 'openai'), true);
    assert.equal(permittedProvider([], 'openai'), false);
    assert.equal(permittedProvider(['openai'], 'openai'), true);
    assert.equal(permittedProvider(['openai'], 'azure'), false);
  });

  it('requires the selected voice to belong to the exact provider and model', () => {
    const choice = (provider: string, model: string, voice: string): Choice => ({
      provider,
      model,
      label: model,
      defaultVoice: voice,
      voices: [{ id: voice, label: voice }],
    });
    const options = [choice('a', 'one', 'red'), choice('a', 'two', 'blue'), choice('b', 'one', 'gold')];
    const selected = { provider: 'a', model: 'one', voice: 'red' };
    validateChoice(options, selected);
    for (const voice of ['gold', 'blue', 'Red', ''])
      assert.throws(() => validateChoice(options, { ...selected, voice }), { status: 400 });
    assert.throws(() => validateChoice([], selected), { status: 400 });
  });

  it('strips fence labels and emphasis without discarding code or reading empty replies', () => {
    assert.deepEqual(speechParts(' **Done**\n```js\nprint(1)\n``` '), ['Done\n\nprint(1)']);
    assert.deepEqual(speechParts('  \n\n  '), []);
  });

  it('prefers sentence or word boundaries and keeps surrogate pairs intact at the hard limit', () => {
    const prefix = 'A'.repeat(900);
    const suffix = 'B'.repeat(700);
    assert.deepEqual(speechParts(prefix + '. ' + suffix), [prefix + '.', suffix]);
    assert.deepEqual(speechParts(prefix + ' ' + suffix), [prefix, suffix]);
    const text = 'x'.repeat(1399) + '🚀'.repeat(1500);
    const parts = speechParts(text);
    assert.equal(parts.join(''), text);
    for (const part of parts) {
      assert.ok(part.length > 0 && part.length <= 1400);
      assert.doesNotMatch(part, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
  });
});
