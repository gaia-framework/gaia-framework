import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { Transcriptions } from 'groq-sdk/resources/audio/transcriptions';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import OpenAISpeechToTextProvider from './OpenAISpeechToTextProvider.js';
import GroqSpeechToTextProvider from './GroqSpeechToTextProvider.js';
import { transcriptionFile } from './TranscriptionHttp.js';
import { OpenAILiveTranscriptionProvider, OpenAILiveTranscriptionSession, openAITranscriptionSessionUpdate } from './OpenAILiveTranscriptionProvider.js';
import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import { ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { RecognizeSpeechRequestSchema } from '../../../api/v1/requests/speech/RecognizeSpeechRequestSchema.js';

describe('transcription provider contracts', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let provider: OpenAISpeechToTextProvider;
  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('synthetic-key');
    provider = new OpenAISpeechToTextProvider(sandbox.createStubInstance(WinstonLoggerService), config);
  });
  afterEach(() => sandbox.restore());

  for (const name of ['', '.', '..', '...', 'folder/..', 'C:\\audio\\.']) {
    it(`uses a safe fallback for unusable upload filename ${JSON.stringify(name)}`, () => {
      expect(transcriptionFile(Buffer.from('audio'), { fileName: name }).name).to.equal('audio.mp3');
    });
  }

  it('normalizes upload metadata without altering audio bytes', async () => {
    const file = transcriptionFile(Buffer.from('audio'), { fileName: 'C:\\private\\hello\r\n".wav', mimeType: ' Audio/WAV; codecs=pcm ' });
    expect(file.name).to.equal('hello___.wav');
    expect(file.type).to.equal('audio/wav');
    expect(await file.text()).to.equal('audio');
    expect(transcriptionFile(Buffer.alloc(0), { fileName: 'a'.repeat(200) }).name).to.have.length(120);
    for (const mimeType of ['', 'invalid', 'audio/wav\r\nX-Header: injected', 'audio/']) {
      expect(transcriptionFile(Buffer.alloc(0), { mimeType }).type).to.equal('audio/mpeg');
    }
  });

  it('sanitizes Groq multipart metadata through the shared upload policy', async () => {
    config.getString.withArgs('ai.llm.providers.groq.apiKey').returns('synthetic-key');
    const create = sandbox.stub(Transcriptions.prototype, 'create').resolves({ text: 'hello' });
    const groq = new GroqSpeechToTextProvider(config);
    expect(await groq.recognizeSpeech(Buffer.from('audio'), 'groq/whisper-large-v3', {
      fileName: 'C:\\private\\hello.wav', mimeType: 'Audio/WAV; codecs=pcm',
    })).to.equal('hello');
    const file = create.firstCall.args[0].file as File;
    expect(file.name).to.equal('hello.wav');
    expect(file.type).to.equal('audio/wav');
    expect(await file.text()).to.equal('audio');
  });

  it('keeps legacy file models and defaults separate from the page defaults', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ text: 'hello' }));
    expect(await provider.recognizeSpeech(Buffer.from('audio'))).to.equal('hello');
    expect((fetch.firstCall.args[1]?.body as FormData).get('model')).to.equal('gpt-4o-transcribe');
    expect(provider.getModels().map(model => model.providerModel)).to.include.members(['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-mini-transcribe-2025-12-15', 'gpt-transcribe']);
    expect(provider.getModels().some(model => model.providerModel === 'gpt-live-transcribe')).to.equal(false);
  });

  it('serializes new plural language hints, context, filename and MIME without singular language', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ text: 'bonjour', languages: [{ code: 'fr' }] }));
    const result = await provider.transcribe(Buffer.from('audio'), 'openai/gpt-transcribe', { fileName: 'sample.wav', mimeType: 'audio/wav', languages: ['fr', 'en'], keywords: ['GAIA'], prompt: 'Synthetic test' });
    const form = fetch.firstCall.args[1]?.body as FormData;
    expect(form.get('model')).to.equal('gpt-transcribe');
    expect(form.getAll('languages[]')).to.deep.equal(['fr', 'en']);
    expect(form.has('language')).to.equal(false);
    expect(form.getAll('keywords[]')).to.deep.equal(['GAIA']);
    expect((form.get('file') as File).name).to.equal('sample.wav');
    expect((form.get('file') as File).type).to.equal('audio/wav');
    expect(result).to.deep.equal({ text: 'bonjour', languages: [{ code: 'fr' }] });
  });

  for (const [model, options] of [
    ['unknown', {}], ['groq/gpt-transcribe', {}], ['whisper-1', { keywords: ['GAIA'] }],
    ['gpt-4o-transcribe', { languages: ['en', 'fr'] }], ['gpt-transcribe', { keywords: ['bad\nterm'] }],
    ['gpt-transcribe', { languages: ['not-a-language'] }],
  ] as const) it(`rejects invalid selection/settings before upstream: ${model} ${JSON.stringify(options)}`, async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');
    const failure = await provider.transcribe(Buffer.from('audio'), model, structuredClone(options) as { keywords?: string[]; languages?: string[] }).catch(error => error);
    expect(failure).to.be.instanceOf(SpeechRecognitionError); expect(fetch.called).to.equal(false);
  });

  it('normalizes provider rejection instead of returning an error transcript', async () => {
    sandbox.stub(globalThis, 'fetch').resolves(Response.json({ error: { message: 'secret provider details' } }, { status: 429 }));
    const error = await provider.transcribe(Buffer.from('audio')).catch(error => error);
    expect(error).to.include({ statusCode: 429, category: 'rate_limit' });
    expect(error.message).not.to.contain('secret');
  });

  it('normalizes stream deltas and completion across split frames', async () => {
    const text = 'data: {"type":"transcript.text.delta","delta":"hel"}\r\n\r\ndata: {"type":"transcript.text.done","text":"hello","languages":[{"code":"en"}]}\n\n';
    const body = new ReadableStream({ start(controller) { for (const part of [text.slice(0, 13), text.slice(13)]) controller.enqueue(new TextEncoder().encode(part)); controller.close(); } });
    sandbox.stub(globalThis, 'fetch').resolves(new Response(body));
    const events = []; for await (const event of provider.streamTranscription(Buffer.from('audio'), 'gpt-transcribe')) events.push(event);
    expect(events).to.deep.equal([{ type: 'transcript.delta', delta: 'hel' }, { type: 'transcript.completed', result: { text: 'hello', languages: [{ code: 'en' }] } }]);
  });

  it('rejects incomplete streams and Whisper streaming', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response('data: {"type":"transcript.text.delta","delta":"partial"}\n\n'));
    let error: unknown;
    try { for await (const _event of provider.streamTranscription(Buffer.from('audio'), 'gpt-transcribe')) { /* consume */ } } catch (cause) { error = cause; }
    expect(error).to.be.instanceOf(SpeechRecognitionError);
    fetch.resetHistory();
    try { for await (const _event of provider.streamTranscription(Buffer.from('audio'), 'whisper-1')) { /* consume */ } } catch (cause) { expect(cause).to.be.instanceOf(SpeechRecognitionError); }
    expect(fetch.called).to.equal(false);
  });

  it('validates JSON multipart arrays, boolean streaming, limits and unknown settings', () => {
    expect(RecognizeSpeechRequestSchema.parse({ languages: '["en","fr"]', stream: 'true' })).to.deep.equal({ languages: ['en', 'fr'], stream: true });
    for (const request of [{ languages: 'en' }, { stream: 'yes' }, { temperature: '1' }, { prompt: 'a'.repeat(4097) }]) expect(RecognizeSpeechRequestSchema.safeParse(request).success).to.equal(false);
  });

  it('bounds language hints independently from the larger Google vocabulary', () => {
    expect(RecognizeSpeechRequestSchema.safeParse({ keywords: JSON.stringify(Array(1000).fill('GAIA')), languages: JSON.stringify(['en-US', 'es-419']) }).success).to.equal(true);
    for (const languages of [Array(11).fill('en'), ['a'.repeat(36)], ['']]) {
      expect(RecognizeSpeechRequestSchema.safeParse({ languages: JSON.stringify(languages) }).success).to.equal(false);
      expect(RecognizeSpeechRequestSchema.safeParse({ languages }).success).to.equal(false);
    }
    expect(RecognizeSpeechRequestSchema.safeParse({ keywords: JSON.stringify(Array(1001).fill('term')) }).success).to.equal(false);
  });

  it('keeps live models transcription-only and validates delay capability', () => {
    const provider = new OpenAILiveTranscriptionProvider(config);
    expect(provider.capability().models[0].delays).to.deep.equal(['minimal', 'low', 'medium', 'high', 'xhigh']);
    const update = openAITranscriptionSessionUpdate({ model: 'gpt-transcribe', languages: ['fr'], turnDetection: 'manual' });
    expect(update.session.type).to.equal('transcription');
    expect(update.session.audio.input.transcription).to.deep.equal({ model: 'gpt-transcribe', languages: ['fr'] });
    expect(update.session.audio.input.turn_detection).to.be.null;
    expect(JSON.stringify(update)).not.to.contain('tools');
  });

  it('rejects VAD on GPT Live Transcribe before connecting, based on live API verification', async () => {
    const live = new OpenAILiveTranscriptionProvider(config);
    expect(live.capability().models[0].turnDetections).to.deep.equal(['manual']);
    const error = await live.connect({ model: 'gpt-live-transcribe', turnDetection: 'server_vad' }, new AbortController().signal, () => undefined).catch(error => error);
    expect(error).to.include({ category: 'rejection', statusCode: 400 });
  });
});

describe('OpenAI live transcription lifecycle', () => {
  let socket: EventEmitter & { readyState: number; bufferedAmount: number; send: sinon.SinonSpy; terminate: sinon.SinonSpy };
  let session: OpenAILiveTranscriptionSession;
  let events: ProviderTranscriptionEvent[];
  const receive = (event: object) => socket.emit('message', Buffer.from(JSON.stringify(event)));
  beforeEach(async () => {
    socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, bufferedAmount: 0, send: sinon.spy(), terminate: sinon.spy() });
    events = []; session = new OpenAILiveTranscriptionSession(socket as unknown as WebSocket, event => events.push(event), 30);
    const ready = session.configure({ model: 'gpt-live-transcribe' }); socket.emit('open'); receive({ type: 'session.updated' }); await ready;
  });
  afterEach(() => session.cancel());

  it('commits once on graceful stop and drains out-of-order final results', async () => {
    session.append(new Uint8Array(4800)); session.commit();
    receive({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
    session.append(new Uint8Array(4800));
    const stopping = session.stop();
    receive({ type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: 'a' });
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'b', transcript: 'second' });
    expect(socket.terminate.called).to.equal(false);
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'first' });
    await stopping;
    expect(socket.send.args.filter(([data]) => JSON.parse(data).type === 'input_audio_buffer.commit')).to.have.length(2);
    expect(socket.terminate.calledOnce).to.equal(true);
  });

  it('does not duplicate a final or append a late partial', () => {
    receive({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'hel' });
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'hello' });
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'hello' });
    receive({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'lo' });
    expect(events.filter(event => event.type === 'transcription.final')).to.have.length(1);
    expect(events.filter(event => event.type === 'transcription.partial')).to.have.length(1);
  });

  it('handles final-before-commit ordering and VAD commits', async () => {
    session.append(new Uint8Array(4800));
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'hello' });
    receive({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
    await session.stop();
    expect(socket.send.args.filter(([data]) => JSON.parse(data).type === 'input_audio_buffer.commit')).to.have.length(0);
  });

  it('rejects malformed PCM and bounds upstream backpressure', () => {
    expect(() => session.append(new Uint8Array(3))).to.throw(SpeechRecognitionError);
    expect(() => session.append(new Uint8Array(65538))).to.throw(SpeechRecognitionError);
    socket.bufferedAmount = 524289;
    expect(() => session.append(new Uint8Array(4800))).to.throw(SpeechRecognitionError);
    expect(socket.terminate.called).to.equal(true);
  });

  it('times out a missing final without claiming success', async () => {
    session.append(new Uint8Array(4800));
    const error = await session.stop().catch(error => error);
    expect(error).to.be.instanceOf(SpeechRecognitionError);
    expect(events.some(event => event.type === 'transcription.failure' && event.code === 'speech_finalization_timeout')).to.equal(true);
  });

  it('cancels immediately while draining', async () => {
    session.append(new Uint8Array(4800)); const stopping = session.stop().catch(error => error);
    session.cancel(); expect(socket.terminate.calledOnce).to.equal(true); await stopping;
  });

  it('drains VAD finals when a racing stop commit sees an empty buffer', async () => {
    session.append(new Uint8Array(4800));
    receive({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
    session.append(new Uint8Array(4800));
    const stopping = session.stop();
    receive({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } });
    expect(socket.terminate.called).to.equal(false);
    receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'hello' });
    await stopping;
    expect(events.some(event => event.type === 'transcription.failure')).to.equal(false);
  });
});
