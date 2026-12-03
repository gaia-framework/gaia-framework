import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { VoiceMessageClipExtractor, readMonoVoiceWav, wavHeader } from './VoiceMessageClipExtractor.js';
import { VoiceSpoolBudget } from './VoiceSpoolBudget.js';
import { KnexVoiceSessionRepository } from '../../../persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MediaRepositoryImpl } from '../../../persistence/repositories/media/MediaRepositoryImpl.js';
import { ObjectStorageServiceAdapter } from '../../storage/ObjectStorageServiceAdapter.js';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { Media } from '../../../../domain/models/media/Media.js';

describe('Voice clip archive metadata batching', () => {
  const sandbox = sinon.createSandbox();
  let root: string;

  beforeEach(async () => { root = await fs.mkdtemp(path.join(tmpdir(), 'gaia-clip-batch-')); });
  afterEach(async () => {
    sandbox.restore();
    await fs.rmdir(root);
  });

  function fixture() {
    const session = { sessionId: 'session', userId: 'owner', conversationId: 'conversation', epoch: 1 } as VoiceSessionRecord;
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const media = sandbox.createStubInstance(MediaRepositoryImpl);
    const storage = sandbox.createStubInstance(ObjectStorageServiceAdapter);
    const content = sandbox.createStubInstance(DefaultContentMediaService);
    const spool = new VoiceSpoolBudget(root, 10000);
    const release = sandbox.spy(spool, 'release');
    const clip: VoiceMessageClip = {
      id: 'clip', sessionId: 'session', epoch: 1, entryId: 'entry', revision: 1,
      status: 'available', startSample: 0, endSample: 200, gaps: [],
      sources: [0, 1].map(index => ({
        sourceId: `source-${index}`, segmentId: `segment-${index}`,
        startSample: index * 100, endSample: (index + 1) * 100, offsetSamples: 0
      }))
    };
    sessions.recordings.resolves([0, 1].map(index => ({
      id: `segment-${index}`, sessionId: 'session', epoch: 1, index,
      kind: 'assistant', status: 'available', startMs: 0, endMs: 10,
      mediaId: `media-${index}`, sampleRate: 24000, channels: 1,
      timing: 'provider_timestamp', outputProvenance: 'generated', gaps: []
    })));
    const metadata = [0, 1].map(index => ({
      id: `media-${index}`, userId: 'owner', status: 'ready', bucket: 'private', key: `media-${index}`
    } as Media));
    media.findByIdsForUser.resolves(metadata.slice().reverse());
    let active = 0;
    let peak = 0;
    storage.getObject.callsFake(async location => {
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      return Buffer.concat([wavHeader(200), Buffer.alloc(200, location.key === 'media-0' ? 1 : 2)]);
    });
    content.storeBinaryMedia.resolves({ type: 'audio', mediaId: 'saved-clip' });
    return {
      session, clip, sessions, media, metadata, storage, content, release, peak: () => peak,
      extractor: new VoiceMessageClipExtractor(sessions, media, storage, content, spool)
    };
  }

  it('uses one owned metadata lookup and preserves exact bytes with serial audio reads', async () => {
    const f = fixture();
    const result = await f.extractor.extract(f.session, f.clip, new AbortController().signal);
    sinon.assert.calledOnceWithExactly(f.media.findByIdsForUser, ['media-0', 'media-1'], 'owner');
    sinon.assert.notCalled(f.media.findByIdForUser);
    assert.equal(f.peak(), 1);
    assert.equal(result.mediaId, 'saved-clip');
    assert.deepEqual(readMonoVoiceWav(Buffer.from(f.content.storeBinaryMedia.firstCall.args[0].data)),
      Buffer.concat([Buffer.alloc(200, 1), Buffer.alloc(200, 2)]));
    sinon.assert.calledOnceWithExactly(f.release, 444);
    assert.deepEqual(await fs.readdir(root), []);
  });

  for (const state of ['missing', 'deletion_pending'] as const) {
    it(`rejects ${state} archive metadata without publishing or leaking spool files`, async () => {
      const f = fixture();
      f.media.findByIdsForUser.resolves(state === 'missing' ? [] : f.metadata.map(item => ({ ...item, status: state })));
      await assert.rejects(f.extractor.extract(f.session, f.clip, new AbortController().signal), /media is unavailable/);
      sinon.assert.notCalled(f.storage.getObject);
      sinon.assert.notCalled(f.content.storeBinaryMedia);
      sinon.assert.calledOnce(f.release);
      assert.deepEqual(await fs.readdir(root), []);
    });
  }

  it('honors cancellation after the metadata read before downloading audio', async () => {
    const f = fixture();
    const controller = new AbortController();
    f.media.findByIdsForUser.callsFake(async () => {
      controller.abort(new Error('call stopped'));
      return f.metadata;
    });
    await assert.rejects(f.extractor.extract(f.session, f.clip, controller.signal), /call stopped/);
    sinon.assert.notCalled(f.storage.getObject);
    sinon.assert.notCalled(f.content.storeBinaryMedia);
    sinon.assert.calledOnce(f.release);
    assert.deepEqual(await fs.readdir(root), []);
  });
});
