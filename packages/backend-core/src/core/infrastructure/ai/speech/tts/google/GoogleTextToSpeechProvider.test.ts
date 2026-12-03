import 'reflect-metadata';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { GoogleGenAI } from '@google/genai';
import { ConfigService } from '@gaia-framework/config';
import { SpeechSynthesisError } from '../../../../../domain/errors/SpeechSynthesisError.js';
import { GoogleTextToSpeechProvider } from './GoogleTextToSpeechProvider.js';
import {
  boundedGoogleResponse,
  googleTtsModels,
  googleTtsRequest,
  googleTtsVoices,
  normalizeGoogleTtsError,
  parseGoogleTtsResponse,
} from './GoogleTtsProtocol.js';
import { SpeechAudioInspectorImpl } from '../SpeechAudioInspectorImpl.js';
import { validateWave } from '../WaveAudioValidation.js';

function wave() {
  const buffer = Buffer.alloc(60);
  buffer.write('RIFF');
  buffer.writeUInt32LE(52, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24000, 24);
  buffer.writeUInt32LE(48000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('JUNK', 36);
  buffer.writeUInt32LE(4, 40);
  buffer.write('data', 48);
  buffer.writeUInt32LE(4, 52);
  buffer.writeInt16LE(100, 56);
  return buffer;
}

describe('Google TTS and complete-file audio contracts', () => {
  const inspector = new SpeechAudioInspectorImpl();
  const response = (bytes = wave()) => ({
    status: 'completed',
    model: googleTtsModels[0].providerModel,
    steps: [
      {
        type: 'model_output',
        content: [{ type: 'audio', mime_type: 'audio/wav', data: bytes.toString('base64') }],
      },
    ],
  });

  it('selects Flash-Lite only by default and accepts both exact qualified/native IDs', () => {
    expect(googleTtsRequest('hello').model).to.equal('gemini-3.8-flash-lite-tts');
    for (const model of googleTtsModels)
      for (const id of [model.id, model.providerModel]) {
        expect(googleTtsRequest('hello', 'Kore', id).model).to.equal(model.providerModel);
      }
    expect(
      googleTtsModels.every(
        (model) => model.type === 'text_to_speech' && model.supportsInstructions,
      ),
    ).to.equal(true);
    expect(new Set(googleTtsVoices).size).to.equal(30);
  });

  it('keeps verbatim transcript separate from delivery instructions and disables storage', () => {
    const request = googleTtsRequest('  Hello!\n', 'Puck', undefined, 'warm and relaxed');
    expect(request.store).to.equal(false);
    expect(request.input[0].content[0]).to.deep.equal({
      type: 'text',
      text: '  Hello!\n',
      annotations: [{ type: 'speech_metadata', style: 'warm and relaxed' }],
    });
    expect(request.response_format).to.deep.equal({ type: 'audio', mime_type: 'audio/wav' });
    expect(request.generation_config.speech_config).to.deep.equal([{ voice: 'Puck' }]);
  });

  it('rejects invalid explicit selections without substituting or making requests', () => {
    for (const model of ['', 'openai/tts-1', 'gemini-3.8-flash', 'gemini-3.89-flash-tts']) {
      expect(() => googleTtsRequest('hello', 'Kore', model)).to.throw(SpeechSynthesisError);
    }
    expect(() => googleTtsRequest('hello', 'alloy')).to.throw(SpeechSynthesisError);
    expect(() => googleTtsRequest(' ')).to.throw(SpeechSynthesisError);
  });

  it('does not fail discovery/startup when unconfigured', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const provider = new GoogleTextToSpeechProvider(config);
    expect(provider.getModels()).to.deep.equal([]);
    expect((await provider.listVoices()).voices).to.deep.equal([]);
    await assert.rejects(provider.synthesizeSpeech('hello'), { category: 'configuration' });
    config.getOptionalString.returns('fixture-key-not-used');
    expect((await provider.listVoices()).voices).to.have.length(30);
    await assert.rejects(
      provider.synthesizeSpeech('hello', undefined, undefined, undefined, {
        abortSignal: AbortSignal.abort(),
      }),
      { category: 'cancelled' },
    );
  });

  it('preserves WAV bytes with additional RIFF chunks and detects tagless MP3', async () => {
    const wav = wave();
    expect(parseGoogleTtsResponse(response(wav), googleTtsModels[0].providerModel)).to.deep.equal(
      wav,
    );
    expect(await inspector.inspect(wav)).to.deep.equal({
      audio: wav,
      mimeType: 'audio/wav',
      extension: 'wav',
    });
    const mp3 = readFileSync(
      new URL('../../../../../../../test/fixtures/speech/tone-no-id3.mp3', import.meta.url),
    );
    expect(mp3.subarray(0, 3).toString()).not.to.equal('ID3');
    expect(await inspector.inspect(mp3)).to.deep.equal({
      audio: mp3,
      mimeType: 'audio/mpeg',
      extension: 'mp3',
    });
  });

  it('rejects incomplete, mismatched, malformed base64 and empty/truncated WAV outputs', async () => {
    for (const status of ['in_progress', 'cancelled', undefined]) {
      expect(() =>
        parseGoogleTtsResponse({ ...response(), status }, googleTtsModels[0].providerModel),
      ).to.throw(SpeechSynthesisError);
    }
    expect(() => parseGoogleTtsResponse(response(), googleTtsModels[1].providerModel)).to.throw(
      SpeechSynthesisError,
    );
    for (const data of ['', 'YWJj$', 'AAAA===', 'AB==']) {
      expect(() =>
        parseGoogleTtsResponse(
          { status: 'completed', output_audio: { data } },
          googleTtsModels[0].providerModel,
        ),
      ).to.throw(SpeechSynthesisError);
    }
    const empty = wave();
    empty.writeUInt32LE(0, 52);
    for (const invalid of [wave().subarray(0, 58), empty])
      expect(() => validateWave(invalid)).to.throw(SpeechSynthesisError);
    for (const invalid of [
      Buffer.alloc(0),
      Buffer.from('<html>failure</html>'),
      Buffer.alloc(32 * 1024 * 1024 + 1),
    ]) {
      await assert.rejects(inspector.inspect(invalid), SpeechSynthesisError);
    }
  });

  it('preserves unknown legacy binary formats without calling them MP3', async () => {
    expect((await inspector.inspect(Buffer.from([1, 2, 3, 4, 5, 6]))).mimeType).to.equal(
      'application/octet-stream',
    );
  });

  it('bounds encoded bodies before SDK parsing, even without Content-Length', async () => {
    await assert.rejects(boundedGoogleResponse(new Response('12345'), 4), SpeechSynthesisError);
    expect(await (await boundedGoogleResponse(new Response('{}'), 4)).text()).to.equal('{}');
  });

  it('normalizes errors without exposing request or provider contents', () => {
    for (const [status, category] of [
      [403, 'access'],
      [429, 'quota'],
      [400, 'validation'],
      [500, 'transport'],
    ] as const) {
      const error = normalizeGoogleTtsError({
        status,
        message: 'private transcript and credential',
      });
      expect(error.category).to.equal(category);
      expect(error.message).not.to.include('private');
    }
  });

  it('the installed SDK serializes new annotations and performs zero automatic retries', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    try {
      fetch.callsFake(async (input) => {
        const request = input as Request;
        const body = await request.json();
        expect(body).to.deep.equal(googleTtsRequest('Hello', 'Kore', undefined, 'calm'));
        return Response.json(response());
      });
      const client = new GoogleGenAI({ apiKey: 'fixture-only' });
      type Create = (
        request: ReturnType<typeof googleTtsRequest>,
        options: { maxRetries: number },
      ) => Promise<unknown>;
      const create = client.interactions.create.bind(client.interactions) as unknown as Create;
      const output = await create(googleTtsRequest('Hello', 'Kore', undefined, 'calm'), {
        maxRetries: 0,
      });
      expect(parseGoogleTtsResponse(output, googleTtsModels[0].providerModel)).to.deep.equal(
        wave(),
      );
      fetch.resetHistory();
      fetch.callsFake(async () =>
        Response.json({ error: { code: 429, message: 'fixture quota' } }, { status: 429 }),
      );
      await assert.rejects(create(googleTtsRequest('Hello'), { maxRetries: 0 }));
      expect(fetch.callCount).to.equal(1);
    } finally {
      fetch.restore();
    }
  });
});
