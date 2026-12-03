import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { ElevenLabsCloningProvider } from './ElevenLabsCloningProvider.js';
import { ElevenLabsClientLoader } from '../ElevenLabsClientLoader.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';

describe('ElevenLabs instant voice cloning', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture(key = 'fixture-key') {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.speech.providers.elevenlabs.apiKey').returns(key);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const subscription = sandbox.stub().resolves({
      status: 'active',
      canUseInstantVoiceCloning: true,
      voiceSlotsUsed: 0,
      voiceLimit: 3,
    });
    const create = sandbox.stub().resolves({ voiceId: 'created', requiresVerification: true });
    const remove = sandbox.stub().resolves();
    const client = {
      user: { subscription: { get: subscription } },
      voices: { ivc: { create }, delete: remove },
    };
    sandbox
      .stub(ElevenLabsClientLoader.prototype, 'getClient')
      .resolves(client as unknown as ElevenLabsClient);

    return {
      provider: new ElevenLabsCloningProvider(logger, config),
      create,
      remove,
      subscription,
      logger,
    };
  }

  const sample = {
    name: 'Personal',
    description: '',
    files: [
      {
        originalname: 'sample.webm',
        buffer: Buffer.from('synthetic fixture'),
        mimetype: 'audio/webm',
        size: 17,
      },
    ],
  };

  it('hides cloning without credentials without contacting ElevenLabs', async () => {
    const { provider, subscription } = fixture('');

    assert.equal((await provider.getAvailability()).available, false);
    sinon.assert.notCalled(subscription);
  });

  it('passes original audio and preserves verification status with no automatic creation retries', async () => {
    const { provider, create } = fixture();

    const result = await provider.cloneVoice(sample);

    assert.equal(result.requiresVerification, true);
    assert.equal(result.externalVoiceId, 'created');
    assert.equal(create.firstCall.args[0].files[0].data, sample.files[0].buffer);
    assert.deepEqual(create.firstCall.args[1], { maxRetries: 0, timeoutInSeconds: 120 });
  });

  it('does not disclose provider response bodies or retry uncertain creation', async () => {
    const { provider, create, logger } = fixture();
    create.rejects(new Error('secret provider response'));

    await assert.rejects(provider.cloneVoice(sample), /could not be confirmed/);

    sinon.assert.calledOnce(create);
    assert.equal(JSON.stringify(logger.error.args).includes('secret provider response'), false);
  });

  it('treats a previously deleted remote voice as successfully deleted', async () => {
    const { provider, remove } = fixture();
    remove.rejects({ statusCode: 404 });

    await provider.deleteVoice('created');

    sinon.assert.calledOnce(remove);
  });
});
