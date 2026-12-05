import assert from 'node:assert/strict';
import sinon from 'sinon';
import { GenerateContentResponse } from '@google/genai';
import { ConfigService } from '@gaia-framework/config';
import { googleSpeechConnection } from './GoogleSpeechConnection.js';
import { googleLiveModel, vertexLiveHost } from '../llm/providers/google/realtime/GoogleLiveSocket.js';
import { VertexRealtimeTranslationProvider } from '../llm/providers/google/realtime/GoogleRealtimeTranslationProvider.js';
import { VertexLiveTranscriptionProvider } from './stt/GoogleLiveTranscriptionProvider.js';
import { parseVertexTranscription } from './stt/GoogleSpeechToTextProvider.js';
import { VertexTextToSpeechProvider } from './tts/google/GoogleTextToSpeechProvider.js';
import { googleTtsRequest } from './tts/google/GoogleTtsProtocol.js';

describe('Vertex speech routes', () => {
  function config() {
    const settings = sinon.createStubInstance(ConfigService);
    settings.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('developer-only');
    settings.getOptionalString.withArgs('ai.vertex.project').returns('speech-test-project');
    settings.getOptionalString.withArgs('ai.vertex.location').returns('global');

    return settings;
  }

  it('keeps speech opt-in independent of the Developer API key', () => {
    const settings = config();

    assert.deepEqual(googleSpeechConnection(settings, 'google'), { kind: 'developer', apiKey: 'developer-only' });
    assert.equal(googleSpeechConnection(settings, 'vertex'), undefined);
    assert.deepEqual(new VertexTextToSpeechProvider(settings).getModels(), []);
    assert.equal(new VertexLiveTranscriptionProvider(settings).capability().configured, false);
    assert.equal(new VertexRealtimeTranslationProvider(settings).capability().configured, false);
    settings.getOptionalBoolean.withArgs('ai.speech.providers.vertex.enabled').returns(true);
    settings.getOptionalString.withArgs('ai.vertex.project').returns('');

    assert.deepEqual(new VertexTextToSpeechProvider(settings).getModels(), []);
    assert.equal(googleSpeechConnection(settings, 'google')?.kind, 'developer');
  });

  it('keeps translation global while routing only conversational voice to the requested multi-region', () => {
    const settings = config();
    settings.getOptionalBoolean.withArgs('ai.speech.providers.vertex.enabled').returns(true);

    assert.equal(googleSpeechConnection(settings, 'vertex', 'realtime'), undefined);
    settings.getOptionalString.withArgs('ai.speech.providers.vertex.realtimeLocation').returns('us');
    const voice = googleSpeechConnection(settings, 'vertex', 'realtime');
    const translation = googleSpeechConnection(settings, 'vertex', 'translation');

    assert.equal(
      googleLiveModel('gemini-3.8-live', voice),
      'projects/speech-test-project/locations/us/publishers/google/models/gemini-3.8-live'
    );
    assert.equal(
      googleLiveModel('gemini-3.5-live-translate-preview', translation),
      'projects/speech-test-project/locations/global/publishers/google/models/gemini-3.5-live-translate-preview'
    );
    assert.equal(vertexLiveHost('global'), 'aiplatform.googleapis.com');
    assert.equal(vertexLiveHost('eu'), 'aiplatform.eu.rep.googleapis.com');
    assert.equal(vertexLiveHost('us-central1'), 'us-central1-aiplatform.googleapis.com');
    settings.getOptionalString.withArgs('ai.speech.providers.vertex.location').returns('us');

    assert.equal(new VertexRealtimeTranslationProvider(settings).capability().configured, false);
    assert.equal(new VertexLiveTranscriptionProvider(settings).capability().configured, true);
  });

  it('returns distinct stable speech IDs and rejects the other route’s qualified TTS selection', () => {
    const settings = config();
    settings.getOptionalBoolean.withArgs('ai.speech.providers.vertex.enabled').returns(true);
    const provider = new VertexTextToSpeechProvider(settings);

    for (const model of provider.getModels()) {
      assert.equal(model.id, 'vertex/' + model.providerModel);
      assert.equal(googleTtsRequest('Speech', undefined, model.id, undefined, 'vertex').model, model.providerModel);
      assert.throws(() => googleTtsRequest('Speech', undefined, model.id));
    }

    assert.throws(() => googleTtsRequest('Speech', undefined, 'google/gemini-3.8-flash-tts', undefined, 'vertex'));
    assert.equal(new VertexLiveTranscriptionProvider(settings).capability().models[0].id, 'vertex/gemini-3.5-transcribe-live');
  });

  it('preserves Vertex word timing and speaker labels without duplicating plain transcript parts', () => {
    const response = new GenerateContentResponse();
    response.candidates = [{ content: { parts: [
      { text: 'Hello' },
      { audioTranscription: { text: 'Hello', speakerLabel: 'speaker_1', words: [
        { word: 'Hello', startOffset: '0.1s', endOffset: '0.5s' },
      ] } },
    ] } }];

    assert.deepEqual(parseVertexTranscription(response), { text: 'Hello', words: [
      { text: 'Hello', startSeconds: 0.1, endSeconds: 0.5, speaker: 'speaker_1' },
    ] });
    assert.throws(() => parseVertexTranscription(new GenerateContentResponse()));
  });
});
