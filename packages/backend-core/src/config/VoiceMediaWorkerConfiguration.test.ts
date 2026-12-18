import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { createVoiceMediaWorkerConfigService } from './VoiceMediaWorkerConfiguration.js';
import { createConfigServiceFromFiles, resetConfigServiceCacheForTests } from './config.js';
import { LiveKitVoiceGrants } from '../core/infrastructure/services/voice/media/LiveKitVoiceGrants.js';
import { metaLiveKey, metaLiveOptions } from '../core/infrastructure/ai/llm/providers/meta/live/MetaLiveConfig.js';
import { requiresConfiguredVoiceMediaWorker } from './VoiceHostingConfiguration.js';

describe('Dedicated media configuration boundary', () => {
  const sandbox = sinon.createSandbox();
  let directory = '';

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'gaia-media-configuration-'));
    sandbox.stub(process, 'env').value({ NODE_ENV: 'test' });
    resetConfigServiceCacheForTests();
  });

  afterEach(async () => {
    sandbox.restore();

    if (directory) await rm(directory, { recursive: true, force: true });
    directory = '';
  });

  async function save(value: Record<string, unknown>) {
    await writeFile(path.join(directory, 'config.yaml'), JSON.stringify({
      database: { type: 'sqlite', sqlite: { filename: './shared.sqlite' } },
      ...value
    }));

    return { basePath: directory, argv: [] };
  }

  it('does not require or retain API authority; normal API configuration still rejects it', async () => {
    const options = await save({
      nodeEnv: 'production',
      auth: { accessTokens: { privateKeyPemBase64: '' } },
      initialOwnerEmail: 'must-not-reach-media@example.invalid',
      notifications: { push: { apns: { enabled: true } } },
      database: { type: 'sqlite', sqlite: { filename: './shared.sqlite' } }
    });
    const config = createVoiceMediaWorkerConfigService(options);

    assert.equal(config.getOptionalString('auth.accessTokens.privateKeyPemBase64'), undefined);
    assert.equal(config.getOptionalString('initialOwnerEmail'), undefined);
    assert.equal(config.getOptionalBoolean('notifications.push.apns.enabled'), undefined);
    assert.equal(config.getString('database.sqlite.filename'), './shared.sqlite');
    assert.throws(() => createConfigServiceFromFiles(options), /Invalid configuration/);
  });

  it('only forwards the Gemini API key when Google Live is explicitly enabled', async () => {
    for (const enabled of [false, true]) {
      const options = await save({
        ai: {
          llm: { providers: { google: { apiKey: 'google-key', unrelated: 'private' } } },
          speech: { live: { google: { enabled } } },
        },
      });
      const config = createVoiceMediaWorkerConfigService(options);
      assert.equal(config.getOptionalString('ai.llm.providers.google.apiKey'), enabled ? 'google-key' : undefined);
      assert.equal(config.getOptionalString('ai.llm.providers.google.unrelated'), undefined);
    }
  });

  it('excludes backend model providers and their approval credentials', async () => {
    const options = await save({
      ai: {
        llm: { providers: {
          openai: { apiKey: 'live-provider-key' },
          anthropic: { enabled: true, apiKey: 'backend-only-key' }
        } },
        speech: { live: { enabled: true } }
      },
      toolApprovals: { enabled: true }
    });
    const config = createVoiceMediaWorkerConfigService(options);

    assert.equal(config.getString('ai.llm.providers.openai.apiKey'), 'live-provider-key');
    assert.equal(config.getOptionalString('ai.llm.providers.anthropic.apiKey'), undefined);
    assert.equal(config.getOptionalString('toolApprovals.providerContinuationEncryptionKey'), undefined);
    assert.throws(() => createConfigServiceFromFiles(options), /Invalid configuration/);
  });

  it('only forwards the Meta API key when Muse voice is enabled and retains its voice options', async () => {
    for (const enabled of [false, true]) {
      const options = await save({
        ai: {
          llm: { providers: {
            meta: { enabled: false, apiKey: 'meta-key', unrelated: 'private' },
            google: { apiKey: 'google-key' },
          } },
          speech: { live: { meta: {
            enabled: String(enabled),
            endpointingDelayMs: '400',
            maxOutputTokens: '2048',
            responsesModel: 'muse-spark-1.3',
            reasoningEffort: 'high',
          } } },
        },
      });
      const config = createVoiceMediaWorkerConfigService(options);
      assert.equal(requiresConfiguredVoiceMediaWorker(config), enabled);
      assert.equal(config.getOptionalString('ai.llm.providers.meta.apiKey'), enabled ? 'meta-key' : undefined);
      assert.equal(config.getOptionalString('ai.llm.providers.meta.unrelated'), undefined);
      assert.equal(config.getOptionalString('ai.llm.providers.google.apiKey'), undefined);
      assert.equal(metaLiveKey(config), enabled ? 'meta-key' : undefined);
      assert.deepEqual(metaLiveOptions(config), {
        endpointingDelayMs: 400,
        maxOutputTokens: 2048,
        responsesModel: 'muse-spark-1.3',
        reasoningEffort: 'high',
      });
    }
  });

  it('retains shared storage validation instead of treating production as development', async () => {
    const options = await save({
      nodeEnv: 'production',
      objectStorage: { enabled: true, provider: 'azure', azure: { mode: 'azurite', container: 'private' } }
    });

    assert.throws(() => createVoiceMediaWorkerConfigService(options), /Invalid configuration/);
  });

  it('retains the inherited LiveKit connection without camera or staging authority', async () => {
    const connection = {
      deployment: 'cloud',
      apiUrl: 'https://voice.example.invalid',
      websocketUrl: 'wss://voice.example.invalid',
      apiKey: 'voice-key',
      apiSecret: 'voice-secret'
    };
    const options = await save({
      realtimeMedia: {
        ...connection,
        enabled: true,
        webhookPublicUrl: 'invalid-camera-webhook',
        staging: { accountKey: 'camera-storage-secret' }
      }
    });
    const config = createVoiceMediaWorkerConfigService(options);

    for (const [field, value] of Object.entries(connection))
      assert.equal(config.getString(`realtimeMedia.${field}`), value);

    assert.equal(config.getBoolean('realtimeMedia.enabled'), false);
    assert.equal(config.getString('realtimeMedia.webhookPublicUrl'), '');
    assert.equal(config.getString('realtimeMedia.staging.accountKey'), '');
    assert.doesNotThrow(() => LiveKitVoiceGrants.fromConfig(config));
  });

  it('applies environment overrides before selecting the inherited connection', async () => {
    const options = await save({ realtimeMedia: { apiUrl: 'http://localhost:7880' } });
    process.env.GAIA_CONFIG_realtimeMedia_deployment = 'cloud';
    process.env.GAIA_CONFIG_realtimeMedia_apiUrl = 'https://voice.example.invalid';
    process.env.GAIA_CONFIG_realtimeMedia_websocketUrl = 'wss://voice.example.invalid';
    process.env.GAIA_CONFIG_realtimeMedia_apiKey = 'environment-voice-key';
    process.env.GAIA_CONFIG_realtimeMedia_apiSecret = 'environment-voice-secret';
    const config = createVoiceMediaWorkerConfigService(options);

    assert.equal(config.getString('realtimeMedia.deployment'), 'cloud');
    assert.equal(config.getString('realtimeMedia.apiUrl'), 'https://voice.example.invalid');
    assert.equal(config.getString('realtimeMedia.apiKey'), 'environment-voice-key');
    assert.equal(config.getString('realtimeMedia.apiSecret'), 'environment-voice-secret');
    assert.doesNotThrow(() => LiveKitVoiceGrants.fromConfig(config));
  });

  it('retains an explicit voice connection without inheriting the camera connection', async () => {
    const connection = {
      deployment: 'self_hosted',
      apiUrl: 'http://localhost:7880',
      websocketUrl: 'ws://localhost:7880',
      apiKey: 'explicit-voice-key',
      apiSecret: 'explicit-voice-secret'
    };
    const options = await save({
      voiceMedia: { livekit: { connectionSource: 'explicit', connection } },
      realtimeMedia: { apiKey: 'camera-key', apiSecret: 'camera-secret' }
    });
    const config = createVoiceMediaWorkerConfigService(options);

    assert.deepEqual(config.get('voiceMedia.livekit.connection'), connection);
    assert.equal(config.getString('realtimeMedia.apiKey'), '');
    assert.equal(config.getString('realtimeMedia.apiSecret'), '');
    assert.doesNotThrow(() => LiveKitVoiceGrants.fromConfig(config));
  });

  for (const [field, value] of [
    ['apiUrl', 'not-a-url'],
    ['apiUrl', 'http://voice.example.invalid'],
    ['apiUrl', 'https://user:password@voice.example.invalid'],
    ['websocketUrl', 'ws://voice.example.invalid'],
    ['websocketUrl', 'https://voice.example.invalid']
  ] as const) {
    it(`rejects an invalid inherited Cloud ${field}: ${value}`, async () => {
      const options = await save({
        realtimeMedia: {
          deployment: 'cloud',
          apiUrl: 'https://voice.example.invalid',
          websocketUrl: 'wss://voice.example.invalid',
          apiKey: 'voice-key',
          apiSecret: 'voice-secret',
          [field]: value
        }
      });

      assert.throws(() => createVoiceMediaWorkerConfigService(options));
    });
  }

  it('does not require an unused inherited connection for WebSocket voice', async () => {
    const options = await save({
      ai: { speech: { live: { enabled: true, clientTransport: 'websocket' } } },
      realtimeMedia: { apiUrl: '', websocketUrl: '', apiKey: '', apiSecret: '' }
    });

    assert.doesNotThrow(() => createVoiceMediaWorkerConfigService(options));
  });

  it('rejects a missing inherited connection for enabled WebRTC voice', async () => {
    const options = await save({
      ai: { speech: { live: { enabled: true, clientTransport: 'webrtc' } } },
      realtimeMedia: { apiUrl: '', websocketUrl: '', apiKey: '', apiSecret: '' }
    });

    assert.throws(() => createVoiceMediaWorkerConfigService(options));
  });

  it('requires LiveKit for Familiar WebRTC even during GPT Live rollback', async () => {
    const options = await save({
      ai: { speech: { live: { enabled: true, familiar: { enabled: true }, clientTransport: 'webrtc' } } },
      voiceMedia: { primaryWebSocketRollback: true },
      realtimeMedia: { apiUrl: '', websocketUrl: '', apiKey: '', apiSecret: '' }
    });

    assert.throws(() => createVoiceMediaWorkerConfigService(options));
  });

  it('retains environment and explicit configuration-file precedence for media settings', async () => {
    await save({ voiceMedia: { worker: { maxSessions: 2 } } });
    await writeFile(path.join(directory, 'selected.yaml'), 'database:\n  type: sqlite\n  sqlite:\n    filename: ./selected.sqlite\nvoiceMedia:\n  worker:\n    maxSessions: 3\n');
    process.env.GAIA_CONFIG_voiceMedia_worker_maxSessions = '4';
    const config = createVoiceMediaWorkerConfigService({ basePath: directory, argv: ['--config', 'selected.yaml'] });

    assert.equal(config.getNumber('voiceMedia.worker.maxSessions'), 4);
  });

  it('rejects a memory database even when API voice admission is disabled', async () => {
    const options = await save({ database: { type: 'sqlite', sqlite: { filename: ':memory:' } } });

    assert.throws(() => createVoiceMediaWorkerConfigService(options), /cannot share SQLite/);
  });
});
