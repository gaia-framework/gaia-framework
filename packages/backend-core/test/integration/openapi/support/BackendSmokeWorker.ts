import assert from 'node:assert/strict';
import express from 'express';
import { createRequire } from 'node:module';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';

process.stderr.write('[OpenAPI smoke] worker entered\n');
assert(process.send && process.env.HOST === '127.0.0.1' && process.env.GAIA_OPENAPI_FIXTURE === 'true');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Fixture forbids external HTTP');
  return nativeFetch(input, init);
};
process.stderr.write('[OpenAPI smoke] loading fixture provider\n');
const { videoFixtureLLM } = await import('../../videos/support/VideoFixtureProvider.ts');
process.stderr.write('[OpenAPI smoke] fixture provider loaded\n');
process.stderr.write('[OpenAPI smoke] loading compiled backend\n');
const importStartedAt = performance.now();
const { createGaiaBackend }: typeof import('../../../../src/index.js') = await import(
  new URL('../../../../build/src/index.js', import.meta.url).href
);
process.stderr.write(`[OpenAPI smoke] compiled backend loaded in ${Math.round(performance.now() - importStartedAt)}ms\n`);
process.send?.({ type: 'imported' });
assert(
  !Object.keys(createRequire(import.meta.url).cache).some((file) =>
    file.replaceAll('\\', '/').includes('/@elevenlabs/elevenlabs-js/'),
  ),
  'Importing the backend must not load the disabled ElevenLabs SDK',
);
const backend = createGaiaBackend().addLLMProviderFactory(videoFixtureLLM('unused-by-seed-model'));
const legacy = express.Router();
legacy.get('/fixture/legacy', (_req, res) => res.json({ legacy: true }));
backend.registerRouter(legacy);
const extension = express.Router();
extension.get('/', (_req, res) => res.json({ extension: true }));
const contract: HttpApiContract = {
  router: 'SmokeExtension',
  paths: {
    '/': {
      get: {
        operationId: 'getSmokeExtension',
        summary: 'Disposable integration extension',
        security: [],
        responses: {
          200: {
            description: 'Extension response',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { extension: { type: 'boolean', const: true } },
                  required: ['extension'],
                },
                example: { extension: true },
              },
            },
          },
        },
      },
    },
  },
};
backend.registerRouter('/fixture/extension', extension, { openapi: contract });
process.stderr.write('[OpenAPI smoke] starting backend\n');
await backend.start();
process.stderr.write('[OpenAPI smoke] backend listening\n');
process.send?.({ type: 'ready' });
process.on('message', (message) => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
    void backend.shutdown().then(() => process.exit(0));
  }
});
