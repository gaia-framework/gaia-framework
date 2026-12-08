import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { EmperoTextToSpeechProvider } from './EmperoTextToSpeechProvider.js';

describe('Empero PiVo', () => {
  afterEach(() => sinon.restore());
  it('offers Pi and Vo and rejects unavailable voices, instructions and oversized text before synthesis', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.speech.providers.empero.enabled').returns(true);
    config.getOptionalString.withArgs('ai.speech.providers.empero.apiKey').returns('test');
    const provider = new EmperoTextToSpeechProvider(config);
    assert.deepEqual((await provider.listVoices()).voices.map(v => v.name), ['Pi','Vo']);
    assert.equal(provider.getModels()[0].id, 'empero/pivo-v1');
    const fetch = sinon.stub(globalThis, 'fetch');
    for (const params of [['hello', 'absent'], ['x'.repeat(2001), 'Pi'], ['hi','Vo','empero/pivo-v1','whisper']] as const) {
      const [text, voice, model, instructions] = params;
      await assert.rejects(provider.synthesizeSpeech(text, voice, model, instructions), { code: 'speech_synthesis_validation', statusCode: 400 });
    }
    sinon.assert.notCalled(fetch);
  });
});
