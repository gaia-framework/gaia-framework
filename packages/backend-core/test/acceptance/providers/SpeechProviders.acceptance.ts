import 'reflect-metadata';
import assert from 'node:assert/strict';
import { isAbsolute, join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { GoogleTextToSpeechProvider } from '../../../src/core/infrastructure/ai/speech/tts/google/GoogleTextToSpeechProvider.js';
import { SpeechAudioInspectorImpl } from '../../../src/core/infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js';
import { createAcceptanceBudget } from './support/ProviderRequestBudget.ts';
import { providerCredential } from './support/ProviderAcceptanceConfiguration.ts';

const acceptance =
  process.env.GAIA_RUN_SPEECH_PROVIDER_ACCEPTANCE === 'true' ? describe : describe.skip;

acceptance('Google speech provider original-file contract', function () {
  this.timeout(135_000);
  const cases = [
    {
      model: 'google/gemini-3.8-flash-lite-tts',
      voice: 'Kore',
      text: 'This is a short GAIA speech test.',
      instructions: 'Warm and calm.',
    },
    {
      model: 'google/gemini-3.8-flash-tts',
      voice: 'Puck',
      text: 'Bonjour, ceci est un court test de parole.',
      instructions: 'Clear and friendly.',
    },
  ];

  for (const sample of cases) {
    it(`returns validated original WAV bytes for ${sample.model}`, async () => {
      const key = providerCredential('google', process.env);
      const output = process.env.GAIA_SPEECH_PROVIDER_OUTPUT_DIRECTORY;
      assert(output && isAbsolute(output), 'Set an absolute, private speech evidence directory');
      const reserve = createAcceptanceBudget(output, { requestLimit: 2, imageLimit: 0 });
      const sandbox = sinon.createSandbox();

      try {
        const config = sandbox.createStubInstance(ConfigService);
        config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns(key);
        const provider = new GoogleTextToSpeechProvider(config);
        assert(provider.getModels().some((model) => model.id === sample.model));
        assert((await provider.listVoices()).voices.some((voice) => voice.id === sample.voice));
        await reserve(sample.model, 0, 'speech-synthesis');

        const result = await provider.synthesizeSpeechResult(
          sample.text,
          sample.voice,
          sample.model,
          sample.instructions,
          {
            abortSignal: AbortSignal.timeout(120_000),
          },
        );
        const inspected = await new SpeechAudioInspectorImpl().inspect(result.audio);
        assert.equal(inspected.mimeType, 'audio/wav');
        assert.equal(inspected.extension, 'wav');
        assert.equal(result.mimeType, inspected.mimeType);
        assert.deepEqual(inspected.audio, result.audio);
        await writeFile(join(output, `${sample.model.split('/')[1]}.wav`), result.audio);
      } finally {
        sandbox.restore();
      }
    });
  }
});
