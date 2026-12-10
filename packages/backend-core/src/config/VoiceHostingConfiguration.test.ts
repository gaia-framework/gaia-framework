import assert from 'node:assert/strict';
import { BackendConfigSchema } from './schema.js';

describe('Voice hosting configuration', () => {
  const live = { speech: { live: { enabled: true } } };

  it('keeps voice off and supervised by default without a native runtime', () => {
    const config = BackendConfigSchema.parse({});

    assert.equal(config.ai?.speech?.live?.enabled ?? false, false);
    assert.equal(config.voiceMedia.worker.mode, 'supervised');
  });

  it('enables joint first-tool selection by default and accepts an explicit rollback', () => {
    assert.equal(BackendConfigSchema.parse({}).voiceMedia.singleDecisionTools, true);
    assert.equal(BackendConfigSchema.parse({ voiceMedia: { singleDecisionTools: false } }).voiceMedia.singleDecisionTools, false);
  });

  it('supports inline memory SQLite and memory queues', () => {
    const config = BackendConfigSchema.parse({
      ai: live,
      voiceMedia: { worker: { mode: 'inline' } },
      queues: { defaultProvider: 'memory', providers: {} }
    });

    assert.equal(config.voiceMedia.worker.mode, 'inline');
    assert.equal(config.database.sqlite?.filename, ':memory:');
  });

  it('requires shared database storage for supervised media without requiring Redis', () => {
    assert.throws(() => BackendConfigSchema.parse({ ai: live }), /cannot share SQLite/);

    const config = BackendConfigSchema.parse({
      ai: live,
      database: { type: 'sqlite', sqlite: { filename: './data/gaia.sqlite' } },
      queues: { defaultProvider: 'memory', providers: {} }
    });

    assert.equal(config.voiceMedia.worker.mode, 'supervised');
    assert.equal(config.queues?.defaultProvider, 'memory');
  });

  it('permits in-memory SQLite when GPT Live uses its WebSocket rollback', () => {
    assert.doesNotThrow(() => BackendConfigSchema.parse({
      ai: live,
      voiceMedia: { primaryWebSocketRollback: true }
    }));
  });

  it('still requires shared storage for Familiar when GPT Live uses its rollback', () => {
    assert.throws(() => BackendConfigSchema.parse({
      ai: { speech: { live: { enabled: true, familiar: { enabled: true } } } },
      voiceMedia: { primaryWebSocketRollback: true }
    }), /cannot share SQLite/);
  });

  it('rejects inline and supervised media in a distributed runtime', () => {
    for (const mode of ['inline', 'supervised']) {
      const result = BackendConfigSchema.safeParse({
        ai: live,
        voiceMedia: { worker: { mode } },
        runtime: { deploymentMode: 'distributed', processRole: 'api' }
      });

      assert.equal(result.success, false);

      if (!result.success)
        assert(result.error.issues.some(issue => issue.message.includes('requires external media workers')));
    }
  });

  it('requires explicit authenticated external endpoints', () => {
    assert.throws(() => BackendConfigSchema.parse({
      ai: live,
      database: { type: 'pg' },
      voiceMedia: { worker: { mode: 'external' } }
    }), /require endpoints and a shared secret/);
  });
});
