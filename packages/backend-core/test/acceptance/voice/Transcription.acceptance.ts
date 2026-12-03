import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'mocha';
import { wavePcm } from './fixtures/SyntheticSpeech.js';
import { liveCase } from './support/TranscriptionScenario.js';

const suite = process.env.GAIA_RUN_TRANSCRIPTION_PROVIDER_ACCEPTANCE === 'true' ? describe : describe.skip;

suite('Live transcription release contract (synthetic fixture, real provider)', function () {
    this.timeout(100000);
    it('returns ordered final transcription and stops', async () => {
        const base = process.env.GAIA_ACCEPTANCE_BASE_URL;
        const cookie = process.env.GAIA_ACCEPTANCE_COOKIE;
        const model = process.env.GAIA_ACCEPTANCE_TRANSCRIPTION_MODEL;
        const file = process.env.GAIA_ACCEPTANCE_SYNTHETIC_WAV;
        assert(base && cookie && model && file, 'Explicit backend, authentication, model and synthetic WAV required');
        const pcm = wavePcm(await readFile(file));
        assert(pcm.length > 0 && pcm.length <= 30 * 48000, 'Use at most thirty seconds of synthetic audio');
        const result = await liveCase(base, cookie, pcm, { model });
        assert.equal(result.status, 'passed', result.category);
        assert.equal(result.complete, true);
    });
});
