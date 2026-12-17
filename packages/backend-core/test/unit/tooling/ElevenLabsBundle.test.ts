import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { bundleElevenLabsSdk } from '../../../scripts/bundleElevenLabsSdk.ts';

describe('production ElevenLabs SDK bundle', () => {
  it('serves first and repeated speech requests without loading the SDK file graph', async function () {
    this.timeout(120_000);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const temporary = await mkdtemp(resolve(root, '.elevenlabs-bundle-test-'));

    try {
      const result = await bundleElevenLabsSdk(resolve(temporary, 'ElevenLabsSdk.bundle.js'));

      assert.match(await readFile(resolve(temporary, 'ElevenLabsSdk.bundle.js.LICENSE.txt'), 'utf8'), /MIT License/);
      assert(Object.keys(result.metafile!.inputs).some(path => path.includes('elevenlabs-js/serialization/')));
      await build({
        entryPoints: [resolve(root, 'src/core/infrastructure/ai/speech/ElevenLabsClientLoader.ts')],
        outfile: resolve(temporary, 'loader.mjs'), bundle: true, platform: 'node', format: 'esm',
        external: ['./ElevenLabsSdk.js'],
      });
      const source = `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
          if (specifier.includes('elevenlabs-js')) throw new Error('Unbundled SDK load: ' + specifier);
          return nextResolve(specifier, context);
        } });
        globalThis.fetch = async () => { throw new Error('External network forbidden'); };
        const { ElevenLabsClientLoader } = await import(${JSON.stringify(pathToFileURL(resolve(temporary, 'loader.mjs')).href)});
        const requests = [];
        const loader = new ElevenLabsClientLoader({ apiKey: 'fixture', environment: 'http://127.0.0.1:1',
          fetch: async (url, init) => {
            assert.equal(new URL(url).origin, 'http://127.0.0.1:1');
            const path = new URL(url).pathname;
            requests.push(path);
            if (path === '/v1/text-to-speech/fixture') return new Response('fixture audio', { headers: { 'content-type': 'audio/mpeg' } });
            const body = path === '/v1/speech-to-text' ? { text: 'fixture transcript', language_code: 'eng', language_probability: 1, words: [] }
              : path === '/v1/voices/add' ? { voice_id: 'fixture-clone', requires_verification: false }
              : { voices: [], has_more: false, total_count: 0, next_page_token: null };
            return new Response(JSON.stringify(body),
              { headers: { 'content-type': 'application/json' } });
          } });
        const start = performance.now();
        const [first, second] = await Promise.all([loader.getClient(), loader.getClient()]);
        assert.equal(first, second);
        assert.equal(await loader.getClient(), first);
        for (let i = 0; i < 2; i++) assert.deepEqual((await first.voices.search({}, { maxRetries: 0 })).voices, []);
        const audio = await first.textToSpeech.convert('fixture', { text: 'Hello', modelId: 'eleven_multilingual_v2' }, { maxRetries: 0 });
        assert.equal(await new Response(audio).text(), 'fixture audio');
        const file = new File(['fixture audio'], 'fixture.wav', { type: 'audio/wav' });
        assert.equal((await first.speechToText.convert({ file, modelId: 'scribe_v1' }, { maxRetries: 0 })).text, 'fixture transcript');
        assert.equal((await first.voices.ivc.create({ name: 'Fixture', files: [file] }, { maxRetries: 0 })).voiceId, 'fixture-clone');
        assert.deepEqual(requests, ['/v2/voices', '/v2/voices', '/v1/text-to-speech/fixture', '/v1/speech-to-text', '/v1/voices/add']);
        const aborted = new AbortController(); aborted.abort();
        await assert.rejects(loader.getClient(aborted.signal), error => error === aborted.signal.reason);
        console.log(JSON.stringify({ coldLoadAndTwoRequestsMs: performance.now() - start }));
        hooks.deregister();
      `;
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', source], {
        timeout: 60_000, windowsHide: true, maxBuffer: 65_536,
      });

      assert(Number.isFinite(JSON.parse(stdout.trim()).coldLoadAndTwoRequestsMs));
    } finally {
      assert(temporary.startsWith(resolve(root, '.elevenlabs-bundle-test-')));
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
