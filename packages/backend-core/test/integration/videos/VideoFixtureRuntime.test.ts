import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { it } from 'mocha';
import { syntheticVideoProvider, videoFixtureLLM } from './support/VideoFixtureProvider.ts';

const { VideoGenerationFailure }: typeof import('../../../src/core/domain/models/videos/VideoGenerationRequest.js') =
  await import(new URL('../../../build/src/core/domain/models/videos/VideoGenerationRequest.js', import.meta.url).href);
const { LLMResponseIncompleteError }: typeof import('../../../src/core/domain/errors/LLMResponseIncompleteError.js') =
  await import(new URL('../../../build/src/core/domain/errors/LLMResponseIncompleteError.js', import.meta.url).href);

it('synthetic video rejection retains the compiled backend failure identity without executing generation', () => {
  const provider = syntheticVideoProvider('unused-video-fixture.mp4');

  assert.throws(() => provider.generateVideo({ model: 'unsupported-fixture-model', prompt: 'Synthetic fixture' }), error => {
    assert(error instanceof VideoGenerationFailure);
    assert.equal(error.code, 'integration_fixture_only');
    assert.equal(error.status, 400);

    return true;
  });
  assert.deepEqual(provider.statistics(), { active: 0, peak: 0, calls: 0, userCount: 0 });
});

it('synthetic video continuation fails with the compiled backend incomplete-response identity after its media event', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-video-runtime-'));
  const filePath = join(directory, 'payload.mp4');
  const payload = Buffer.from('Owned synthetic payload; no provider generation.');

  try {
    await writeFile(filePath, payload);

    const provider = await videoFixtureLLM(filePath).create({ toolCalls: {
        execute: () => assert.fail('The failure fixture must not execute tools'),
        resume: () => assert.fail('The failure fixture must not resume tools'),
      } });

    assert(provider.getResponseStream);

    const stream = provider.getResponseStream({ model: 'video-fixture/failure', userId: 'fixture-user', messages: [],
      toolExecutionContext: { userId: 'fixture-user', executionSession: {
        prepareRequest: async (_descriptor: unknown, items: unknown[]) => items,
      } as never },
    });
    const first = await stream.next();

    assert(!first.done);
    assert('toolInvocation' in first.value);
    assert.equal(first.value.type, 'message.tool_invocation.updated');
    assert.deepEqual(first.value.toolInvocation.displayResult, {
      value: { videos: [{ type: 'video', url: `data:video/mp4;base64,${payload.toString('base64')}` }] },
    });
    await assert.rejects(stream.next(), error => {
      assert(error instanceof LLMResponseIncompleteError);
      assert.equal(error.reason, 'fixture_video_continuation_failure');

      return true;
    });
    assert.equal((await stream.next()).done, true);
  } finally {
    await rm(filePath, { force: true });
    await rmdir(directory);
  }
});

it('the video fixture provider loads under native Node 24 without a TypeScript loader or vendor transport', async function () {
  this.timeout(15_000);

  const environment: NodeJS.ProcessEnv = {};

  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
    if (process.env[name]) environment[name] = process.env[name];
  }

  const script = `
    import assert from 'node:assert/strict';
    assert.equal(process.versions.node.split('.')[0], '24');
    assert(!process.execArgv.includes('--import'));
    globalThis.fetch = () => { throw new Error('Video runtime regression forbids vendor transport'); };
    const fixture = await import(process.argv[1]);
    assert.equal(typeof fixture.videoFixtureLLM, 'function');
    assert.deepEqual(fixture.syntheticVideoProvider('unused-video-fixture.mp4').statistics(),
      { active: 0, peak: 0, calls: 0, userCount: 0 });
    process.stdout.write('Native video fixture loaded');
  `;
  const result = await promisify(execFile)(process.execPath, [
    '--input-type=module', '--eval', script, new URL('./support/VideoFixtureProvider.ts', import.meta.url).href,
  ], { env: environment, encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024, windowsHide: true });

  assert.equal(result.stdout, 'Native video fixture loaded');
});
