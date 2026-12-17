import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';

import { AppError } from '../../../../shared/types/errorTypes.js';
import { META_VIDEO_REFERENCE_LIMITS as limits } from '../../../domain/models/videos/MetaVideoModels.js';
import type { MediaDto } from '../../dtos/media/responses/MediaDto.js';
import { MediaAppServiceImpl } from './MediaAppServiceImpl.js';
import { readMetaVideoReferences } from './readMetaVideoReferences.js';

describe('Muse video reference resolution', () => {
  const sandbox = sinon.createSandbox();
  const ref = (mediaId: string) => ({ mediaId, role: 'reference' as const });

  afterEach(() => sandbox.restore());

  function item(id: string, type: MediaDto['type'], fileSize = 2): MediaDto {
    const mimeType = type === 'image' ? 'image/png' : type === 'video' ? 'video/mp4' : 'audio/mp4';
    return { id, type, fileSize, mimeType, signedUrl: 'https://media.example/private' } as MediaDto;
  }

  function setup() {
    const media = sandbox.createStubInstance(MediaAppServiceImpl);
    media.downloadImage.resolves({ bytes: Buffer.from([1, 2]), mimeType: 'image/png', fileName: 'image.png' });
    media.inspectVideoReferenceClip.resolves({ duration: 4, bytes: Buffer.from([3, 4]) });
    return media;
  }

  it('loads owner-scoped originals with a shrinking budget and never forwards signed URLs', async () => {
    const media = setup();
    const signal = new AbortController().signal;
    media.getMedia.withArgs('frame', 'owner').resolves(item('frame', 'image'));
    media.getMedia.withArgs('song', 'owner').resolves(item('song', 'audio'));

    const references = [ref('frame'), ref('song')];
    const resolved = await readMetaVideoReferences(media, { references }, 'owner', signal);

    sinon.assert.calledOnceWithExactly(media.downloadImage, 'frame', 'owner', signal);
    sinon.assert.calledOnceWithExactly(
      media.inspectVideoReferenceClip, 'song', 'owner', limits.maxTotalBytes - 2, signal, true, limits.audioMimeTypes,
    );
    expect(resolved).to.deep.equal([
      { ...ref('frame'), bytes: Buffer.from([1, 2]), mimeType: 'image/png' },
      { ...ref('song'), bytes: Buffer.from([3, 4]), mimeType: 'audio/mp4' },
    ]);
  });

  it('stops at the first unauthorized reference and sanitizes the storage error', async () => {
    const media = setup();
    media.getMedia.rejects(new AppError(404, 'private owner and object key'));

    await rejects(readMetaVideoReferences(media, { references: [ref('foreign'), ref('next')] }, 'owner'), {
      code: 'video_reference_unavailable',
      status: 404,
      message: 'The saved video reference is unavailable or unsupported.',
    });

    sinon.assert.calledOnceWithExactly(media.getMedia, 'foreign', 'owner');
    sinon.assert.notCalled(media.downloadImage);
    sinon.assert.notCalled(media.inspectVideoReferenceClip);
  });

  it('checks cumulative size before reading the next original and rejects empty or oversized bytes', async () => {
    const media = setup();
    const limit = { code: 'video_reference_limit', status: 413 };
    media.getMedia.onFirstCall().resolves(item('frame', 'image'));
    media.getMedia.onSecondCall().resolves(item('song', 'audio', limits.maxTotalBytes - 1));

    await rejects(readMetaVideoReferences(media, { references: [ref('frame'), ref('song')] }, 'owner'), limit);
    sinon.assert.notCalled(media.inspectVideoReferenceClip);

    media.getMedia.resolves(item('song', 'audio'));
    for (const length of [0, limits.maxTotalBytes + 1]) {
      // Simulate a size mismatch without allocating a large clip in the test runner.
      media.inspectVideoReferenceClip.resolves({ duration: 4, bytes: { length } as Buffer });
      await rejects(readMetaVideoReferences(media, { references: [ref('song')] }, 'owner'), limit);
    }
  });

  for (const [type, maximum] of [
    ['image', limits.maxImages],
    ['audio', limits.maxAudio],
    ['video', limits.maxVideos],
  ] as const) {
    it('enforces the ' + type + ' count before reading the excess file', async () => {
      const media = setup();
      media.getMedia.callsFake(async id => item(id, type));
      const references = Array.from({ length: maximum + 1 }, (_, index) => ref(type + index));

      await rejects(readMetaVideoReferences(media, { references }, 'owner'), {
        code: 'invalid_video_options', status: 400,
      });
      expect(media.downloadImage.callCount + media.inspectVideoReferenceClip.callCount).to.equal(maximum);
    });
  }

  it('allows one additional previous video only for continuations', async () => {
    const media = setup();
    media.getMedia.callsFake(async id => item(id, 'video'));
    const references = Array.from({ length: limits.maxVideos + 1 }, (_, index) => ref('clip' + index));

    const resolved = await readMetaVideoReferences(media, { operation: 'extend', references }, 'owner');
    expect(resolved.map(entry => entry.mediaId)).to.deep.equal(references.map(entry => entry.mediaId));

    await rejects(readMetaVideoReferences(media, { operation: 'edit', references }, 'owner'), {
      code: 'invalid_video_options', status: 400,
    });
  });

  it('honors cancellation before reading any media', async () => {
    const media = setup();

    await rejects(readMetaVideoReferences(media, { references: [ref('video')] }, 'owner', AbortSignal.abort()), {
      code: 'video_cancelled', status: 499, uncertain: false,
    });
    sinon.assert.notCalled(media.getMedia);
  });
});
