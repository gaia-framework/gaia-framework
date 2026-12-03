import { expect } from 'chai';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rejects } from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import sinon from 'sinon';
import {
  ensureOmniValidationReady,
  validateOmniBytes,
  validateOmniMetadata,
} from './OmniVideoOutput.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';

describe('Omni MP4 integrity', () => {
  let fixtureBytes: Buffer;

  before(async function () {
    this.timeout(30_000);
    fixtureBytes = await createMp4Fixture();
  });

  it('preflights the native executable and reports a missing probe as not executed', async () => {
    await ensureOmniValidationReady();

    await rejects(
      ensureOmniValidationReady(undefined, join(tmpdir(), randomUUID(), 'missing-ffprobe')),
      {
        code: 'video_validation_unavailable',
        status: 503,
        uncertain: false,
        message: 'Video validation requires an available ffprobe executable on this server.',
      },
    );
  });

  it('preserves cancellation before the readiness check without invoking an executable', async () => {
    const cancellation = new AbortController();
    cancellation.abort();

    await rejects(ensureOmniValidationReady(cancellation.signal, 'missing-ffprobe'), {
      code: 'video_cancelled',
      uncertain: false,
    });
  });

  it('normalizes temporary-directory setup failure as an uncertain completed generation', async () => {
    const files = {
      mkdtemp: sinon.stub().rejects(new Error('Private filesystem diagnostics')),
      writeFile: sinon.stub().resolves(),
      rm: sinon.stub().resolves(),
    };

    await rejects(validateOmniBytes(fixtureBytes, { prompt: 'A marble' }, files), {
      name: 'VideoGenerationFailure',
      code: 'video_validation_unavailable',
      uncertain: true,
    });
    expect(files.writeFile.called).to.equal(false);
    expect(files.rm.called).to.equal(false);
  });

  it('normalizes cleanup failure after successful validation without leaking diagnostics', async () => {
    await rejects(validateOmniBytes(fixtureBytes, { prompt: 'A marble' }, failingCleanup()), {
      name: 'VideoGenerationFailure',
      code: 'video_validation_unavailable',
      uncertain: true,
      message:
        'Video generation completed but local validation is unavailable; do not repeat generation automatically.',
    });
  });

  for (const code of ['ENOSPC', 'EACCES', 'EROFS']) {
    it(`classifies ${code} staging failure as local validation unavailability`, async () => {
      const files = {
        mkdtemp,
        writeFile: sinon.stub().rejects(Object.assign(new Error('Private disk detail'), { code })),
        rm,
      };

      await rejects(validateOmniBytes(fixtureBytes, { prompt: 'Synthetic fixture' }, files), {
        code: 'video_validation_unavailable',
        status: 503,
        uncertain: true,
        message:
          'Video generation completed but local validation is unavailable; do not repeat generation automatically.',
      });
      expect(files.writeFile.calledOnce).to.equal(true);
    });
  }

  it('preserves an existing classified validation failure when cleanup also fails', async () => {
    await rejects(
      validateOmniBytes(fixtureBytes, { prompt: 'A marble', resolution: '360p' }, failingCleanup()),
      {
        name: 'VideoGenerationFailure',
        code: 'video_invalid_output',
        uncertain: true,
        message: 'The video provider returned invalid MP4 output.',
      },
    );
  });

  it('checks all four resolutions, orientation, frame rate, duration and nonempty video packets', () => {
    for (const [resolution, width, height] of [
      ['360p', 640, 360],
      ['720p', 1280, 720],
      ['1080p', 1920, 1080],
      ['4k', 3840, 2160],
    ] as const) {
      const video = {
        codec_type: 'video',
        width,
        height,
        avg_frame_rate: '24/1',
        duration: '3',
        nb_read_packets: '72',
      };

      expect(() =>
        validateOmniMetadata({ streams: [video] }, { prompt: 'A marble', resolution }),
      ).not.to.throw();
      expect(() =>
        validateOmniMetadata(
          { streams: [{ ...video, width: height, height: width }] },
          { prompt: 'A marble', resolution, aspectRatio: '9:16' },
        ),
      ).not.to.throw();

      for (const bad of [
        { ...video, nb_read_packets: '0' },
        { ...video, nb_read_packets: 'invalid' },
        { ...video, nb_read_packets: undefined },
        { ...video, duration: '20' },
        { ...video, avg_frame_rate: '0/0' },
        { ...video, width: 10 },
      ]) {
        expect(() =>
          validateOmniMetadata({ streams: [bad] }, { prompt: 'A marble', resolution }),
        ).to.throw(VideoGenerationFailure, 'invalid MP4 output');
      }
    }
  });

  it('validates actual MP4 bytes including an audio stream without rewriting them', async function () {
    this.timeout(30000);
    const original = Buffer.from(fixtureBytes);

    await validateOmniBytes(fixtureBytes, { prompt: 'A marble', resolution: '720p' });

    expect(fixtureBytes.equals(original)).to.equal(true);
    await rejects(validateOmniBytes(fixtureBytes.subarray(0, 128), { prompt: 'A marble' }), {
      name: 'VideoGenerationFailure',
      code: 'video_invalid_output',
      uncertain: true,
    });
  });
});

function failingCleanup() {
  return {
    mkdtemp,
    writeFile,
    rm: async (...args: Parameters<typeof rm>) => {
      await rm(...args);

      // Remove the real synthetic fixture, then simulate failure without leaving private files.
      throw new Error('Private cleanup diagnostics');
    },
  };
}

async function createMp4Fixture(): Promise<Buffer> {
  const { stdout } = await promisify(execFile)(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:s=1280x720:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      '3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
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
