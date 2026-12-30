import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import WebSocket from 'ws';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceModel } from '../../../../../src/core/domain/models/voice/VoiceSession.js';
import {
  XAI_VOICE_3,
  xaiRealtimeModels,
} from '../../../../../src/core/infrastructure/ai/llm/providers/xai/realtime/XAIRealtimeConfig.js';
import { realtimeConnection } from '../../../../../src/infrastructure/code/speech/providers/RealtimeConnection.js';

const format = { type: 'audio/pcm', rate: 24000 };
const bytes = Buffer.from([42, 0, 1, 0]);
const audio = bytes.toString('base64');

function setup(providerModel = XAI_VOICE_3, connecting = false) {
  const model: VoiceModel = {
    id: 'xai:' + providerModel,
    provider: 'xai',
    providerModel,
    runtime: 'realtime',
    displayName: 'Grok Voice',
    protocolVersion: 0,
    websocketRoute: '/realtime',
    voices: [],
    defaultVoice: 'eve',
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    capabilities: {
      continuousAudio: true,
      delegatedWork: true,
      textContext: true,
      assistantRecording: true,
      fullCallRecording: false,
    },
    availability: { configured: true, access: 'unverified' },
  };
  const clock = sinon.useFakeTimers();
  const config = { getString: sinon.stub().returns('offline') };
  const sink = {
    ready: sinon.spy(),
    transcript: sinon.spy(),
    sound: sinon.spy(),
    interrupt: sinon.spy(),
    end: sinon.spy(),
    missedSpeech: sinon.spy(),
  };
  const socket = Object.assign(new EventEmitter(), {
    readyState: connecting ? WebSocket.CONNECTING : WebSocket.OPEN,
    bufferedAmount: 0,
    send: sinon.spy(),
    close: sinon.spy(),
    terminate: sinon.spy(),
  });
  const open = sinon.stub().returns(socket);
  const call = realtimeConnection(
    config as unknown as ConfigService,
    model,
    'eve',
    'Discuss the task.',
    sink,
    true,
    open as unknown as typeof WebSocket,
  );
  const receive = (type: string, fields: object = {}) =>
    socket.emit('message', JSON.stringify({ type, ...fields }));
  const write = (index: number) => JSON.parse(socket.send.getCall(index).args[0]);
  if (!connecting) socket.emit('open');
  return { clock, call, config, socket, sink, open, receive, write };
}

function rejected(statusCode = 403) {
  const fixture = setup(XAI_VOICE_3, true);
  const response = Object.assign(new EventEmitter(), { statusCode, complete: false, destroy: sinon.spy() });
  fixture.socket.emit('unexpected-response', {}, response);
  const chunk = (text: string) => response.emit('data', Buffer.from(text));
  const end = () => {
    response.complete = true;
    response.emit('end');
    response.emit('close');
  };
  return { ...fixture, response, chunk, end };
}

describe('xAI Code realtime transport', () => {
  afterEach(() => sinon.restore());

  for (const reason of ['Insufficient credits', 'The account has reached its monthly spending limit']) {
    it('reports an xAI billing rejection without disclosing account details for ' + reason, () => {
      const { clock, response, chunk, end, socket, sink } = rejected();
      chunk('{"error":"Private account data. ' + reason.slice(0, -3));
      chunk(reason.slice(-3) + '"}');
      sinon.assert.notCalled(sink.end);
      end();
      socket.emit('error', new Error('Handshake terminated'));
      socket.emit('close', 1006);
      sinon.assert.calledOnceWithExactly(sink.end, true, 'credits');
      sinon.assert.notCalled(sink.transcript);
      sinon.assert.notCalled(socket.send);
      sinon.assert.calledOnce(socket.terminate);
      sinon.assert.calledOnce(response.destroy);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('keeps an unrelated 403 generic even if the help text mentions credits', () => {
    const { chunk, end, sink } = rejected();
    chunk('Model access denied. No credit card required. Check your credits or billing settings.');
    end();
    sinon.assert.calledOnceWithExactly(sink.end, true);
  });

  it('does not read other HTTP rejections', () => {
    const { response, clock, sink } = rejected(401);
    assert.equal(response.listenerCount('data'), 0);
    sinon.assert.calledOnce(response.destroy);
    sinon.assert.calledOnceWithExactly(sink.end, true);
    assert.equal(clock.countTimers(), 0);
  });

  for (const reason of ['timeout', 'aborted', 'error', 'close', 'oversize', 'hangup', 'truncated']) {
    it('discards the unfinished xAI rejection on ' + reason, () => {
      const { call, clock, socket, response, chunk, sink, end } = rejected();
      chunk('Insufficient credits');
      if (reason === 'timeout') clock.tick(1500);
      else if (reason === 'oversize') chunk('x'.repeat(4096));
      else if (reason === 'hangup') call.close();
      else if (reason === 'truncated') response.emit('end');
      else response.emit(reason);
      sinon.assert.calledOnce(response.destroy);
      end();
      response.emit('error', new Error('Late response error'));
      call.close();
      sinon.assert.calledOnceWithExactly(sink.end, reason !== 'hangup');
      sinon.assert.calledOnce(socket.terminate);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('retains both older pins and enables the new version only by selection', () => {
    assert.deepEqual(
      xaiRealtimeModels.slice(0, 2).map((model) => model.id),
      ['grok-voice-think-fast-1.0', 'grok-voice-fast-1.0'],
    );
    assert.ok(xaiRealtimeModels.some((model) => model.id === 'grok-voice-3.0'));
    const { open, config, call, receive, write, sink } = setup();
    sinon.assert.calledOnceWithExactly(config.getString, 'ai.llm.providers.xai.apiKey');
    sinon.assert.calledOnceWithExactly(open, 'wss://api.x.ai/v1/realtime?model=grok-voice-3.0', {
      headers: { Authorization: 'Bearer offline' },
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: false,
      handshakeTimeout: 12000,
    });
    assert.deepEqual(write(0), {
      type: 'session.update',
      session: {
        voice: 'eve',
        instructions: 'Discuss the task.',
        tools: [],
        turn_detection: { type: 'server_vad' },
        audio: { input: { format }, output: { format } },
      },
    });
    receive('session.created');
    sinon.assert.notCalled(sink.ready);
    receive('session.updated');
    sinon.assert.calledOnce(sink.ready);
    call.write(bytes);
    assert.deepEqual(write(1), { type: 'input_audio_buffer.append', audio });
    call.close();
  });

  it('keeps normal speech intact but suppresses guessed confirmations and duplicate instructions', () => {
    const { call, socket, receive, sink, clock } = setup();
    receive('session.updated');
    const final = 'conversation.item.input_audio_transcription.completed';
    receive('input_audio_buffer.speech_started', { item_id: 'a' });
    receive('input_audio_buffer.speech_stopped');
    receive('response.created');
    receive('response.output_audio.delta', { delta: audio });
    sinon.assert.notCalled(sink.sound);
    receive(final, { item_id: 'a', transcript: 'Hello' });
    sinon.assert.calledOnceWithExactly(sink.sound, bytes);
    receive('response.output_audio_transcript.done', { transcript: 'Hi' });
    receive('response.done');
    sinon.assert.calledWithExactly(sink.transcript, 'assistant', 'Hi');

    const command = { item_id: 'b', transcript: 'Code task. Run the tests.' };
    receive('input_audio_buffer.speech_started', command);
    receive('conversation.item.input_audio_transcription.updated', command);
    receive('input_audio_buffer.speech_stopped');
    receive('response.created');
    receive('response.output_audio.delta', { delta: audio });
    receive(final, command);
    receive(final, command);
    receive('response.output_audio_transcript.done', { transcript: 'Already done' });
    receive('response.done');
    clock.tick(3000);
    sinon.assert.calledTwice(sink.interrupt);
    sinon.assert.calledOnce(sink.sound);
    sinon.assert.calledOnce(socket.send);
    assert.deepEqual(
      sink.transcript.getCalls().map((c) => c.args.slice(0, 2)),
      [
        ['user', 'Hello'],
        ['assistant', 'Hi'],
        ['user', command.transcript],
      ],
    );
    call.close();
  });

  it('speaks verified receipts in order without rewriting session instructions or prompting the model', () => {
    const { clock, call, socket, receive, write, sink } = setup();
    receive('session.updated');
    const text = 'Decision pending. Say "approve blue star" or review on screen.';
    call.notify?.(text);
    clock.tick(450);
    assert.deepEqual(write(1), {
      type: 'conversation.item.create',
      item: {
        type: 'force_message',
        role: 'assistant',
        interruptible: true,
        content: [{ type: 'output_text', text }],
      },
    });
    receive('response.created');
    receive('response.output_audio.delta', { delta: audio });
    receive('response.output_audio_transcript.done', { transcript: text });
    call.notify?.('Work resumed.');
    clock.tick(2000);
    sinon.assert.calledTwice(socket.send);
    receive('response.done');
    clock.tick(450);
    assert.equal(write(2).item.content[0].text, 'Work resumed.');
    receive('response.done');
    clock.tick(90_000);
    sinon.assert.calledThrice(socket.send);
    sinon.assert.calledOnceWithExactly(sink.sound, bytes);
    sinon.assert.calledOnceWithExactly(sink.transcript, 'assistant', text);
    sinon.assert.notCalled(sink.end);
    call.close();
    assert.equal(clock.countTimers(), 0);
  });

  it('keeps the acknowledgement and restoration sequence for legacy versions', () => {
    const { clock, call, receive, write, sink } = setup('grok-voice-fast-1.0');
    receive('session.updated');
    call.notify?.('Work started.');
    clock.tick(450);
    assert.equal(write(1).type, 'session.update');
    receive('session.updated');
    assert.equal(write(2).item.type, 'message');
    assert.equal(write(3).type, 'response.create');
    receive('response.done');
    assert.deepEqual(write(4), write(0));
    receive('session.updated');
    sinon.assert.calledOnce(sink.ready);
    call.close();
  });

  for (const termination of ['error', 'hangup', 'stall']) {
    it('closes once and cancels queued notices on ' + termination, () => {
      const { call, clock, receive, socket, sink } = setup();
      receive('session.updated');
      call.notify?.('First');
      clock.tick(450);
      call.notify?.('Next');
      if (termination === 'error') receive('error', { error: { message: 'Insufficient credits' } });
      if (termination === 'hangup') call.close();
      clock.tick(90_000);
      receive('response.done');
      receive('response.output_audio.delta', { delta: audio });
      socket.emit('close');
      call.close();
      sinon.assert.calledOnceWithExactly(sink.end, termination !== 'hangup');
      sinon.assert.calledOnce(socket.close);
      sinon.assert.calledTwice(socket.send);
      sinon.assert.notCalled(sink.sound);
      assert.equal(clock.countTimers(), 0);
    });
  }
});
