import { expect } from 'chai';
import sinon from 'sinon';
import { rejects } from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OmniVideoAdapter } from './OmniVideoAdapter.js';
import { validateOmniBytes } from './OmniVideoOutput.js';
import {
  OMNI_VIDEO_DEADLINE_MS,
  VideoGenerationFailure,
} from '../../../../../domain/models/videos/VideoGenerationRequest.js';

async function failure(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;

    return undefined;
  } catch (error) {
    return error;
  }
}

async function createVideoFixture(): Promise<Buffer> {
  const { stdout } = await promisify(execFile)(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:s=1280x720:r=24',
      '-t',
      '3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      'frag_keyframe+empty_moov',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 1024 * 1024, windowsHide: true },
  );

  return stdout;
}

describe('Omni video execution boundaries', () => {
  const developer = { kind: 'developer', apiKey: 'key' } as const;
  it('rejects invalid storage configuration before readiness or paid execution', async () => {
    const executor = sinon.stub().resolves(new Uint8Array());
    const readiness = sinon.stub().resolves();
    const adapter = new OmniVideoAdapter(executor, readiness, () => 0);

    await rejects(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }), {
      code: 'video_not_configured',
      status: 503,
      uncertain: false,
    });
    expect(readiness.called).to.equal(false);
    expect(executor.called).to.equal(false);
  });

  it('passes the configured ceiling to execution and rejects larger original bytes', async () => {
    const executor = sinon.stub().resolves(new Uint8Array(1025));
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves(), () => 1024);

    await rejects(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }), {
      code: 'video_invalid_output',
      uncertain: true,
    });
    expect(executor.calledOnce).to.equal(true);
    expect(executor.firstCall.args[4]).to.equal(1024);
  });

  it('keeps the execution deadline bounded at ten minutes', () => {
    expect(OMNI_VIDEO_DEADLINE_MS).to.equal(10 * 60 * 1000);
  });

  it('preserves provider rejection without retrying creation', async () => {
    const expected = new VideoGenerationFailure('video_access_denied', 403, 'Unavailable');
    const executor = sinon.stub().rejects(expected);
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());

    expect(await failure(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }))).to.equal(
      expected,
    );
    expect(executor.calledOnce).to.equal(true);
  });

  it('rejects unavailable validation before provider creation', async () => {
    const expected = new VideoGenerationFailure('video_validation_unavailable', 503, 'Unavailable');
    const executor = sinon.stub().resolves(new Uint8Array());
    const readiness = sinon.stub().rejects(expected);
    const adapter = new OmniVideoAdapter(executor, readiness);

    expect(await failure(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }))).to.equal(
      expected,
    );
    expect(expected.uncertain).to.equal(false);
    expect(executor.called).to.equal(false);
  });

  it('preserves validated large MP4 bytes so callers can persist originals', async function () {
    this.timeout(30_000);
    const original = await createVideoFixture();
    // A standards-compliant free box makes a real fixture larger than the old inline ceiling.
    const padding = Buffer.alloc(7 * 1024 * 1024 - original.length);
    padding.writeUInt32BE(padding.length);
    padding.write('free', 4, 'ascii');
    const bytes = Buffer.concat([original, padding]);
    const adapter = new OmniVideoAdapter(async () => bytes);

    expect(await adapter.generate(developer, { prompt: 'A marble', userId: 'one' })).to.equal(bytes);
  });

  it('reports known cancellation during readiness without contacting the provider', async () => {
    const cancellation = new AbortController();
    const readiness = sinon.stub().callsFake(async () => cancellation.abort());
    const executor = sinon.stub().rejects(new Error('Must not execute'));
    const adapter = new OmniVideoAdapter(executor, readiness);

    await rejects(
      adapter.generate(developer, {
        prompt: 'A marble',
        userId: 'one',
        abortSignal: cancellation.signal,
      }),
      { code: 'video_cancelled', uncertain: false },
    );
    expect(executor.called).to.equal(false);
  });

  it('reports uncertain cancellation after creation starts without replaying it', async () => {
    const cancellation = new AbortController();
    const executor = sinon.stub().callsFake(async () => {
      cancellation.abort();

      throw new Error('Provider outcome unknown');
    });
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());

    await rejects(
      adapter.generate(developer, {
        prompt: 'A marble',
        userId: 'one',
        abortSignal: cancellation.signal,
      }),
      { code: 'video_cancelled', uncertain: true },
    );
    expect(executor.calledOnce).to.equal(true);
  });

  it('preserves an uncertain provider outcome without retrying', async () => {
    const expected = new VideoGenerationFailure('video_timeout', 504, 'Uncertain', true);
    const executor = sinon.stub().rejects(expected);
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());

    expect(await failure(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }))).to.equal(
      expected,
    );
    expect(executor.calledOnce).to.equal(true);
  });

  it('rejects absent authentication/configuration and already-cancelled calls before execution', async () => {
    const executor = sinon.stub().resolves(new Uint8Array());
    const readiness = sinon.stub().resolves();
    const adapter = new OmniVideoAdapter(executor, readiness);

    await rejects(adapter.generate(developer, { prompt: 'A marble' }), { code: 'video_auth_required' });
    await rejects(adapter.generate({ kind: 'developer', apiKey: '' }, { prompt: 'A marble', userId: 'one' }), {
      code: 'video_not_configured',
    });

    const cancellation = new AbortController();
    cancellation.abort();

    await rejects(
      adapter.generate(developer, {
        prompt: 'A marble',
        userId: 'one',
        abortSignal: cancellation.signal,
      }),
      { code: 'video_cancelled', uncertain: false },
    );
    expect(executor.called).to.equal(false);
    expect(readiness.called).to.equal(false);
  });

  it('allows concurrent requests by the same user and more than two globally', async function () {
    this.timeout(30_000);
    const bytes = await createVideoFixture();
    const complete: Array<() => void> = [];
    const executor = sinon
      .stub()
      .callsFake(() => new Promise<Uint8Array>((resolve) => complete.push(() => resolve(bytes))));
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());
    const requests = ['one', 'one', 'one', 'two'].map((userId) =>
      adapter.generate(developer, { prompt: 'A marble', userId }),
    );

    // Every request enters its executor before any completes; there is no admission queue.
    await Promise.resolve();
    const entered = executor.callCount;
    complete.forEach((finish) => finish());
    const results = await Promise.all(requests);

    expect(entered).to.equal(4);
    expect(results).to.have.lengthOf(4);
    results.forEach((result) => expect(result).to.equal(bytes));
  });

  it('keeps cancellation isolated from other simultaneous same-user requests', async function () {
    this.timeout(30_000);
    const bytes = await createVideoFixture();
    const cancellation = new AbortController();
    const complete: Array<() => void> = [];
    const executor = sinon
      .stub()
      .callsFake(() => new Promise<Uint8Array>((resolve) => complete.push(() => resolve(bytes))));
    const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());
    const cancelled = failure(
      adapter.generate(developer, {
        prompt: 'A marble',
        userId: 'one',
        abortSignal: cancellation.signal,
      }),
    );
    const other = adapter.generate(developer, { prompt: 'A marble', userId: 'one' });

    await Promise.resolve();
    cancellation.abort();
    complete.forEach((finish) => finish());

    expect(await cancelled).to.include({ code: 'video_cancelled', uncertain: true });
    expect(await other).to.equal(bytes);
    expect(executor.calledTwice).to.equal(true);
  });

  it('rejects empty and non-MP4 provider bytes before persistence', async () => {
    for (const bytes of [new Uint8Array(), new Uint8Array([1, 2, 3]), Buffer.from('not video')]) {
      const executor = sinon.stub().resolves(bytes);
      const adapter = new OmniVideoAdapter(executor, sinon.stub().resolves());

      await rejects(adapter.generate(developer, { prompt: 'A marble', userId: 'one' }), {
        code: 'video_invalid_output',
      });
      expect(executor.calledOnce).to.equal(true);
      await rejects(validateOmniBytes(bytes, { prompt: 'A marble' }), {
        code: 'video_invalid_output',
      });
    }
  });
});
