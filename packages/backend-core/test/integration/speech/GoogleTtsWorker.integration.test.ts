import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { googleTtsRequest } from '../../../src/core/infrastructure/ai/speech/tts/google/GoogleTtsProtocol.js';
import { waveFixture } from '../../fixtures/speech/SpeechAudioFixture.ts';

describe('Compiled Google speech worker isolation', () => {
  for (const status of [200, 429]) {
    it(`starts without application metadata and makes one SDK request for HTTP ${status}`, async () => {
      const audio = waveFixture();
      const request = googleTtsRequest('Synthetic worker fixture', 'Kore', undefined, 'calm');
      const entry = new URL(
        '../../../build/src/core/infrastructure/ai/speech/tts/google/GoogleTtsWorker.js',
        import.meta.url,
      ).href;
      const worker = new Worker(
        `
        const { workerData, parentPort } = require('node:worker_threads');
        const assert = require('node:assert/strict');
        assert.equal(Reflect.getMetadata, undefined);
        globalThis.fetch = async (input, init) => {
          const body = input instanceof Request ? await input.json() : JSON.parse(init.body);
          assert.deepEqual(body, workerData.request);
          parentPort.postMessage({ requestObserved: true });
          return Response.json(workerData.response, { status: workerData.status });
        };
        import(workerData.entry).catch(error => { throw error; });
      `,
        {
          eval: true,
          workerData: {
            entry,
            request,
            connection: { kind: 'developer', apiKey: 'fixture-never-sent' },
            status,
            response:
              status === 200
                ? {
                    status: 'completed',
                    model: request.model,
                    steps: [
                      {
                        type: 'model_output',
                        content: [
                          { type: 'audio', mime_type: 'audio/wav', data: audio.toString('base64') },
                        ],
                      },
                    ],
                  }
                : { error: { code: 429, message: 'Synthetic quota failure' } },
          },
        },
      );
      let calls = 0;

      try {
        const result = await new Promise<{ category?: string; audio?: Uint8Array }>(
          (resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error('Speech worker deadline exceeded')),
              10_000,
            );
            worker.on('message', (value) => {
              if (value.requestObserved) calls++;
              else {
                clearTimeout(timer);
                resolve(value);
              }
            });
            worker.once('error', (error) => {
              clearTimeout(timer);
              reject(error);
            });
            worker.once('exit', () => {
              clearTimeout(timer);
              reject(new Error('Worker exited before response'));
            });
          },
        );

        assert.equal(calls, 1, 'Creation must never retry');
        if (status === 200) {
          assert.equal(result.category, undefined);
          assert(result.audio);
          assert.deepEqual(Buffer.from(result.audio), audio);
        } else {
          assert.equal(result.category, 'quota');
          assert.equal(result.audio, undefined);
        }
      } finally {
        await worker.terminate();
      }
    });
  }
});
