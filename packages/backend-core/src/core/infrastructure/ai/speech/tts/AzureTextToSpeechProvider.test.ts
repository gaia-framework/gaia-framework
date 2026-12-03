import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import * as sdk from 'microsoft-cognitiveservices-speech-sdk';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';
import { AzureTextToSpeechProvider } from './AzureTextToSpeechProvider.js';

describe('Azure speech provider configuration', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(apiKey = '', region = '') {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('ai.speech.providers.azure.apiKey').returns(apiKey);
    config.getString.withArgs('ai.speech.providers.azure.region').returns(region);
    const logger = sandbox.createStubInstance(WinstonLoggerService);

    return { config, provider: new AzureTextToSpeechProvider(logger, config) };
  }

  it('can be constructed without speech credentials when the backend starts', () => {
    const fromSubscription = sandbox.spy(sdk.SpeechConfig, 'fromSubscription');
    const { config, provider } = fixture();

    assert.equal(provider.id, 'azure');
    sinon.assert.notCalled(config.getString);
    sinon.assert.notCalled(fromSubscription);
  });

  for (const [description, apiKey, region] of [
    ['a missing key', '', 'eastus'],
    ['a missing region', 'test-key', ''],
    ['a blank key', ' ', 'eastus'],
  ]) {
    it(`rejects a speech request with ${description}`, async () => {
      const { provider } = fixture(apiKey, region);
      const fetch = sandbox.stub(globalThis, 'fetch');

      await assert.rejects(provider.synthesizeSpeech('Hello'), error =>
        error instanceof SpeechSynthesisError && error.category === 'configuration');
      await assert.rejects(provider.listVoices(), error =>
        error instanceof SpeechSynthesisError && error.category === 'configuration');
      sinon.assert.notCalled(fetch);
    });
  }

  it('still synthesizes with configured credentials and the requested voice', async () => {
    const { provider } = fixture('test-key', 'eastus');
    const bytes = Uint8Array.of(1, 2, 3, 4).buffer;
    const speak = sandbox.stub(sdk.SpeechSynthesizer.prototype, 'speakTextAsync')
      .callsFake((_text, complete) => {
        complete?.(new sdk.SpeechSynthesisResult('test-result', sdk.ResultReason.SynthesizingAudioCompleted, bytes));
      });
    const configuration = sandbox.spy(sdk.SpeechConfig, 'fromSubscription');

    assert.deepEqual(await provider.synthesizeSpeech('Hello', 'en-US-JennyNeural'), Buffer.from(bytes));
    sinon.assert.calledOnceWithExactly(configuration, 'test-key', 'eastus');
    assert.equal(configuration.firstCall.returnValue.speechSynthesisVoiceName, 'en-US-JennyNeural');
    sinon.assert.calledOnce(speak);
  });

  it('normalizes SDK failures and releases the synthesizer and cancellation listener', async () => {
    const { provider } = fixture('test-key', 'eastus');
    const controller = new AbortController();
    const remove = sandbox.spy(controller.signal, 'removeEventListener');
    const close = sandbox.stub(sdk.SpeechSynthesizer.prototype, 'close');
    sandbox.stub(sdk.SpeechSynthesizer.prototype, 'speakTextAsync')
      .callsFake((_text, _complete, fail) => fail?.('Synthesis transport unavailable'));

    await assert.rejects(provider.synthesizeSpeech('Hello', undefined, undefined, undefined, {
      abortSignal: controller.signal,
    }), { name: 'Error', message: 'Synthesis transport unavailable' });
    sinon.assert.calledOnce(close);
    sinon.assert.calledOnce(remove);
    controller.abort();
    sinon.assert.calledOnce(close);
  });

  it('honors cancellation before initializing the speech SDK', async () => {
    const { provider } = fixture();
    const configuration = sandbox.spy(sdk.SpeechConfig, 'fromSubscription');
    const cancellation = new Error('cancelled before synthesis');

    await assert.rejects(provider.synthesizeSpeech('Hello', undefined, undefined, undefined, {
      abortSignal: AbortSignal.abort(cancellation),
    }), error => error === cancellation);
    sinon.assert.notCalled(configuration);
  });
});
