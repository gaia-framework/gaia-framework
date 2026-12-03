import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { FfmpegAudioProcessingService } from '../../../services/audio/FfmpegAudioProcessingService.js';
import { decodeTranscriptionWav, pcmToWav } from '../../../services/audio/TranscriptionWav.js';
import { MetaSpeechToTextProvider } from './MetaSpeechToTextProvider.js';
import { MetaLiveTranscriptionSession } from './MetaLiveTranscriptionProvider.js';
import { metaTranscriptionCapability, metaTranscriptionSettings, MetaTranscriptReducer, parseMetaFileResult } from './MetaTranscriptionProtocol.js';
import { validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import type { ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';

describe('Meta transcription', () => {
  afterEach(() => sinon.restore());
  it('advertises implemented context and permits vocabulary with turn/speaker annotations', () => {
    const model = metaTranscriptionCapability(false);
    expect(() => validateTranscriptionContext({ keywords: ['Gaia'], languages: ['en', 'fr'], timestamps: true, diarization: true }, model)).not.to.throw();
    for (const context of [{ prompt: 'unsupported' }, { mode: 'smart' as const }, { languages: ['zz'] }, { keywords: Array(101).fill('x') }]) {
      expect(() => validateTranscriptionContext(context, model)).to.throw(SpeechRecognitionError);
    }
    expect(metaTranscriptionSettings({ languages: ['en', 'zh'], diarization: true })).to.include({ mode: 'DIARIZATION' }).and.have.property('languageBias').deep.equal(['English', 'Mandarin Chinese']);
    expect(metaTranscriptionCapability(true).turnDetections).to.deep.equal(['server_vad']);
  });
  it('normalizes file annotations without inventing word timestamps', () => {
    const result = parseMetaFileResult({ transcript: 'Hello', turns: [{ turnId: 1, transcript: 'Hello', speaker: 'A', startMs: 10, endMs: 1000 }] }, { diarization: true, timestamps: true });
    expect(result.segments).to.deep.equal([{ id: 'meta-turn-1', text: 'Hello', speaker: 'A', startSeconds: 0.01, endSeconds: 1 }]);
    expect(result).not.to.have.property('words');
    expect(parseMetaFileResult({ transcript: 'Hello', turns: [] }, {})).to.deep.equal({ text: 'Hello' });
    expect(() => parseMetaFileResult({ transcript: 'Hello', turns: [{ turnId: 1, transcript: 'x', startMs: 10, endMs: 0 }] }, {})).to.throw(SpeechRecognitionError);
  });
  it('replaces partials and orders overlapping finals by turn identity', () => {
    const reducer = new MetaTranscriptReducer({ diarization: true, timestamps: true });
    reducer.receive({ type: 'speechStart', turnId: 1, audioProcessedMs: 0 });
    reducer.receive({ type: 'transcript', transcript: 'hellow' });
    reducer.receive({ type: 'transcript', transcript: 'hello' });
    reducer.receive({ type: 'speaker', label: 'A', audioProcessedMs: 900 });
    reducer.receive({ type: 'speechEnd', turnId: 1, audioProcessedMs: 1000 });
    reducer.receive({ type: 'speechStart', turnId: 2, audioProcessedMs: 1100 });
    reducer.receive({ type: 'speechComplete', turnId: 2, transcript: 'Second.', audioProcessedMs: 2000 });
    expect(() => reducer.assertComplete()).to.throw(SpeechRecognitionError);
    reducer.receive({ type: 'speechComplete', turnId: 1, transcript: 'Hello.', audioProcessedMs: 1000 });
    expect(reducer.result().text).to.equal('Hello.\nSecond.');
    expect(reducer.receive({ type: 'speechComplete', turnId: 1, transcript: 'Hello.' })).to.deep.equal([]);
    expect(reducer.result().segments?.[0].speaker).to.equal('A');
    expect(() => reducer.assertComplete()).not.to.throw();
  });
  it('serializes request JSON separately from converted WAV and sanitizes provider errors', async () => {
    const config = sinon.createStubInstance(ConfigService); config.getOptionalBoolean.returns(true); config.getOptionalString.returns('test-key'); config.getString.returns('test-key');
    const audio = sinon.createStubInstance(FfmpegAudioProcessingService); audio.toTranscriptionWav.resolves(pcmToWav(Buffer.alloc(4800)));
    const http = sinon.stub(globalThis, 'fetch').resolves(Response.json({ transcript: 'Reference', turns: [] }));
    const provider = new MetaSpeechToTextProvider(config, audio);
    expect(await provider.recognizeSpeech(Buffer.from('fixture'), undefined, { keywords: ['GAIA'] })).to.equal('Reference');
    const body = http.firstCall.args[1]?.body as FormData;
    expect(JSON.parse(await (body.get('request') as Blob).text())).to.include({ audioEncoding: 'WAV', mode: 'ENDPOINTING', model: 'muse-voice-transcribe-1.0' });
    expect((body.get('audio') as File).name).to.equal('recording.wav');
    http.resolves(new Response('PRIVATE_PROVIDER_DETAIL', { status: 429 }));
    try { await provider.transcribe(Buffer.from('x')); expect.fail('expected rejection'); }
    catch (error) { expect(String(error)).not.to.include('PRIVATE_PROVIDER_DETAIL'); expect(error).to.have.property('code', 'speech_provider_rate_limit'); }
  });
  it('converts actual finite WAV without changing 24 kHz sample count and honors cancellation', async function () {
    this.timeout(10000);
    const wav = pcmToWav(Buffer.alloc(4800));
    const converted = await decodeTranscriptionWav(wav, new AbortController().signal);
    expect(converted.readUInt32LE(24)).to.equal(24000); expect(converted.readUInt32LE(40)).to.equal(4800);
    try { await decodeTranscriptionWav(wav, AbortSignal.abort()); expect.fail('expected cancellation'); }
    catch (error) { expect(error).to.have.property('code', 'speech_recognition_cancelled'); }
  });
  it('rejects malformed audio and decoded audio beyond ten minutes', async function () {
    this.timeout(15000);
    const tooLong = Buffer.alloc(44 + 601 * 48000);
    pcmToWav(Buffer.alloc(4800)).subarray(0, 44).copy(tooLong);
    tooLong.writeUInt32LE(tooLong.length - 8, 4); tooLong.writeUInt32LE(tooLong.length - 44, 40);
    for (const input of [Buffer.from('not an audio file'), tooLong]) {
      let failure: unknown;
      try { await decodeTranscriptionWav(input, new AbortController().signal); } catch (error) { failure = error; }
      expect(failure).to.have.property('code', 'speech_request_invalid');
    }
  });
});

describe('Meta live lifecycle', () => {
  afterEach(() => sinon.restore());
  function fixture(drainMs = 100) {
    const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, bufferedAmount: 0, send: sinon.spy(), terminate: sinon.spy() });
    const events: ProviderTranscriptionEvent[] = [];
    const session = new MetaLiveTranscriptionSession(socket as unknown as WebSocket, {}, event => events.push(event), drainMs);
    const ready = session.configure('test-key'); socket.emit('open');
    const receive = (value: unknown) => socket.emit('message', Buffer.from(JSON.stringify(value)));
    return { session, socket, ready, receive, events };
  }
  it('waits for handshake, sends native PCM, and sends endStream only once', async () => {
    const f = fixture();
    expect(() => f.session.append(Buffer.alloc(4800))).to.throw(SpeechRecognitionError);
    const handshake = JSON.parse(f.socket.send.firstCall.args[0]);
    expect(handshake).to.include({ audioEncoding: 'PCM_24KHZ', zdrOverride: true });
    expect(handshake.authorization.accessToken).to.equal('Bearer test-key');
    f.receive({ sessionId: 'upstream-only' }); await f.ready;
    f.session.append(Buffer.alloc(4800)); expect(() => f.session.commit()).to.throw(SpeechRecognitionError);
    const stop = f.session.stop(); expect(f.session.stop()).to.equal(stop);
    expect(f.socket.send.lastCall.args[0]).to.equal('{"type":"endStream"}');
    f.socket.emit('close', 1000); await stop;
    expect(f.events).to.deep.equal([]); // Confirmed silent completion, not an error.
  });
  it('requires all opened turns to finalize and does not accept an arbitrary socket close', async () => {
    const f = fixture(); f.receive({ sessionId: 'x' }); await f.ready;
    f.receive({ type: 'speechStart', turnId: 1, audioProcessedMs: 0 });
    const stopped = f.session.stop().catch(error => error);
    f.socket.emit('close', 1000);
    expect(await stopped).to.be.instanceOf(Error);
    expect(f.events.at(-1)?.type).to.equal('transcription.failure');
  });
  it('drains delayed finals, retains transcript identity, and handles cancel while stopping', async () => {
    const f = fixture(); f.receive({ sessionId: 'x' }); await f.ready;
    f.session.append(Buffer.from([1, 0]));
    f.receive({ type: 'speechStart', turnId: 1, audioProcessedMs: 0 });
    const stopped = f.session.stop();
    f.receive({ type: 'speechComplete', turnId: 1, transcript: 'Hello.', audioProcessedMs: 1000 });
    f.socket.emit('close', 1000); await stopped;
    expect(f.events.at(-1)).to.include({ type: 'transcription.final', text: 'Hello.', itemId: 'meta-turn-1' });
    const cancelled = fixture(); cancelled.receive({ sessionId: 'y' }); await cancelled.ready;
    const pending = cancelled.session.stop().catch(error => error); cancelled.session.cancel();
    expect(await pending).to.be.instanceOf(Error); expect(cancelled.socket.terminate.calledOnce).to.equal(true);
  });
  it('bounds frames, ingress pacing and upstream backpressure', async () => {
    const f = fixture(); f.receive({ sessionId: 'x' }); await f.ready;
    expect(() => f.session.append(Buffer.alloc(3))).to.throw(SpeechRecognitionError);
    f.socket.bufferedAmount = 96000; expect(() => f.session.append(Buffer.alloc(4800))).to.throw(SpeechRecognitionError);
    f.socket.bufferedAmount = 0; f.session.append(Buffer.alloc(60000));
    expect(() => f.session.append(Buffer.alloc(60000))).to.throw(SpeechRecognitionError); f.session.cancel();
  });
  it('suppresses hallucinated text only for exact digital silence, never quiet nonzero PCM', async () => {
    for (const sample of [0, 1]) {
      const f = fixture(); f.receive({ sessionId: 'x' }); await f.ready;
      f.session.append(Buffer.from([sample, 0]));
      f.receive({ type: 'speechStart', turnId: 0, audioProcessedMs: 0 });
      f.receive({ type: 'transcript', transcript: 'quiet speech', audioProcessedMs: 1 });
      f.receive({ type: 'speechComplete', turnId: 0, transcript: 'quiet speech', audioProcessedMs: 1 });
      expect(f.events.at(-1)).to.include({ text: sample ? 'quiet speech' : '' });
      const stop = f.session.stop(); f.socket.emit('close', 1000); await stop;
    }
  });
  it('times out setup and ignores stale events after cancellation', async () => {
    const clock = sinon.useFakeTimers();
    const f = fixture(); const ready = f.ready.catch(error => error);
    await clock.tickAsync(10000);
    expect(await ready).to.be.instanceOf(Error); expect(f.socket.terminate.calledOnce).to.equal(true);
    const before = f.events.length;
    f.receive({ sessionId: 'late' }); f.receive({ type: 'speechStart', turnId: 0, audioProcessedMs: 0 });
    expect(f.events).to.have.length(before);
    const cancelled = fixture(); const pending = cancelled.ready.catch(error => error);
    cancelled.session.cancel(); expect(await pending).to.be.instanceOf(Error);
    await clock.tickAsync(10000); expect(cancelled.events).to.deep.equal([]);
  });
  it('rejects a drain deadline instead of inferring completion from silence', async () => {
    const clock = sinon.useFakeTimers(); const f = fixture(); f.receive({ sessionId: 'x' }); await f.ready;
    f.session.append(Buffer.from([1, 0]));
    f.receive({ type: 'speechStart', turnId: 0, audioProcessedMs: 0 });
    f.receive({ type: 'transcript', transcript: 'unfinished', audioProcessedMs: 0 });
    const stop = f.session.stop().catch(error => error); await clock.tickAsync(100);
    expect(await stop).to.have.property('code', 'speech_finalization_timeout');
    expect(f.socket.terminate.calledOnce).to.equal(true);
  });
});
