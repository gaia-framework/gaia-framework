import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import type WebSocket from 'ws';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { MetaLiveConnection } from './MetaLiveConnection.js';
import { META_LIVE_MODEL } from './MetaLiveConfig.js';

class Socket extends EventEmitter {
  readonly sent: string[] = [];
  readyState = 1;
  bufferedAmount = 0;

  send(json: string, done: () => void) {
    this.sent.push(json);
    done();
  }

  close() {
    this.readyState = 3;
    this.emit('close', 1000);
  }

  event(type: string, fields = {}) {
    this.emit('message', JSON.stringify({ event_id: 'evt', type, message: { type, ...fields } }));
  }

  messages(type: string) {
    return this.sent.map(frame => JSON.parse(frame)).filter(event => event.type === type).map(event => event.message);
  }
}

function setup(hosted = false) {
  const socket = new Socket();
  const events: VoiceProviderEvent[] = [];
  const abort = new AbortController();
  const model = 'muse-ember-1.1';
  const connection = new MetaLiveConnection({
    key: 'private', endpointingDelayMs: 400, responsesModel: model, reasoningEffort: 'medium',
    maxOutputTokens: 2048,
  }, {
    model: META_LIVE_MODEL, voice: 'jade', instructions: 'Test', history: [{ role: 'user', text: 'Hello' }],
    signal: abort.signal,
    responsesPlan: hosted ? { model, instructions: 'Use GAIA.', functions: [] } : undefined,
  }, event => events.push(event), () => socket as unknown as WebSocket);
  socket.emit('open');
  const session = JSON.parse(socket.sent[0]).session;
  const ready = () => socket.event('session.created', { session: { ...session, model: META_LIVE_MODEL, id: 's' } });
  return { socket, events, abort, connection, session, ready };
}

describe('Muse Realtime Voice worker', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => { clock = sinon.useFakeTimers(); });
  afterEach(() => clock.restore());

  it('uses the authenticated first frame, preserves history and waits for the selected mode', async () => {
    const { socket, events, session, connection, ready } = setup();
    assert.equal(JSON.parse(socket.sent[0]).authorization.access_token, 'private');
    assert.deepEqual(session.preseeded_history, [{ role: 'user', text: 'Hello' }]);
    assert.deepEqual(session.delegation, { type: 'CLIENT' });
    assert.match(session.delegation_instructions, /explicit tool requests/);
    assert.equal(session.max_output_tokens, 2048);
    assert.equal(session.audio.input.turn_detection.vad_settings.endpointing_delay_ms, 400);
    connection.appendAudio(Buffer.alloc(1920, 2));
    clock.tick(100);
    assert.equal(socket.sent.length, 1);

    ready();
    assert.equal(events[0].type, 'ready');
    connection.appendAudio(Buffer.alloc(1920, 4));
    clock.tick(40);
    connection.appendAudio(Buffer.alloc(1920, 5));
    connection.setMicrophoneMuted(true, 'mute-1');
    connection.appendAudio(Buffer.alloc(1920, 6));
    clock.tick(40);
    const audio = socket.messages('input_audio_buffer.append');
    assert.equal(audio[0].audio, Buffer.alloc(1920, 4).toString('base64'));
    assert.equal(audio[1].audio, Buffer.alloc(1920).toString('base64'));
    assert.ok(!socket.sent.slice(1).join('').includes('private'));

    await connection.close();
    const count = socket.sent.length;
    clock.tick(40_000);
    assert.equal(socket.sent.length, count);
    assert.equal(events.filter(event => event.type === 'closed').length, 1);
    assert.equal(events.filter(event => event.type === 'usage' && event.final).length, 1);
  });

  it('advertises a single hosted plan and waits for an authorized function proposal', () => {
    const { socket, session, ready, events, abort } = setup(true);
    assert.equal(session.delegation.type, 'RESPONSES');
    assert.equal(session.delegation_instructions, undefined);
    assert.equal(session.delegation.responses.model, 'muse-ember-1.1');
    assert.equal(session.delegation.responses.reasoning.effort, 'medium');
    ready();
    socket.event('conversation.delegation.created', { delegation_id: 'a' });
    assert.equal(events.some(event => event.type === 'delegation'), false);
    abort.abort();
    assert.equal(socket.readyState, 3);
  });

  it('routes a delegation once, keeps private instructions local and announces later decisions', () => {
    const { socket, events, connection, ready } = setup();
    ready();
    socket.event('input_audio_buffer.speech_started', { item_id: 'u', audio_start_ms: 1 });
    socket.event('input_audio_buffer.speech_stopped', { item_id: 'u', audio_end_ms: 320 });
    socket.event('conversation.item.input_audio_transcription.completed', { item_id: 'u', transcript: 'Calculate.' });
    socket.event('conversation.delegation.created', { delegation_id: 'opaque' });
    socket.event('conversation.delegation.created', { delegation_id: 'opaque' });
    const tasks = events.filter(event => event.type === 'delegation');
    assert.equal(tasks.length, 1);
    const [task] = tasks;
    assert.equal(task.offsetMs, 320);
    assert.ok(task.id.startsWith('function:') && !task.id.includes('opaque'));

    for (let index = 0; index < 2; index++)
      connection.appendContext('commentary', 'private', task.id, 'approval:1', { task: 't', speech: 'Do you approve?' });

    connection.appendContext('commentary', 'private', task.id, 'result:1', { task: 't', speech: 'Declined.' });
    const items = socket.messages('conversation.item.create').map(message => message.item);
    assert.equal(items.length, 2);
    assert.equal(items[0].role, 'delegation_output');
    assert.equal(items[0].delegation_id, 'opaque');
    assert.equal(items[0].content[0].text, 'Do you approve?');
    assert.equal(items[1].role, 'developer');
    assert.ok(items[1].content[0].text.includes('Declined.'));
    assert.equal(socket.messages('response.create').length, 2);
    assert.ok(!socket.sent.slice(1).join('').includes('private'));
  });

  it('keeps a previous task result out of an interruption until Muse takes the new turn', () => {
    const { socket, events, connection, ready } = setup();
    ready();
    socket.event('conversation.delegation.created', { delegation_id: 'old' });
    const [task] = events.filter(event => event.type === 'delegation');
    socket.event('input_audio_buffer.speech_started', { item_id: 'next' });
    for (let i = 0; i < 2; i++) {
      connection.appendContext('commentary', 'private', task.id, 'result:1', { task: 'old', speech: 'Cloudy.' });
    }
    socket.event('conversation.item.input_audio_transcription.failed', { item_id: 'older' });
    socket.event('input_audio_buffer.speech_stopped', { item_id: 'next' });
    assert.equal(socket.messages('conversation.item.create').length, 0);
    assert.ok(!events.some(event => event.type === 'ack'));

    socket.event('response.created', { response: { id: 'new' } });
    socket.event('conversation.delegation.created', { delegation_id: 'new' });
    const updates = socket.messages('conversation.item.create');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].item.delegation_id, 'old');
    assert.equal(updates[0].item.content[0].text, 'Cloudy.');
    assert.equal(socket.messages('response.create').length, 1);
    assert.deepEqual(events.filter(event => event.type === 'ack').map(event => event.commandId), ['result:1']);
    assert.equal(events.filter(event => event.type === 'delegation').length, 2);
  });

  it('announces a rejected action without relaying any volunteered result', () => {
    const { socket, connection, ready } = setup();
    ready();
    connection.appendContext('commentary', 'private', null, 'result:1', {
      task: 't', speech: 'It was declined, but the result would be 391.', rejected: true,
    });

    const [update] = socket.messages('conversation.item.create');
    assert.ok(update.item.content[0].text.endsWith('Request declined.'));
    // The random event ID can contain "391" even when the payload is clean.
    for (const frame of socket.sent.slice(1)) {
      assert.ok(!JSON.stringify(JSON.parse(frame).message).includes('391'));
    }
  });

  it('drops unplayed and late audio on barge-in, resumes on the next response and archives only played PCM', () => {
    const { socket, events, ready } = setup();
    ready();
    const audio = (byte: number) => socket.event('response.output_audio.delta', { delta: Buffer.alloc(3840, byte).toString('base64') });
    socket.event('response.created');
    audio(1);
    socket.event('response.output_audio_transcript.done', { transcript: 'Unplayed question' });
    socket.event('response.done', { response: { status: 'completed' } });
    clock.tick(10);
    assert.ok(!events.some(event => event.type === 'transcript'));
    socket.event('input_audio_buffer.speech_started', { item_id: 'u', audio_start_ms: 40 });
    audio(2);
    socket.event('response.output_audio_transcript.done', { transcript: 'Discarded' });
    clock.tick(200);
    socket.event('input_audio_buffer.speech_stopped', { item_id: 'u', audio_end_ms: 200 });
    socket.event('response.created');
    socket.event('conversation.item.input_audio_transcription.completed', { item_id: 'u', transcript: 'Wait' });
    audio(3);
    socket.event('response.output_audio_transcript.done', { transcript: 'Okay' });
    socket.event('response.done', { response: { status: 'completed' } });
    clock.tick(90);
    assert.deepEqual(events.filter(event => event.type === 'transcript').map(e => e.text), ['Wait', 'Okay']);
    assert.deepEqual(events.filter(event => event.type === 'audio').map(e => e.pcm[0]), [1, 3, 3]);
    assert.deepEqual(events.filter(event => event.type === 'archive_audio').map(e => e.pcm[0]), [1, 3, 3]);
  });

  for (const failure of ['server_error', 'stream failure', 'lost socket']) {
    it('reports one transport loss for an idle Muse ' + failure, () => {
      const { socket, events, ready } = setup();
      ready();
      if (failure === 'server_error') socket.event('error', { error: { type: failure } });
      socket.emit('close', failure === 'lost socket' ? 1006 : 1011, Buffer.from('Cosmos Frontend stream failed'));

      const errors = events.filter(event => event.type === 'error');
      assert.equal(errors.length, 1);
      assert.equal(errors[0].transportLost, true);
      assert.equal(events.filter(event => event.type === 'closed').length, 1);
      assert.equal(clock.countTimers(), 0);
    });
  }

  for (const state of ['startup', 'hosted', 'speech', 'delegation', 'response', 'playback']) {
    it('does not replace a Muse call during ' + state, () => {
      const { socket, events, ready } = setup(state === 'hosted');
      if (state !== 'startup') ready();
      if (state === 'speech') socket.event('input_audio_buffer.speech_started', { item_id: 'user' });
      if (state === 'delegation') socket.event('conversation.delegation.created', { delegation_id: 'task' });
      if (state === 'response' || state === 'playback') socket.event('response.created');
      if (state === 'playback') {
        socket.event('response.output_audio.delta', { delta: Buffer.alloc(1920, 1).toString('base64') });
        socket.event('response.done', { response: { status: 'completed' } });
      }

      socket.event('error', { error: { type: 'server_error' } });
      const failure = events.find(event => event.type === 'error');
      assert.ok(failure?.fatal);
      assert.equal(failure.transportLost, undefined);
    });
  }

  it('keeps policy, quota and unknown failures terminal even between turns', () => {
    for (const reason of ['rate_limit_error', 'invalid_request_error', 'other', 1008, 1011]) {
      const { socket, events, ready } = setup();
      ready();
      if (typeof reason === 'number') socket.emit('close', reason, Buffer.from('private'));
      else socket.event('error', { error: { type: reason } });

      const failure = events.find(event => event.type === 'error');
      assert.ok(failure?.fatal);
      assert.equal(failure.transportLost, undefined);
      assert.ok(!JSON.stringify(events).includes('private'));
    }
  });

  it('does not accept an unrequested mode and redacts provider errors', () => {
    const { events, ready, session } = setup();
    session.delegation.type = 'RESPONSES';
    ready();
    assert.equal(events[0].type, 'error');
    const other = setup();
    other.socket.event('error', { error: { type: 'invalid_request_error', message: 'private' } });
    assert.ok(!JSON.stringify(other.events).includes('private'));
    assert.equal(other.events.at(-1)?.type, 'closed');
  });
});
