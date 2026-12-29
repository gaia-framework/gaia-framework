import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { GoogleSpeechToTextProvider, googleFileTranscriptionConfig, parseGoogleTranscription, VertexSpeechToTextProvider } from './GoogleSpeechToTextProvider.js';
import { GoogleLiveTranscriptionProvider, GoogleLiveTranscriptionSession, googleLiveTranscriptionSetup, VertexLiveTranscriptionProvider } from './GoogleLiveTranscriptionProvider.js';
import { TranscriptionPcmResampler } from './TranscriptionPcmResampler.js';
import { validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';

describe('Google transcription', () => {
  afterEach(() => sinon.restore());
  function provider() {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.returns('synthetic-key');
    return new GoogleSpeechToTextProvider(config, sinon.createStubInstance(WinstonLoggerService));
  }

  it('advertises the new recording and live models on the Gemini Developer API', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('synthetic-key');
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const googleFile = new GoogleSpeechToTextProvider(config, logger);
    const googleLive = new GoogleLiveTranscriptionProvider(config);
    const vertexFile = new VertexSpeechToTextProvider(config, logger);
    const vertexLive = new VertexLiveTranscriptionProvider(config);

    expect(googleFile.getModels().map(model => model.id)).to.deep.equal([
      'google/gemini-3.5-transcribe', 'google/gemini-transcribe-1',
    ]);
    expect(googleLive.capability().models.map(model => model.id)).to.deep.equal([
      'google/gemini-3.5-transcribe-live', 'google/gemini-transcribe-live-1',
    ]);
    expect(vertexFile.getTranscriptionCapabilities().models.map(model => model.id)).to.deep.equal([
      'vertex/gemini-3.5-transcribe',
    ]);
    expect(vertexLive.capability().models.map(model => model.id)).to.deep.equal([
      'vertex/gemini-3.5-transcribe-live',
    ]);
  });

  it('gates Google-only settings and conflicting annotations before network calls', () => {
    const model = provider().getTranscriptionCapabilities().models[0];
    expect(() => validateTranscriptionContext({ languages: ['en-US', 'es-419'], keywords: Array(1000).fill('GAIA'), mode: 'smart' }, model)).not.to.throw();
    for (const options of [{ prompt: 'unsupported' }, { languages: ['not_a_locale'] }, { keywords: Array(1001).fill('term') }, { mode: 'smart' as const, timestamps: true }, { keywords: ['GAIA'], diarization: true }]) {
      expect(() => validateTranscriptionContext(options, model)).to.throw(SpeechRecognitionError);
    }
    expect(googleFileTranscriptionConfig({ languages: ['en-us'], diarization: true, timestamps: true })).to.deep.equal({ language_codes: ['en-US'], mode: { type: 'verbatim', diarization_mode: 'speaker', timestamp_granularities: ['word'] } });
    expect(googleLiveTranscriptionSetup({ model: 'gemini-3.5-transcribe-live', turnDetection: 'manual', mode: 'smart' })).to.deep.equal({ setup: { model: 'models/gemini-3.5-transcribe-live', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { mode: 'SMART' }, realtimeInputConfig: { automaticActivityDetection: { disabled: true } } } });
  });
  it('preserves word and speaker annotations, rejecting malformed results', () => {
    expect(parseGoogleTranscription({ status: 'completed', steps: [{ content: [{ type: 'text', text: 'Hello', annotations: [{ type: 'word_info', text: 'Hello', speaker: 'speaker_1', start_offset: '0.12s', end_offset: '0.6s' }] }] }] })).to.deep.equal({ text: 'Hello', words: [{ text: 'Hello', speaker: 'speaker_1', startSeconds: 0.12, endSeconds: 0.6 }] });
    for (const value of [{ status: 'failed' }, { status: 'completed' }, { status: 'completed', steps: [{ content: [{ type: 'text', text: '', annotations: [{ type: 'word_info', text: 'a', start_offset: 'NaNs' }] }] }] }]) expect(() => parseGoogleTranscription(value)).to.throw(SpeechRecognitionError);
  });
  it('rejects speaker-only requests and pre-cancelled work without uploading', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    for (const options of [{ diarization: true }, { abortSignal: AbortSignal.abort() }]) {
      let rejected = false;
      try { await provider().transcribe(Buffer.from('audio'), undefined, options); } catch { rejected = true; }
      expect(rejected).to.equal(true);
    }
    expect(fetch.called).to.equal(false);
  });
  it('cleans up the request-owned upload after cancellation with a fresh signal', async () => {
    const abort = new AbortController(); let removed = false;
    sinon.stub(globalThis, 'fetch').callsFake(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/upload/')) return new Response('', { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/synthetic' } });
      if (url.endsWith('/synthetic')) return Response.json({ file: { uri: 'https://files.example/synthetic' } }, { headers: { 'x-goog-upload-status': 'final' } });
      if (url.includes('/interactions')) { abort.abort(); throw new DOMException('private provider detail', 'AbortError'); }
      if (init?.method === 'DELETE') { removed = true; expect(init.signal?.aborted).to.equal(false); }
      return Response.json({});
    });
    let failure: unknown;
    try { await provider().transcribe(Buffer.from('audio'), undefined, { abortSignal: abort.signal }); } catch (error) { failure = error; }
    expect(failure).to.have.property('code', 'speech_recognition_cancelled');
    expect(removed).to.equal(true);
  });
  it('serializes real SDK upload paths, store:false and request-owned cleanup', async () => {
    const calls: { url: string; body: unknown; method: string }[] = [];
    sinon.stub(globalThis, 'fetch').callsFake(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const rawBody = input instanceof Request ? await input.clone().text() : init?.body;
      const body = typeof rawBody === 'string' && rawBody ? JSON.parse(rawBody) : rawBody;
      calls.push({ url, body, method: input instanceof Request ? input.method : init?.method ?? 'GET' });
      if (url.includes('/upload/')) return new Response('', { headers: { 'x-goog-upload-url': 'https://upload.example/synthetic' } });
      if (url.endsWith('/synthetic')) return Response.json({ file: { uri: 'https://files.example/synthetic', name: 'files/synthetic' } }, { headers: { 'x-goog-upload-status': 'final' } });
      if (url.includes('/interactions')) return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Hello' }] }] });
      return Response.json({});
    });
    expect(await provider().transcribe(Buffer.from('audio'), 'google/gemini-transcribe-1', { mimeType: 'audio/wav', mode: 'smart' })).to.deep.equal({ text: 'Hello' });
    expect(calls[0].url).to.equal('https://generativelanguage.googleapis.com/upload/v1beta/files');
    const interaction = calls.find(call => call.url.includes('/interactions'))!;
    expect(interaction.body).to.include({ store: false, model: 'gemini-transcribe-1' });
    expect(interaction.body).to.have.nested.property('generation_config.transcription_config.mode.type', 'smart');
    expect(calls.at(-1)!.method).to.equal('DELETE');
    expect(calls.at(-1)!.url).to.match(/\/files\/gaia-[a-f0-9]+$/);
  });
});

describe('Google PCM resampling', () => {
  const tone = (hz: number) => {
    const buffer = Buffer.alloc(48000);
    for (let i = 0; i < 24000; i++) buffer.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * hz * i / 24000)), i * 2);
    return buffer;
  };
  const convert = (input: Buffer, chunk: number) => {
    const resampler = new TranscriptionPcmResampler(); const parts: Uint8Array[] = [];
    for (let offset = 0; offset < input.length; offset += chunk) parts.push(resampler.append(input.subarray(offset, offset + chunk)));
    parts.push(resampler.flush()); expect(resampler.flush()).to.have.length(0);
    return Buffer.concat(parts);
  };
  it('preserves sample count and exact output across arbitrary chunk boundaries', () => {
    const input = tone(1000); const whole = convert(input, input.length);
    expect(whole).to.have.lengthOf(32000);
    expect(convert(input, 134)).to.deep.equal(whole);
    expect(() => new TranscriptionPcmResampler().append(new Uint8Array(3))).to.throw(Error, 'Invalid PCM resampling input');
  });
  it('attenuates above-Nyquist audio while preserving speech-band amplitude', () => {
    const rms = (buffer: Buffer) => Math.sqrt(Array.from({ length: 15000 }, (_, i) => buffer.readInt16LE((i + 100) * 2) ** 2).reduce((a, b) => a + b, 0) / 15000);
    expect(rms(convert(tone(1000), 4800))).to.be.within(8300, 8700);
    expect(rms(convert(tone(10000), 4800))).to.be.lessThan(100);
  });
});

describe('Google live session protocol', () => {
  function fixture(drainMs = 100) {
    const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, bufferedAmount: 0, send: sinon.spy(), terminate: sinon.spy() });
    const events: ProviderTranscriptionEvent[] = [];
    const session = new GoogleLiveTranscriptionSession(socket as unknown as WebSocket, event => events.push(event), drainMs);
    const receive = (value: unknown) => socket.emit('message', Buffer.from(JSON.stringify(value)));
    const configure = async (turnDetection: 'manual' | 'server_vad' = 'manual') => { const ready = session.configure({ model: 'gemini-3.5-transcribe-live', turnDetection }); socket.emit('open'); receive({ setupComplete: {} }); await ready; };
    return { socket, session, events, receive, configure };
  }
  it('waits for setup and processes partial and final in the same message, then drains', async () => {
    const f = fixture(); expect(() => f.session.append(new Uint8Array(100))).to.throw(SpeechRecognitionError);
    await f.configure(); f.session.append(new Uint8Array(4800));
    const stopped = f.session.stop();
    f.receive({ serverContent: { interimInputTranscription: { text: 'Hel' }, inputTranscription: { text: 'Hello' }, generationComplete: true } });
    await stopped;
    expect(f.events.map(e => e.type)).to.deep.equal(['transcription.partial', 'transcription.committed', 'transcription.final']);
    expect(f.socket.send.args.map(([data]) => JSON.parse(data as string)).filter(e => e.realtimeInput?.activityEnd)).to.have.length(1);
    expect(f.socket.terminate.calledOnce).to.equal(true);
  });
  it('does not count close or an unconfirmed drain as completion', async () => {
    const f = fixture(5); await f.configure(); f.session.append(new Uint8Array(4800));
    let rejected = false;
    try { await f.session.stop(); } catch { rejected = true; }
    expect(rejected).to.equal(true); expect(f.events.at(-1)?.type).to.equal('transcription.failure');
  });
  it('queues the next manual activity until the prior final is confirmed', async () => {
    const f = fixture(); await f.configure();
    f.session.append(new Uint8Array(4800)); f.session.commit(); f.session.append(new Uint8Array(4800));
    const starts = () => f.socket.send.args.filter(([data]) => JSON.parse(data as string).realtimeInput?.activityStart).length;
    expect(starts()).to.equal(1);
    const stopped = f.session.stop();
    f.receive({ serverContent: { inputTranscription: { text: 'first' }, generationComplete: true } });
    expect(starts()).to.equal(2); expect(f.socket.terminate.called).to.equal(false);
    f.receive({ serverContent: { inputTranscription: { text: 'second' }, generationComplete: true } });
    await stopped; expect(f.events.filter(e => e.type === 'transcription.final')).to.have.length(2);
  });
  it('replaces hypotheses on one item and orders subsequent finals', async () => {
    const f = fixture(); await f.configure();
    for (const text of ['a', 'a b']) f.receive({ serverContent: { interimInputTranscription: { text } } });
    for (const text of ['a b', 'c']) f.receive({ serverContent: { inputTranscription: { text } } });
    expect(f.events.filter(e => e.type === 'transcription.partial').map(e => e.itemId)).to.deep.equal(['google-1', 'google-1']);
    const finals = f.events.filter(e => e.type === 'transcription.final');
    expect(finals.map(e => e.previousItemId)).to.deep.equal([null, 'google-1']); f.session.cancel();
  });
  it('rejects malformed frames and upstream backpressure, and cancels promptly', async () => {
    const f = fixture(); await f.configure();
    expect(() => f.session.append(new Uint8Array(3))).to.throw(SpeechRecognitionError);
    f.socket.bufferedAmount = 600000; expect(() => f.session.append(new Uint8Array(4800))).to.throw(SpeechRecognitionError);
    expect(f.socket.terminate.calledOnce).to.equal(true); f.session.cancel();
  });
  it('keeps automatic speech finalized through quiet audio without requiring generationComplete', async () => {
    const clock = sinon.useFakeTimers();
    try {
      const f = fixture(30000); await f.configure('server_vad');
      f.session.append(new Uint8Array(4800));
      f.receive({ voiceActivity: { type: 'ACTIVITY_START' } });
      f.receive({ serverContent: { inputTranscription: { text: 'confirmed speech' } } });
      f.receive({ voiceActivity: { type: 'ACTIVITY_END' } });
      for (let i = 0; i < 50; i++) f.session.append(new Uint8Array(4800));
      const stopped = f.session.stop();
      expect(f.socket.terminate.called).to.equal(false);
      await clock.tickAsync(2000); await stopped;
      expect(f.socket.terminate.calledOnce).to.equal(true);
      expect(f.events.some(e => e.type === 'transcription.failure')).to.equal(false);
    } finally { clock.restore(); }
  });
  it('drains a late speech event after Stop and does not lose a subsequent turn to an earlier final', async () => {
    const clock = sinon.useFakeTimers();
    try {
      const f = fixture(30000); await f.configure('server_vad'); f.session.append(new Uint8Array(4800));
      f.receive({ voiceActivity: { type: 'ACTIVITY_START' } });
      f.receive({ voiceActivity: { type: 'ACTIVITY_END' } });
      const stopped = f.session.stop();
      await clock.tickAsync(500);
      f.receive({ voiceActivity: { voiceActivityType: 'ACTIVITY_START' } });
      f.receive({ serverContent: { inputTranscription: { text: 'first' }, generationComplete: true } });
      f.receive({ voiceActivity: { type: 'ACTIVITY_END' } });
      await clock.tickAsync(2000);
      expect(f.socket.terminate.called).to.equal(false);
      f.receive({ serverContent: { interimInputTranscription: { text: 'seco' } } });
      f.receive({ serverContent: { inputTranscription: { text: 'second' } } });
      await stopped;
      expect(f.events.filter(e => e.type === 'transcription.final')).to.have.length(2);
    } finally { clock.restore(); }
  });
  it('does not convert silence or a missing automatic final into success', async () => {
    const clock = sinon.useFakeTimers();
    try {
      for (const partial of [false, true]) {
        const f = fixture(3000); await f.configure('server_vad'); f.session.append(new Uint8Array(4800));
        if (partial) f.receive({ serverContent: { interimInputTranscription: { text: 'unfinished' } } });
        const outcome = f.session.stop().then(() => 'complete', () => 'incomplete');
        await clock.tickAsync(3000);
        expect(await outcome).to.equal('incomplete');
      }
    } finally { clock.restore(); }
  });
  it('accepts a final arriving before its VAD events without reopening that finalized turn', async () => {
    const clock = sinon.useFakeTimers();
    try {
      const f = fixture(30000); await f.configure('server_vad'); f.session.append(new Uint8Array(4800));
      f.receive({ serverContent: { inputTranscription: { text: 'already finalized' } } });
      f.receive({ voiceActivity: { type: 'ACTIVITY_START' } });
      f.receive({ voiceActivity: { type: 'ACTIVITY_END' } });
      const stopped = f.session.stop(); await clock.tickAsync(2000); await stopped;
      expect(f.events.some(e => e.type === 'transcription.failure')).to.equal(false);
    } finally { clock.restore(); }
  });
});
