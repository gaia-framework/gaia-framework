import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import { createConfigService } from '../../../config/config.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import { createVoiceMediaContainer } from './createVoiceMediaContainer.js';

describe('Standalone media container boundary', () => {
  for (const provider of ['filesystem', 'azure']) {
    it('resolves recording services without API authority for ' + provider, async () => {
      const config = createConfigService({
        database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
        objectStorage: { provider },
        logging: { level: 'error', providers: { otel: { enabled: false } } }
      });
      const container = createVoiceMediaContainer(config);
      const db = container.get<Knex>(CoreTypes.KnexClient);
      const logger = container.get<LoggerService>(CoreTypes.LoggerService);

      try {
        for (const key of [
          CoreTypes.ContentMediaService, CoreTypes.VoiceSessionRepository,
          CoreTypes.MediaReferenceRecorder, CoreTypes.MediaRepository,
          CoreTypes.ObjectStorageService
        ])
          assert(container.get(key));

        assert.equal(container.isBound(CoreTypes.RunRepository), false);
        assert.equal(container.isBound(CoreTypes.AuthMiddleware), false);
        assert.equal(container.isBound(CoreTypes.ToolExecutor), false);
        assert.equal(config.getOptionalString('auth.accessTokens.privateKeyPemBase64'), undefined);
      } finally {
        await db.destroy();
        await logger.shutdown?.();
      }
    });
  }
});
