import assert from 'node:assert/strict';
import type { ConfigService } from '@gaia-framework/config';
import { liveVoiceModel } from './LiveVoiceModel.js';

describe('OpenAI live camera input', () => {
  it('requires managed OpenAI 1.2 and honors the operator camera setting', () => {
    const config = (enabled?: boolean) => ({
      getOptionalBoolean: (name: string) => name === 'ai.speech.live.openai.videoEnabled' ? enabled : undefined,
      getOptional: () => undefined,
      getOptionalNumber: () => undefined,
      getOptionalString: () => undefined
    }) as unknown as ConfigService;
    const model = liveVoiceModel(config(), 'openai', true, true, 'gpt-live-1.2');

    assert.equal(model.id, 'openai:gpt-live-1.2');
    assert.equal(model.displayName, 'GPT-Live-1.2');
    assert.equal(model.isDefault, true);
    assert.equal(liveVoiceModel(config(false), 'openai', true, true, 'gpt-live-1.2').isDefault, true);
    assert.equal(liveVoiceModel(config(), 'azure', true, true).isDefault, undefined);
    assert.equal(model.capabilities.continuousVideo, true);
    assert.equal(model.capabilities.videoStreamFps, 30);
    assert.deepEqual(model.capabilities.delegationModes, ['client', 'responses']);

    for (const audioOnly of [
      liveVoiceModel(config(true), 'openai', true, true),
      liveVoiceModel(config(true), 'azure', true, true),
      liveVoiceModel(config(true), 'openai', true, false, 'gpt-live-1.2'),
      liveVoiceModel(config(false), 'openai', true, true, 'gpt-live-1.2')
    ]) {
      assert.ok(!audioOnly.capabilities.continuousVideo);
      assert.equal(audioOnly.capabilities.videoStreamFps, undefined);
      assert.ok(audioOnly.capabilities.continuousAudio);
    }
  });
});
