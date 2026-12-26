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

    return { config, logger, provider: new AmazonTextToSpeechProvider(logger, config) };
  }

  it('can be constructed without AWS configuration and omits unavailable engines', () => {
    const { config, provider } = fixture();

    assert.equal(provider.id, 'amazon');
    assert.deepEqual(provider.getModels(), []);
    sinon.assert.notCalled(config.getString);
  });

  it('does not initiate discovery with a region alone or incomplete credentials', async () => {
    const { config, logger, provider } = fixture();
    const list = sandbox.stub(Polly.prototype, 'describeVoices');
    config.getOptionalString.withArgs('ai.speech.providers.polly.region').returns('us-east-1');
    for (const key of [undefined, '', '   ', 'test-key']) {
      config.getOptionalString.withArgs('ai.speech.providers.polly.accessKeyId').returns(key);
      assert.deepEqual(await provider.listVoices(), { name: 'amazon', voices: [] });
    }
    sinon.assert.notCalled(list);
    sinon.assert.notCalled(logger.error);
  });

  it('includes later pages and rejects a repeated continuation without returning a partial list', async () => {
    const { config, logger, provider } = fixture();
    config.getOptionalString.returns('configured');
    const list = sandbox.stub(Polly.prototype, 'describeVoices');
    list.onFirstCall().resolves({ Voices: [{ Name: 'First' }], NextToken: 'next' });
    list.onSecondCall().resolves({ Voices: [{ Name: 'Second' }] });
    assert.deepEqual((await provider.listVoices()).voices.map((voice) => voice.name), ['First', 'Second']);
    assert.deepEqual(list.secondCall.args[0], { NextToken: 'next' });
    list.resolves({ Voices: [{ Name: 'Partial' }], NextToken: 'stuck' });
    assert.deepEqual((await provider.listVoices()).voices, []);
    sinon.assert.calledOnce(logger.error);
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
