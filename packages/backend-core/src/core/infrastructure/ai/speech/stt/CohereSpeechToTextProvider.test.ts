import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { CohereSpeechToTextProvider } from './CohereSpeechToTextProvider.js';

describe('Cohere file transcription', () => {
  const sandbox = sinon.createSandbox();
  const audio = Buffer.from('fixture');
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let convert: sinon.SinonStub;
  let provider: CohereSpeechToTextProvider;
  let request: sinon.SinonStub;

  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.speech.providers.cohere.apiKey').returns('fixture-key');
    config.getOptionalBoolean.withArgs('ai.speech.providers.cohere.enabled').returns(true);
    convert = sandbox.stub().resolves(Buffer.from('converted'));
    provider = new CohereSpeechToTextProvider(config, { toTranscriptionWav: convert });
    request = sandbox.stub(globalThis, 'fetch').callsFake(async () => Response.json({
      text: 'Hello', language: 'auto', words: [{ word: 'Hello', start: 0, end: 0.5 }],
    }));
  });

  afterEach(() => sandbox.restore());

  it('requires explicit opt-in even with credentials', () => {
    config.getOptionalBoolean.withArgs('ai.speech.providers.cohere.enabled').returns(false);
    expect(provider.getModels()).to.be.empty;
    expect(provider.getTranscriptionCapabilities().configured).to.equal(false);
  });

  for (const ext of ['flac', 'mp3', 'mpeg', 'mpga', 'ogg', 'wav', 'webm', 'mp4', 'm4a']) {
    it(`prepares ${ext} for a completed file request`, async () => {
      const converted = ['webm', 'mp4', 'm4a'].includes(ext);
      const result = await provider.transcribe(audio, 'cohere/cohere-transcribe-2.0-nano', {
        fileName: 'long-recording-'.repeat(12) + '.' + ext, timestamps: true, mode: 'smart',
      });
      const form: FormData = request.firstCall.args[1].body;
      expect([...form.keys()].at(-1)).to.equal('file');
      const file = form.get('file') as File;
      expect(file.name).to.equal(converted ? 'recording.wav' : 'audio.' + ext);
      expect(await file.text()).to.equal(converted ? 'converted' : 'fixture');
      expect(convert.calledOnce).to.equal(converted);
      expect(form.get('timestamp_granularities[]')).to.equal('word');
      expect(form.get('response_format')).to.equal('verbose_json');
      expect(form.get('transcript_mode')).to.equal('clean');
      expect(form.get('language')).to.equal('auto');
      expect(result).to.deep.equal({ text: 'Hello', words: [{ text: 'Hello', startSeconds: 0, endSeconds: 0.5 }] });
    });
  }

  it('applies a lower configured upload limit again after conversion', async () => {
    config.getOptionalNumber.withArgs('ai.speech.transcription.maxUploadBytes').returns(audio.length);
    const error = await provider.transcribe(audio, undefined, { fileName: 'clip.webm' }).catch(cause => cause);
    expect(error.message).to.include('Converted WAV exceeds');
    expect(request.called).to.equal(false);
  });

  it('propagates cancellation before starting conversion or upload', async () => {
    const error = await provider.transcribe(audio, undefined, {
      fileName: 'clip.mp4', abortSignal: AbortSignal.abort(),
    }).catch(cause => cause);
    expect(error.code).to.equal('speech_recognition_cancelled');
    expect(convert.called || request.called).to.equal(false);
  });

  it('preserves an empty transcript for silence', async () => {
    request.resolves(Response.json({ text: '', words: [] }));
    const result = await provider.transcribe(audio, undefined, { fileName: 'silence.wav', timestamps: true });
    expect(result).to.deep.equal({ text: '', words: [] });
  });
});
