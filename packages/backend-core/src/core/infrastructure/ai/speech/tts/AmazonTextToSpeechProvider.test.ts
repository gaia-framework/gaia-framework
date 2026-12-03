import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Engine, Polly, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { AmazonTextToSpeechProvider } from './AmazonTextToSpeechProvider.js';

describe('Amazon speech provider configuration', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('ai.speech.providers.polly.accessKeyId').returns('test-key');
    config.getString.withArgs('ai.speech.providers.polly.secretAccessKey').returns('test-secret');
    config.getString.withArgs('ai.speech.providers.polly.region').returns('us-east-1');
    const logger = sandbox.createStubInstance(WinstonLoggerService);

    return { config, provider: new AmazonTextToSpeechProvider(logger, config) };
  }

  it('can be constructed without AWS configuration and omits unavailable engines', () => {
    const { config, provider } = fixture();

    assert.equal(provider.id, 'amazon');
    assert.deepEqual(provider.getModels(), []);
    sinon.assert.notCalled(config.getString);
  });

  it('still passes the requested voice, engine and cancellation signal to Polly', async () => {
    const { provider } = fixture();
    const bytes = Buffer.from('fixture audio');
    const send = sandbox.stub(Polly.prototype, 'send').resolves({ AudioStream: Readable.from([bytes]) });
    const controller = new AbortController();

    assert.deepEqual(await provider.synthesizeSpeech('Hello', 'Joanna', 'neural', undefined, {
      abortSignal: controller.signal,
    }), bytes);
    sinon.assert.calledOnce(send);
    const [command, options] = send.firstCall.args;
    assert(command instanceof SynthesizeSpeechCommand);
    assert.equal(command.input.Engine, Engine.NEURAL);
    assert.equal(command.input.VoiceId, 'Joanna');
    assert.equal(command.input.Text, 'Hello');
    assert.equal(options?.abortSignal, controller.signal);
  });
});
