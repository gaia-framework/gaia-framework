import assert from 'node:assert/strict';

assert(process.send && process.env.HOST === '127.0.0.1' && process.env.GAIA_VIDEO_FIXTURE_PROCESS === 'true');
const fixturePath = process.env.GAIA_VIDEO_FIXTURE_PATH;

assert(fixturePath);

// This disposable process must fail closed before any vendor HTTP request.
const nativeFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Fixture forbids external HTTP');

  return nativeFetch(input, init);
};

// Node 24 strips the fixture's erasable types; production dependencies stay on one built graph.
console.error('Video fixture: loading synthetic provider');
const { syntheticVideoProvider, videoFixtureLLM }: typeof import('./VideoFixtureProvider.ts') =
  await import(new URL('./VideoFixtureProvider.ts', import.meta.url).href);

console.error('Video fixture: importing candidate backend');
const { createGaiaBackend }: typeof import('../../../../src/index.js') =
  await import(new URL('../../../../build/src/index.js', import.meta.url).href);
const { getActiveContainer }: typeof import('../../../../src/infrastructure/runtime/runtimeContext.js') =
  await import(new URL('../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
const { default: types }: typeof import('../../../../src/core/infrastructure/di/types.js') =
  await import(new URL('../../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);

import type { VideoGenerationProvider } from '../../../../src/core/domain/ports/ai/videos/VideoGenerationProvider.js';
import type { VideoGenerationProviderFactory } from '../../../../src/core/domain/factories/videos/VideoGenerationProviderFactory.js';

const backend = createGaiaBackend().addLLMProviderFactory(videoFixtureLLM(fixturePath));
const synthetic = syntheticVideoProvider(fixturePath);

console.error('Video fixture: preparing isolated backend');
await backend.prepare();
const container = getActiveContainer();

for (const provider of container.getAll<VideoGenerationProvider>(types.VideoGenerationProvider)) {
  provider.generateVideo = provider.id === 'google' ? synthetic.generateVideo
    : () => { return Promise.reject(new Error('Fixture forbids other video providers')); };
}

assert.equal(container.get<VideoGenerationProviderFactory>(types.VideoGenerationProviderFactory)
  .getService('google/gemini-omni-1.1-flash').generateVideo, synthetic.generateVideo);
backend.getApp().get('/api/v1/fixture/video-stats', (_request, response) => response.json(synthetic.statistics()));

console.error('Video fixture: starting isolated backend');
await backend.start();
process.send?.({ type: 'ready' });
process.on('message', message => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
    void backend.shutdown().then(() => process.exit(0));
  }
});
