import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { GaiaVoiceRecordingService } from './GaiaVoiceRecordingService.js';
import { ConfigService } from '@gaia-framework/config';
import { DefaultContentMediaService } from '../../../../application/services/media/DefaultContentMediaService.js';
import { KnexVoiceSessionRepository } from '../../../persistence/repositories/voice/KnexVoiceSessionRepository.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';

describe('Voice recording deletion recovery', () => {
  it('advances bounded recovery scans beyond malformed directories instead of starving later recoverable records', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gaia-voice-recovery-cursor-'));

    const sandbox = sinon.createSandbox();
    const names = Array.from({ length: 1_001 }, (_, index) => `segment-${String(index).padStart(4, '0')}`);

    try {
      for (const name of names)
        await fs.mkdir(path.join(root, name));

      const last = path.join(root, names[1_000]);

      await fs.writeFile(
        path.join(last, 'manifest.json'),
        JSON.stringify({
          session: {
            sessionId: 'deleted',
            userId: 'owner',
            epoch: 1,
            generation: 1
          },
          segment: {
            sessionId: 'deleted',
            id: 'recording',
            epoch: 1,
            channels: 1
          },
        })
      );

      const config = sandbox.createStubInstance(ConfigService);

      config.getOptionalString.withArgs('ai.speech.live.recordingSpoolDirectory').returns(root);
      const media = sandbox.createStubInstance(DefaultContentMediaService);
      const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);

      sessions.find.resolves(undefined);
      sessions.wasDeleted.resolves(true);
      const service = new GaiaVoiceRecordingService(config, media, sessions);

      assert.deepEqual(await service.recover(Date.now()), { recovered: 0, failed: 1_000 });
      assert.deepEqual(await service.recover(Date.now()), { recovered: 1, failed: 0 });
      await assert.rejects(fs.stat(last), { code: 'ENOENT' });
      assert.deepEqual(await service.recover(Date.now()), { recovered: 0, failed: 1_000 });

      sinon.assert.notCalled(media.storeBinaryMedia);
    } finally {
      sandbox.restore();

      for (const name of names) {
        await fs.rm(path.join(root, name, 'manifest.json'), { force: true });
        await fs.rmdir(path.join(root, name)).catch(error => {
          if (error.code !== 'ENOENT')
            throw error;
        });
      }

      await fs.rmdir(root);
    }
  }).timeout(10_000); // Includes setup and cleanup of 1,001 real filesystem directories.

  it('does not recover over an active finalizer after End Call releases the session lease', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gaia-voice-active-finalizer-'));

    const sandbox = sinon.createSandbox();
    let finish!: () => void;
    let entered!: () => void;
    const uploaded = new Promise<void>(resolve => {
      entered = resolve;
    });
    let closing: Promise<void> | undefined;

    try {
      const config = sandbox.createStubInstance(ConfigService);

      config.getOptionalString.withArgs('ai.speech.live.recordingSpoolDirectory').returns(root);
      config.getOptionalBoolean.withArgs('objectStorage.enabled').returns(true);
      const media = sandbox.createStubInstance(DefaultContentMediaService);
      const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
      const record: VoiceSessionRecord = {
        sessionId: 'session',
        userId: 'owner',
        conversationId: 'conversation',
        epoch: 1,
        generation: 1,
        modelId: 'openai:gpt-live-1.1',
        voice: 'marin',
        status: 'closed',
        contextRevision: 0,
        startedAt: 0,
        updatedAt: 0,
        ownerId: 'test',
        leaseExpiresAt: 0,
        recordingStatus: 'finalizing',
        usageComplete: true
      };

      sessions.find.resolves(record);
      sessions.recordings.resolves([]);
      sessions.wasDeleted.resolves(false);
      media.storeBinaryMedia.callsFake(async () => {
        entered();

        await new Promise<void>(resolve => {
          finish = resolve;
        });

        return { type: 'audio', mediaId: 'saved' };
      });
      const service = new GaiaVoiceRecordingService(config, media, sessions);
      const writer = service.create(record, () => {});

      writer.append('output', Uint8Array.of(2, 0), 0);
      closing = writer.close(100);

      await uploaded;

      let drained = false;
      const draining = service.drain(new AbortController().signal).then(() => {
        drained = true;
      });

      await new Promise(resolve => setImmediate(resolve));

      assert.equal(drained, false, 'Process drain waits for the active recording upload');

      assert.deepEqual(await service.recover(Date.now()), { recovered: 0, failed: 0 });

      sinon.assert.calledOnce(media.storeBinaryMedia);

      finish();

      await closing;
      await draining;

      assert.equal(drained, true);

      assert.deepEqual(await fs.readdir(root), []);
    } finally {
      finish?.();

      await closing;

      sandbox.restore();

      await fs.rmdir(root);
    }
  });

  it('removes only positively deleted spool data and never uploads it or deletes another deployment\'s spool', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gaia-voice-retention-test-'));

    const sandbox = sinon.createSandbox();

    try {
      const config = sandbox.createStubInstance(ConfigService);

      config.getOptionalString.withArgs('ai.speech.live.recordingSpoolDirectory').returns(root);
      const media = sandbox.createStubInstance(DefaultContentMediaService);
      const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);

      sessions.find.resolves(undefined);
      sessions.wasDeleted.callsFake(async id => id === 'deleted');

      for (const id of ['deleted', 'unknown']) {
        const directory = path.join(root, 'segment-' + id);

        await fs.mkdir(directory);
        await fs.writeFile(
          path.join(directory, 'manifest.json'),
          JSON.stringify({
            session: {
              sessionId: id,
              userId: 'owner',
              epoch: 1,
              generation: 1
            },
            segment: {
              sessionId: id,
              id: 'recording-' + id,
              epoch: 1,
              channels: 1
            },
          })
        );
        await fs.writeFile(path.join(directory, 'output.pcm'), Buffer.from([1, 0]));
      }

      assert.deepEqual(
        await new GaiaVoiceRecordingService(config, media, sessions).recover(Date.now()),
        { recovered: 1, failed: 0 }
      );
      assert.deepEqual(await fs.readdir(root), ['segment-unknown']);
      assert.deepEqual(await fs.readFile(path.join(root, 'segment-unknown', 'output.pcm')), Buffer.from([1, 0]));

      sinon.assert.notCalled(media.storeBinaryMedia);
      sinon.assert.notCalled(sessions.saveRecording);
    } finally {
      sandbox.restore();

      for (const name of ['segment-deleted', 'segment-unknown']) {
        const directory = path.join(root, name);

        await fs.rm(path.join(directory, 'manifest.json'), { force: true });
        await fs.rm(path.join(directory, 'output.pcm'), { force: true });
        await fs.rmdir(directory).catch(error => {
          if (error.code !== 'ENOENT')
            throw error;
        });
      }

      await fs.rmdir(root);
    }
  });
});
