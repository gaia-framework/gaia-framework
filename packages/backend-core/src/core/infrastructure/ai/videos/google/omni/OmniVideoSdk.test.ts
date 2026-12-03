import { expect } from 'chai';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { buildOmniRequest } from './OmniVideoProtocol.js';

describe('Installed Interactions SDK wire contract', () => {
  for (const [size, maximumBytes] of [
    [3, 3],
    [7 * 1024 * 1024, 7 * 1024 * 1024],
    [4, 3],
  ]) {
    it(`enforces the worker's ${maximumBytes}-byte storage ceiling for ${size} returned bytes`, async function () {
      this.timeout(10_000);

      const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
      const workerUrl = new URL('./OmniVideoWorker.' + extension, import.meta.url).href;
      const source = [
        "import { parentPort, workerData } from 'node:worker_threads';",
        'globalThis.fetch = async () => {',
        '  parentPort.postMessage({ fixtureRequest: true });',
        "  return Response.json({ status: 'completed', model: 'gemini-omni-1.1-flash',",
        "    output_video: { mime_type: 'video/mp4', data: Buffer.alloc(workerData.size, 1).toString('base64') } });",
        '};',
        'await import(workerData.workerUrl);',
      ].join('\n');
      const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
        workerData: {
          workerUrl,
          size,
          maximumBytes,
          apiKey: 'fixture-key',
          params: { prompt: 'Synthetic marble' },
        },
        execArgv: ['--import', 'tsx'],
      });
      let calls = 0;

      try {
        const result = await new Promise<{
          bytes?: Uint8Array;
          failure?: { code: string; uncertain: boolean };
        }>((resolve, reject) => {
          worker.on('message', (result) => {
            if (result.fixtureRequest) {
              calls++;
            } else if (result.bytes || result.failure) {
              resolve(result);
            } else {
              reject(new Error('Fixture worker returned invalid output'));
            }
          });
          worker.once('error', reject);
          worker.once('exit', () => reject(new Error('Fixture worker exited before completion')));
        });

        if (size > maximumBytes) {
          expect(result.failure).to.include({ code: 'video_invalid_output', uncertain: true });
          expect(result.bytes).to.be.undefined;
        } else {
          expect(result.bytes).to.have.lengthOf(size);
          expect(result.bytes!.every((byte) => byte === 1)).to.equal(true);
        }
        expect(calls).to.equal(1);
      } finally {
        await worker.terminate();
      }
    });
  }

  it('keeps provider error envelopes at the smaller JSON ceiling with no retry', async function () {
    this.timeout(10_000);
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const workerUrl = new URL('./OmniVideoWorker.' + extension, import.meta.url).href;
    const source = [
      "import { parentPort, workerData } from 'node:worker_threads';",
      'globalThis.fetch = async () => {',
      '  parentPort.postMessage({ fixtureRequest: true });',
      "  return Response.json({ error: { message: 'Private response' } },",
      "    { status: 403, headers: { 'Content-Length': String(8 * 1024 * 1024 + 1) } });",
      '};',
      'await import(workerData.workerUrl);',
    ].join('\n');
    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
      workerData: { workerUrl, apiKey: 'fixture-key', params: { prompt: 'Synthetic marble' } },
      execArgv: ['--import', 'tsx'],
    });
    let calls = 0;

    try {
      const failure = await new Promise<{ code: string; uncertain: boolean }>((resolve, reject) => {
        worker.on('message', (result) => {
          if (result.fixtureRequest) {
            calls++;
          } else if (result.failure) {
            resolve(result.failure);
          } else {
            reject(new Error('Expected bounded-response failure'));
          }
        });
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('Fixture worker exited before completion')));
      });

      expect(failure).to.include({ code: 'video_invalid_output', uncertain: true });
      expect(calls).to.equal(1);
    } finally {
      await worker.terminate();
    }
  });

  for (const status of [400, 429, 503]) {
    it(`serializes once without retrying HTTP ${status}`, async () => {
      const payload = buildOmniRequest({
        prompt: 'Synthetic marble',
        aspectRatio: '9:16',
        resolution: '360p',
      });
      const sdk = pathToFileURL(createRequire(import.meta.url).resolve('@google/genai')).href;
      const code = `import { parentPort } from 'node:worker_threads';
      import { GoogleGenAI } from ${JSON.stringify(sdk)};
      let calls = 0;
      globalThis.fetch = async (url, options) => {
        calls++;
        const request = new Request(url, options);
        parentPort.postMessage({ url: request.url, payload: JSON.parse(await request.text()) });
        return Response.json({ error: { code: ${status}, message: 'fixture rejected', status: 'FIXTURE_ERROR' } }, { status: ${status} });
      };
      const ai = new GoogleGenAI({ apiKey: 'fixture-key', httpOptions: { retryOptions: { attempts: 1 } } });
      try {
        await ai.interactions.create(${JSON.stringify(payload)}, { maxRetries: 0 });
      } catch {
        // A rejected fixture response must not trigger another creation attempt.
      }
      parentPort.postMessage({ calls });`;
      const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`));
      const messages: Array<{ url?: string; payload?: unknown; calls?: number }> = [];

      try {
        await new Promise<void>((resolve, reject) => {
          worker.on('message', (value) => messages.push(value));
          worker.once('error', reject);
          worker.once('exit', (code) =>
            code === 0 ? resolve() : reject(new Error('Fixture worker failed')),
          );
        });

        expect(messages[0].url).to.equal(
          'https://generativelanguage.googleapis.com/v1beta/interactions',
        );
        expect(messages[0].payload).to.deep.equal(payload);
        expect(messages.at(-1)).to.deep.equal({ calls: 1 });
      } finally {
        await worker.terminate();
      }
    });
  }
});
