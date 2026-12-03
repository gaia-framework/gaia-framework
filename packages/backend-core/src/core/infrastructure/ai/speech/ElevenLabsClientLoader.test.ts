import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { getEventListeners } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { promisify } from 'node:util';
import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { ElevenLabsClientLoader } from './ElevenLabsClientLoader.js';

function deferredClient() {
  let resolve!: (client: ElevenLabsClient) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ElevenLabsClient>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

class ControlledClientLoader extends ElevenLabsClientLoader {
  creations = 0;

  constructor(private readonly pending: Promise<ElevenLabsClient>) {
    super({ apiKey: 'fixture-key' });
  }

  protected createClient(): Promise<ElevenLabsClient> {
    this.creations++;
    return this.pending;
  }
}

describe('ElevenLabs SDK loading', () => {
  it('constructs all speech providers and reads catalogs without resolving the SDK', async function () {
    this.timeout(30_000);
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const modules = ['tts/ElevenLabsTextToSpeechProvider', 'stt/ElevenLabsSpeechToTextProvider', 'cloning/ElevenLabsCloningProvider']
      .map(path => new URL(`./${path}.${extension}`, import.meta.url).href);
    const source = `
      import 'reflect-metadata';
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === '@elevenlabs/elevenlabs-js') throw new Error('Speech metadata eagerly loaded the SDK');
        return nextResolve(specifier, context);
      } });
      globalThis.fetch = async () => { throw new Error('Network is forbidden in the metadata fixture'); };
      try {
        const [tts, stt, cloning] = await Promise.all(${JSON.stringify(modules)}.map(url => import(url)));
        const config = { getString: () => 'fixture-key', getOptionalString: () => 'fixture-key' };
        const logger = { info() {}, error() {} };
        const synthesis = new tts.ElevenLabsTextToSpeechProvider(logger, config);
        const transcription = new stt.default(config);
        const clone = new cloning.ElevenLabsCloningProvider(logger, config);
        assert.equal(synthesis.getModels()[0].id, 'elevenlabs/eleven_multilingual_v2');
        assert.equal(transcription.getModels()[0].id, 'elevenlabs/scribe_v1');
        assert.equal(transcription.getTranscriptionCapabilities().configured, true);
        assert.equal(clone.id, 'elevenlabs');
      } finally { hooks.deregister(); }
    `;
    await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', source], {
      timeout: 25_000, windowsHide: true, maxBuffer: 65_536,
    });
  });

  it('cancels one pending subscriber without cancelling shared initialization', async () => {
    const pending = deferredClient();
    const loader = new ControlledClientLoader(pending.promise);
    const controller = new AbortController();
    const first = loader.getClient(controller.signal);
    const second = loader.getClient();
    assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
    const reason = new Error('Caller cancelled');
    controller.abort(reason);
    await assert.rejects(first, error => error === reason);
    const client = Object.create(null) as ElevenLabsClient;
    pending.resolve(client);
    assert.equal(await second, client);
    assert.equal(await loader.getClient(), client);
    assert.equal(loader.creations, 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });

  it('removes listeners after initialization succeeds or fails and preserves failure identity', async () => {
    const pending = deferredClient();
    const loader = new ControlledClientLoader(pending.promise);
    const controller = new AbortController();
    const first = loader.getClient(controller.signal);
    const second = loader.getClient();
    const failure = new Error('SDK initialization failed');
    pending.reject(failure);
    await Promise.all([first, second, loader.getClient()].map(result => assert.rejects(result, error => error === failure)));
    assert.equal(loader.creations, 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);

    const successful = new ControlledClientLoader(Promise.resolve(Object.create(null) as ElevenLabsClient));
    const active = new AbortController();
    await successful.getClient(active.signal);
    assert.equal(getEventListeners(active.signal, 'abort').length, 0);
  });

  it('rejects a pre-aborted caller without initializing the SDK', async () => {
    const loader = new ControlledClientLoader(deferredClient().promise);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(loader.getClient(controller.signal), error => error === controller.signal.reason);
    assert.equal(loader.creations, 0);
  });

  it('handles a shared failure after another subscriber has cancelled', async () => {
    const pending = deferredClient();
    const loader = new ControlledClientLoader(pending.promise);
    const controller = new AbortController();
    const cancelled = loader.getClient(controller.signal);
    const remaining = loader.getClient();
    controller.abort();
    await assert.rejects(cancelled, error => error === controller.signal.reason);
    const failure = new Error('Initialization failed after cancellation');
    const rejected = assert.rejects(remaining, error => error === failure);
    pending.reject(failure);
    await rejected;
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  it('uses the installed public SDK against an owned loopback subscription endpoint', async function () {
    this.timeout(120_000);
    const requests: { path?: string; key?: string }[] = [];
    const server = createHttpServer((request, response) => {
      requests.push({ path: request.url, key: request.headers['xi-api-key'] as string });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        tier: 'fixture', character_count: 7, character_limit: 100, max_credit_limit_extension: 0,
        can_extend_character_limit: false, allowed_to_extend_character_limit: false,
        voice_slots_used: 0, professional_voice_slots_used: 0, professional_voice_slots_used_in_workspace: 0,
        voice_limit: 2, voice_add_edit_counter: 0, professional_voice_limit: 0, can_extend_voice_limit: false,
        can_use_instant_voice_cloning: true, can_use_professional_voice_cloning: false,
        current_overage: { amount: '0', currency: 'usd' }, status: 'active', open_invoices: [], has_open_invoices: false,
      }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const fetch = globalThis.fetch;
    const loader = new ElevenLabsClientLoader({ environment: origin, apiKey: 'fixture-loopback-key',
      fetch: async (input, init) => {
        assert.equal(new URL(input instanceof Request ? input.url : String(input)).origin, origin);
        return fetch(input, init);
      } });
    try {
      const [first, second] = await Promise.all([loader.getClient(), loader.getClient()]);
      assert.equal(first, second);
      const subscription = await first.user.subscription.get({ maxRetries: 0, timeoutInSeconds: 5 });
      assert.equal(subscription.characterCount, 7);
      assert.equal(subscription.voiceLimit, 2);
      assert.deepEqual(requests, [{ path: '/v1/user/subscription', key: 'fixture-loopback-key' }]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
