import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import knex from 'knex';
import sinon from 'sinon';
import { Container } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { ConfigReader } from '@gaia-framework/config';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { SharedTypes } from '../../../shared/di/types.js';
import { KnexVoiceClipRepository } from '../../../core/infrastructure/persistence/repositories/voice/KnexVoiceClipRepository.js';
import { startVoiceMediaHostFromContainer } from './startVoiceMediaHostFromContainer.js';

describe('Borrowed voice media services', () => {
  it('uses the caller memory SQLite connection and leaves services alive after repeated stop', async () => {
    const sandbox = sinon.createSandbox();
    const spool = await mkdtemp(path.join(tmpdir(), 'gaia-host-ownership-'));
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    const shutdown = sandbox.stub().resolves();
    const container = new Container();

    await db.schema.createTable('voice_message_clips', table => table.integer('retryAt'));

    sandbox.stub(KnexVoiceClipRepository.prototype, 'recoverable').resolves([]);
    container.bind(SharedTypes.KnexClient).toConstantValue(db);
    container.bind(CoreTypes.LoggerService).toConstantValue({
      info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub(), shutdown
    });

    // No session is admitted in this ownership test; these borrowed services must remain untouched.
    for (const key of [
      CoreTypes.VoiceSessionRepository, CoreTypes.ContentMediaService, CoreTypes.MediaReferenceRecorder,
      CoreTypes.MediaRepository, CoreTypes.ObjectStorageService
    ])
      container.bind(key).toConstantValue(Object.freeze({}));

    const config = new ConfigService(new ConfigReader({
      ai: {
        llm: { providers: { openai: { apiKey: 'isolated-test-key' } } },
        speech: { live: { recordingSpoolDirectory: spool, recordingSegmentMs: 60000, recordingSpoolBytes: 16777216 } }
      },
      voiceMedia: { worker: { maxSessions: 2 } }
    }));
    const host = await startVoiceMediaHostFromContainer(container, config, 's'.repeat(32), () => {
      throw new Error('No native peer should be created without an admitted session');
    });

    try {
      assert.equal((await fetch(host.endpoint.replace('ws:', 'http:') + '/health/ready')).status, 200);

      await Promise.all([host.stop(), host.stop()]);
      await db('voice_message_clips').insert({ retryAt: 17 });

      assert.equal((await db('voice_message_clips').first()).retryAt, 17);
      sinon.assert.notCalled(shutdown);
    } finally {
      await host.stop();
      await db.destroy();
      await rm(spool, { recursive: true, force: true });

      sandbox.restore();
    }
  });
});
