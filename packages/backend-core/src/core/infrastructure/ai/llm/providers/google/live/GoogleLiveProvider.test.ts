import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { GoogleLiveProvider } from './GoogleLiveProvider.js';
import { GOOGLE_LIVE_MODELS } from './GoogleLiveConfig.js';

describe('Google Live catalog', () => {
  for (const id of GOOGLE_LIVE_MODELS) {
    it(`only advertises ${id} when explicitly enabled with a key and worker`, () => {
      const config = sinon.createStubInstance(ConfigService);
      const directory = new VoiceMediaWorkerDirectory();
      const provider = new GoogleLiveProvider(config, directory, id);
      const key = config.getOptionalString.withArgs('ai.llm.providers.google.apiKey');
      const enabled = config.getOptionalBoolean.withArgs('ai.speech.live.google.enabled');
      key.returns('test');
      assert.equal(provider.model().availability.configured, false);
      enabled.returns(true);
      assert.equal(provider.model().availability.configured, false);

      directory.configure(['ws://127.0.0.1:1'], 'test');
      const model = provider.model();
      assert.equal(model.availability.configured, true);
      assert.equal(model.id, 'google:' + id);
      assert.equal(model.capabilities.textContext, id === 'gemini-live-1');
      assert.equal(model.capabilities.continuousVideo, true);
      assert.deepEqual(model.capabilities.delegationModes, ['client']);
      assert.ok(model.voices.some(voice => voice.id === model.defaultVoice));
      assert.equal(new Set(model.voices.map(voice => voice.id)).size, model.voices.length);

      config.getOptionalBoolean.withArgs('ai.speech.live.google.videoEnabled').returns(false);
      assert.equal(provider.model().capabilities.continuousVideo, false);
      enabled.returns(false);
      assert.equal(provider.model().availability.configured, false);
      enabled.returns(true);
      key.returns('  ');
      assert.equal(provider.model().availability.configured, false);
    });
  }
});
