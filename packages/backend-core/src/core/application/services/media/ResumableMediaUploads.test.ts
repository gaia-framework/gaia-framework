import { rejects } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { AppError } from '../../../../shared/types/errorTypes.js';
import {
  DEFAULT_AUDIO_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
  UPLOAD_PART_BYTES,
} from '../../../domain/models/media/VideoUpload.js';
import type { MediaDto } from '../../dtos/media/responses/MediaDto.js';
import { MediaAppServiceImpl } from './MediaAppServiceImpl.js';
import { ResumableMediaUploads } from './ResumableMediaUploads.js';

const owner = 'uploader';
const audio = Buffer.from('audio fixture');
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const manifest = { fileName: 'clip.wav', mimeType: 'audio/wav', size: audio.length, partHashes: [digest(audio)] };
const invalid = { statusCode: 400, code: 'invalid_upload_part' };
const missing = { statusCode: 404, code: 'upload_not_found' };
const incomplete = { statusCode: 409, code: 'upload_incomplete' };
const oversized = { statusCode: 413, code: 'media_upload_too_large' };

function savedMedia(type: 'audio' | 'video', input: { fileName: string; size: number }): MediaDto {
  const timestamp = '2026-01-01T00:00:00Z';
  return {
    id: 'owned-media',
    type,
    fileName: input.fileName,
    fileSize: input.size,
    mimeType: type === 'audio' ? 'audio/wav' : 'video/mp4',
    origin: 'uploaded',
    status: 'ready',
    signedUrl: '',
    signedUrlExpiresAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

describe('ResumableMediaUploads', () => {
  let sandbox: sinon.SinonSandbox;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let media: sinon.SinonStubbedInstance<MediaAppServiceImpl>;
  let root: string;
  let uploads: ResumableMediaUploads;
  let signal: AbortSignal;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    root = await mkdtemp(join(tmpdir(), 'gaia-resumable-test-'));
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('objectStorage.uploadStagingDirectory').returns(root);
    media = sandbox.createStubInstance(MediaAppServiceImpl);
    uploads = new ResumableMediaUploads(media, config);
    signal = new AbortController().signal;
  });

  afterEach(async () => {
    sandbox.restore();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const staged = (uploadId: string) => join(root, 'gaia-media-parts-v1', digest(owner), uploadId);

  it('rejects malformed or inconsistent manifests before writing any files', async () => {
    for (const changes of [
      { size: 0 }, { size: 0.5 }, { size: Number.MAX_SAFE_INTEGER + 1 },
      { fileName: '' }, { fileName: 'x'.repeat(513) }, { mimeType: 'image/png' },
      { partHashes: [] }, { partHashes: ['a'.repeat(63)] }, { partHashes: ['A'.repeat(64)] },
      { partHashes: [digest(audio), digest(audio)] }, { size: UPLOAD_PART_BYTES + 1 },
      { partHashes: Array(129).fill(digest(audio)) }, { owner: 'somebody-else' },
    ]) {
      await rejects(uploads.begin(owner, { ...manifest, ...changes }), invalid);
    }
    expect(await readdir(root)).to.deep.equal([]);
  });

  it('allows each supported audio container and applies independent audio and video limits', async () => {
    config.getOptionalNumber.withArgs('objectStorage.maxAudioUploadBytes').returns(audio.length);
    config.getOptionalNumber.withArgs('objectStorage.maxVideoUploadBytes').returns(audio.length + 1);

    for (const mimeType of ['audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/mpeg']) {
      const file = { ...manifest, mimeType };
      expect((await uploads.begin(owner, file)).missingParts).to.deep.equal([0]);
      await rejects(uploads.begin(owner, { ...file, size: audio.length + 1 }), oversized);
    }
    const video = { ...manifest, mimeType: 'video/mp4', size: audio.length + 1 };
    expect((await uploads.begin(owner, video)).missingParts).to.deep.equal([0]);
    await rejects(uploads.begin(owner, { ...video, size: video.size + 1 }), oversized);
  });

  it('accepts the default upper bounds without allocating the declared file size', async () => {
    for (const [mimeType, size] of [
      ['video/mp4', MAX_VIDEO_UPLOAD_BYTES],
      ['audio/wav', DEFAULT_AUDIO_UPLOAD_BYTES],
    ] as const) {
      const count = Math.ceil(size / UPLOAD_PART_BYTES);
      const file = { ...manifest, mimeType, size, partHashes: Array(count).fill(digest(audio)) };
      expect((await uploads.begin(owner, file)).missingParts).to.have.length(count);
      await rejects(uploads.begin(owner, { ...file, size: size + 1 }), oversized);
    }
  });

  it('refuses a mismatched size even with a matching hash, and never replaces a valid part with bad bytes', async () => {
    const shorter = audio.subarray(1);
    const bad = await uploads.begin(owner, { ...manifest, partHashes: [digest(shorter)] });
    await rejects(uploads.put(owner, bad.uploadId, 0, shorter), invalid);

    const { uploadId } = await uploads.begin(owner, manifest);
    for (const index of [-1, 0.5, 1]) {
      await rejects(uploads.put(owner, uploadId, index, audio), invalid);
    }
    await rejects(uploads.put(owner, uploadId, 0, Buffer.alloc(audio.length)), invalid);
    expect((await uploads.begin(owner, manifest)).missingParts).to.deep.equal([0]);
    await uploads.put(owner, uploadId, 0, audio);
    await uploads.put(owner, uploadId, 0, audio);
    await rejects(uploads.put(owner, uploadId, 0, Buffer.alloc(audio.length)), invalid);
    expect(await readFile(join(staged(uploadId), '0'))).to.deep.equal(audio);
  });

  it('keeps identical manifests and completed bytes private to their authenticated owner', async () => {
    const { uploadId } = await uploads.begin(owner, manifest);
    await uploads.put(owner, uploadId, 0, audio);
    await rejects(uploads.put('another', uploadId, 0, audio), missing);
    await rejects(uploads.complete('another', uploadId, signal), missing);
    await rejects(uploads.complete(owner, '../invalid', signal), missing);

    const other = await uploads.begin('another', manifest);
    expect(other.missingParts).to.deep.equal([0]);
    await rejects(uploads.complete('another', other.uploadId, signal), incomplete);
    expect((await uploads.begin(owner, manifest)).missingParts).to.deep.equal([]);
    sinon.assert.notCalled(media.uploadAudio);
  });

  it('resumes out of order across workers and saves the MP4 in manifest order exactly once', async () => {
    const first = Buffer.alloc(UPLOAD_PART_BYTES, 0x5a);
    const last = Buffer.from('partial final part');
    const video = {
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      size: first.length + last.length,
      partHashes: [digest(first), digest(last)],
    };
    const { uploadId } = await uploads.begin(owner, video);
    await uploads.put(owner, uploadId, 1, last);
    await rejects(uploads.complete(owner, uploadId, signal), incomplete);
    sinon.assert.notCalled(media.uploadVideo);

    const next = new ResumableMediaUploads(media, config);
    expect(await next.begin(owner, video)).to.deep.equal({ uploadId, missingParts: [0] });
    await next.put(owner, uploadId, 0, first);
    const receipt = savedMedia('video', video);
    media.uploadVideo.callsFake(async (user, input, abort) => {
      expect(user).to.equal(owner);
      expect(abort).to.equal(signal);
      expect(input).to.include({ fileName: video.fileName, size: video.size });
      expect(digest(await readFile(input.path))).to.equal(digest(Buffer.concat([first, last])));
      return receipt;
    });

    expect(await next.complete(owner, uploadId, signal)).to.equal(receipt);
    await rejects(stat(staged(uploadId)), { code: 'ENOENT' });
    await rejects(uploads.complete(owner, uploadId, signal), missing);
    sinon.assert.calledOnce(media.uploadVideo);
    sinon.assert.notCalled(media.uploadAudio);
  });

  it('removes corrupt staged bytes so the client can resend them', async () => {
    const { uploadId } = await uploads.begin(owner, manifest);
    await uploads.put(owner, uploadId, 0, audio);
    await writeFile(join(staged(uploadId), '0'), Buffer.alloc(audio.length));
    await rejects(uploads.complete(owner, uploadId, signal), incomplete);
    expect((await uploads.begin(owner, manifest)).missingParts).to.deep.equal([0]);
    sinon.assert.notCalled(media.uploadAudio);
  });

  it('retains verified parts on abort or failed storage, discarding each temporary assembly', async () => {
    const { uploadId } = await uploads.begin(owner, manifest);
    await uploads.put(owner, uploadId, 0, audio);
    const cancellation = new Error('Interrupted');
    await rejects(uploads.complete(owner, uploadId, AbortSignal.abort(cancellation)), cancellation);
    sinon.assert.notCalled(media.uploadAudio);

    media.uploadAudio.onFirstCall().rejects(new Error('Storage unavailable'));
    await rejects(uploads.complete(owner, uploadId, signal), /Storage unavailable/);
    expect((await readdir(staged(uploadId))).sort()).to.deep.equal(['0', 'manifest']);
    expect((await uploads.begin(owner, manifest)).missingParts).to.deep.equal([]);

    const receipt = savedMedia('audio', manifest);
    media.uploadAudio.onSecondCall().callsFake(async (user, input, abort) => {
      expect(user).to.equal(owner);
      expect(abort).to.equal(signal);
      expect(input).to.include({ mimeType: manifest.mimeType, fileName: manifest.fileName, size: audio.length });
      expect(await readFile(input.path)).to.deep.equal(audio);
      return receipt;
    });

    expect(await uploads.complete(owner, uploadId, signal)).to.equal(receipt);
    await rejects(stat(staged(uploadId)), { code: 'ENOENT' });
    sinon.assert.notCalled(media.uploadVideo);
  });

  it('excludes concurrent finalization on another API node, then removes the completed session', async () => {
    const another = new ResumableMediaUploads(media, config);
    const { uploadId } = await uploads.begin(owner, manifest);
    await uploads.put(owner, uploadId, 0, audio);
    const receipt = savedMedia('audio', manifest);

    let started!: () => void;
    let release!: () => void;
    const saving = new Promise<void>(resolve => { started = resolve; });
    const proceed = new Promise<void>(resolve => { release = resolve; });
    media.uploadAudio.onFirstCall().callsFake(async () => {
      started();
      await proceed;
      return receipt;
    });
    media.uploadAudio.onSecondCall().resolves(receipt);

    const first = uploads.complete(owner, uploadId, signal);
    try {
      await Promise.race([saving, first]);
      await rejects(another.complete(owner, uploadId, signal), (error: unknown) =>
        error instanceof AppError && [429, 404].includes(error.statusCode));
    } finally {
      release();
      expect(await first).to.equal(receipt);
    }

    sinon.assert.calledOnce(media.uploadAudio);
    await rejects(another.complete(owner, uploadId, signal), missing);
    expect((await another.begin(owner, manifest)).missingParts).to.deep.equal([0]);
  });

  it('drops invalid media after inspection rejects the size or format', async () => {
    for (const statusCode of [413, 415]) {
      const { uploadId } = await uploads.begin(owner, manifest);
      await uploads.put(owner, uploadId, 0, audio);
      media.uploadAudio.rejects(new AppError(statusCode, 'Invalid recording'));
      await rejects(uploads.complete(owner, uploadId, signal), { statusCode });
      await rejects(stat(staged(uploadId)), { code: 'ENOENT' });
    }
  });

  it('admits just one of two nodes competing for the last session slot', async () => {
    const another = new ResumableMediaUploads(media, config);
    for (let index = 0; index < 7; index++) {
      await uploads.begin(owner, { ...manifest, fileName: 'initial-' + index + '.wav' });
    }

    const results = await Promise.allSettled([
      uploads.begin(owner, { ...manifest, fileName: 'left.wav' }),
      another.begin(owner, { ...manifest, fileName: 'right.wav' }),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).to.have.length(1);
    const busy = results.find(result => result.status === 'rejected');
    expect(busy?.reason).to.be.instanceOf(AppError).with.property('statusCode', 429);
  });

  it('enforces the per-owner session cap, permits resumption at capacity and expires idle staging', async () => {
    const file = (index: number) => ({ ...manifest, fileName: 'clip-' + index + '.wav' });
    const expired = await uploads.begin(owner, file(0));
    for (let index = 1; index < 8; index++) await uploads.begin(owner, file(index));
    await rejects(uploads.begin(owner, file(8)), { statusCode: 429 });
    expect((await uploads.begin('another', file(8))).missingParts).to.deep.equal([0]);
    expect((await uploads.begin(owner, file(1))).missingParts).to.deep.equal([0]);

    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(staged(expired.uploadId), yesterday, yesterday);
    expect((await uploads.begin(owner, file(8))).missingParts).to.deep.equal([0]);
    await rejects(uploads.put(owner, expired.uploadId, 0, audio), missing);
    expect((await uploads.begin(owner, file(1))).missingParts).to.deep.equal([0]);
  });
});
