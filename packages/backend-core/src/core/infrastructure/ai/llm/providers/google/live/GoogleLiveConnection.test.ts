import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import type WebSocket from 'ws';
import type { VoiceConnectionObserver } from '../../../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { GoogleLiveConnection } from './GoogleLiveConnection.js';
import { liveVideoJpeg } from '../../../../../../../shared/utils/voice/LiveVideoJpeg.js';

class Socket extends EventEmitter {
  readonly sent: Array<Record<string, unknown>> = [];
  readyState = 1;
  bufferedAmount = 0;

  send(json: string, done: () => void) {
    this.sent.push(JSON.parse(json));
    done();
  }

  close() {
    this.readyState = 3;
    this.emit('close', 1000);
  }

  event(event_type: string, fields = {}) {
    this.emit('message', JSON.stringify({ event_type, ...fields }));
  }
}

function setup(duplex = true, video = true, observe?: VoiceConnectionObserver) {
  const sockets: Socket[] = [];
  const events: VoiceProviderEvent[] = [];
  const model = duplex ? 'gemini-live-duplex-1' : 'gemini-live-1';
  const connection = new GoogleLiveConnection({ key: 'test', video, observe }, {
    model, voice: 'Fola', instructions: 'Test', history: [{ role: 'user', text: 'Hello' }],
    signal: new AbortController().signal,
  }, event => events.push(event), () => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  const socket = sockets[0];
  socket.emit('open');
  socket.event('interaction.created', { interaction_id: 'temporary' });

  return { connection, events, socket, sockets };
}

describe('Google Live Interactions', () => {
  it('starts stateless, projects only final speaker transcripts and never exposes an interaction id', () => {
    const { socket, events } = setup();
    const create = socket.sent[0];
    assert.equal(create.store, false);
    assert.equal(create.input_mode, 'silent');
    assert.equal(create.model, 'gemini-live-duplex-1');
    assert.equal((create.generation_config as { thinking_level: string }).thinking_level, 'low');
    socket.event('output.transcript.start', { source: 'user', transcript_id: 'a' });
    socket.event('output.transcript.start', { source: 'model', transcript_id: 'b' });
    socket.event('step.delta', { text: 'private' });
    socket.event('output.transcript.delta', { transcript_id: 'a', transcription_type: 'interim', text: 'partial' });
    socket.event('output.transcript.delta', { transcript_id: 'b', transcription_type: 'final', text: 'Answer' });
    socket.event('output.transcript.stop', { transcript_id: 'b' });
    socket.event('output.transcript.delta', { transcript_id: 'a', transcription_type: 'final', text: 'Question' });
    socket.event('output.transcript.stop', { transcript_id: 'a' });
    socket.event('interaction.completed', { usage: { total_audio_seconds: 2, total_audio_video_seconds: 3 } });
    assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => [event.speaker, event.text]),
      [['assistant', 'Answer'], ['user', 'Question']]);
    assert.deepEqual(events.at(-2), { type: 'usage', seconds: 5, final: true });
    assert.doesNotMatch(JSON.stringify(events), /temporary|private|partial/);
  });

  it('forwards only a correlated delegation, ignores duplicate calls and delivers late Duplex results on request', () => {
    const { connection, socket, events } = setup();
    const call = { name: 'gaia_task', call_id: 'c1', arguments: { action: 'untrusted' } };
    socket.event('function_call', call);
    socket.event('function_call', call);
    assert.equal(events.filter(event => event.type === 'delegation').length, 1);
    assert.doesNotMatch(JSON.stringify(events), /untrusted/);
    const delegation = events.find(event => event.type === 'delegation')!;
    assert.match(delegation.id, /^function:/);
    assert.notEqual(delegation.id, 'c1');
    connection.appendContext('commentary', 'Approval needed', delegation.id, 'approval:a');
    assert.equal(socket.sent.at(-1)?.call_id, 'c1');
    assert.equal((socket.sent.at(-1)?.result as { status: string }).status, 'approval_required');
    connection.appendContext('reply', 'Completed', delegation.id, 'cmd2');
    connection.appendContext('reply', 'Second task', 'c3', 'cmd3');
    assert.ok(!socket.sent.some(event => event.event_type === 'input'));
    socket.event('function_call', { name: 'gaia_task_status', call_id: 'c2' });
    assert.match(JSON.stringify(socket.sent.at(-1)), /Completed/);
    assert.deepEqual(events.filter(event => event.type === 'ack').map(event => event.commandId), ['approval:a', 'cmd2', 'cmd3']);
    socket.event('interaction.completed');
  });

  for (const duplex of [true, false]) {
    it(`uses the live model's own audio and transcript for task results (duplex ${duplex})`, () => {
      const clock = sinon.useFakeTimers();
      try {
        const { socket, connection, events } = setup(duplex);
        socket.event('function_call', { name: 'gaia_task', call_id: 'weather' });
        const delegation = events.find(event => event.type === 'delegation')!;
        clock.tick(4_000);
        connection.appendContext('commentary', 'Clear skies.', delegation.id, 'result:task:1',
          { task: 'task', speech: 'Clear skies.' });

        const result = socket.sent.at(-1)!;
        assert.equal(result.event_type, 'function_result');
        assert.equal(result.call_id, 'weather');
        assert.equal(result.name, 'gaia_task');
        assert.match(JSON.stringify(result.result), /Clear skies/);
        assert.ok(!events.some(event => event.type === 'audio' || event.type === 'transcript'));

        const speech = Buffer.alloc(960, 5);
        socket.event('output.audio.start');
        socket.event('output.audio.append', { data: speech.toString('base64') });
        socket.event('output.transcript.start', { source: 'model', transcript_id: 'answer' });
        socket.event('output.transcript.delta', {
          transcript_id: 'answer', transcription_type: 'final', text: 'The sky is clear.',
        });
        socket.event('output.transcript.stop', { transcript_id: 'answer' });
        clock.tick(100);

        assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm), [speech]);
        assert.deepEqual(events.filter(event => event.type === 'archive_audio').map(event => event.pcm), [speech]);
        assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['The sky is clear.']);
        socket.event('interaction.completed');
      } finally {
        clock.restore();
      }
    });
  }

  it('drops repeated approval speech and captions without dropping the delivered outcome', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'task' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Approve?', delegation.id, 'approval:task');
      socket.event('function_call', { name: 'gaia_task_status', call_id: 'check' });

      const transcript = { transcript_id: 'approval', transcription_type: 'final' };
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'approval' });
      socket.event('output.transcript.delta', { ...transcript, text: 'Approve?' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
      socket.event('output.transcript.delta', { ...transcript, text: 'Repeating' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 2).toString('base64') });
      connection.appendContext('commentary', 'Denied', delegation.id, 'result:task');
      socket.event('output.transcript.delta', { ...transcript, text: 'Denied' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 3).toString('base64') });
      socket.event('output.transcript.stop', { transcript_id: 'approval' });
      clock.tick(100);

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['Approve?', 'Denied']);
      assert.equal(events.filter(event => event.type === 'interrupted').length, 1);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm[0]), [3]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('plays a complete Duplex approval without replaying a long quiet lead-in or waiting for transcript stop', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'task' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Approve this calculation?', delegation.id, 'approval:task');

      const delta = { transcript_id: 'ask', transcription_type: 'final' };
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'ask' });
      const background = Buffer.alloc(48_000);
      background.writeInt16LE(-12, 0);
      for (let i = 0; i < 7; i++) {
        socket.event('output.audio.append', { data: background.toString('base64') });
        clock.tick(1_000);
      }
      socket.event('output.transcript.delta', { ...delta, text: 'Approve this ' });
      const question = Buffer.alloc(2 * 48_000, 3);
      socket.event('output.audio.append', { data: question.toString('base64') });
      clock.tick(2_000);
      assert.ok(!events.some(event => event.type === 'audio' || event.type === 'transcript'));

      socket.event('output.transcript.delta', { ...delta, text: 'calculation?' });
      clock.tick(250);
      const ending = Buffer.alloc(9_600, 4);
      socket.event('output.audio.append', { data: ending.toString('base64') });
      clock.tick(500);
      assert.ok(events.some(event => event.type === 'audio' && event.pcm[0] === 3));
      clock.tick(2_300);
      socket.event('output.transcript.stop', { transcript_id: 'ask' });
      const captions = events.filter(event => event.type === 'transcript');
      assert.deepEqual(captions.map(event => event.text), ['Approve this calculation?']);
      assert.equal(captions[0].startMs, 9_500);
      assert.equal(captions[0].endMs, 11_900);
      const recorded = Buffer.concat(events.filter(event => event.type === 'archive_audio').map(event => event.pcm));
      assert.deepEqual(recorded, Buffer.concat([background.subarray(-9_600), question, ending]));
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('stops released approval audio when a spoken correction starts before playout finishes', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'calc' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Approve?', delegation.id, 'approval:calc');
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'ask' });
      socket.event('output.audio.append', { data: Buffer.alloc(48_000, 3).toString('base64') });
      socket.event('output.transcript.delta', { transcript_id: 'ask', transcription_type: 'final', text: 'Approve?' });
      socket.event('output.transcript.stop', { transcript_id: 'ask' });
      clock.tick(100);
      const played = events.filter(event => event.type === 'audio').length;
      assert.ok(played > 0);

      socket.event('output.transcript.start', { source: 'user', transcript_id: 'correction' });
      clock.tick(1_000);
      assert.equal(events.filter(event => event.type === 'interrupted').length, 1);
      assert.equal(events.filter(event => event.type === 'audio').length, played);
      assert.equal(events.filter(event => event.type === 'archive_audio').length, played);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('withholds a guessed answer from playback, captions and recordings until a real decision', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'task' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Approve this calculation?', delegation.id, 'approval:task');
      socket.event('function_call', { name: 'gaia_task_status', call_id: 'check' });

      const speak = (id: string, value: number, ...parts: string[]) => {
        socket.event('output.transcript.start', { source: 'model', transcript_id: id });
        for (const text of parts) {
          socket.event('output.audio.append', { data: Buffer.alloc(960, value).toString('base64') });
          socket.event('output.transcript.delta', { transcript_id: id, transcription_type: 'final', text });
          clock.tick(50);
        }
        socket.event('output.transcript.stop', { transcript_id: id });
        clock.tick(100);
      };

      speak('guess', 1, 'The result is ', '391.', ' Want to hear more?');
      speak('inferred', 1, 'The result is 391, right?');
      speak('filler', 2, 'Still checking.');
      assert.ok(!events.some(event => ['audio', 'archive_audio', 'transcript'].includes(event.type)));
      speak('question', 3, 'Approve this ', 'calculation?');
      socket.event('output.transcript.start', { source: 'user', transcript_id: 'caller' });
      socket.event('output.transcript.delta', { transcript_id: 'caller', transcription_type: 'final', text: 'Yes' });
      socket.event('output.transcript.stop', { transcript_id: 'caller' });
      speak('assumed', 5, 'Already done.');
      connection.appendContext('commentary', 'The result is 391.', delegation.id, 'result:task');
      speak('verified', 4, 'The result is 391.');

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text),
        ['Approve this calculation?', 'Yes', 'The result is 391.']);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm[0]), [3, 3, 4]);
      assert.deepEqual(events.filter(event => event.type === 'archive_audio').map(event => event.pcm[0]), [3, 3, 4]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('never plays an unsolicited answer appended to a confirmed Duplex rejection', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'task' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Declined by the caller.', delegation.id, 'result:calc',
        { task: 'calc', speech: 'That task was rejected.', rejected: true });

      const reply = socket.sent.at(-1)?.result as { content: string };
      assert.equal(reply.content, 'Request declined.');
      for (const text of ['Request declined. For reference, that makes 391.', 'Request declined.', '391.']) {
        socket.event('output.transcript.start', { source: 'model', transcript_id: 'decline' });
        socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
        socket.event('output.transcript.delta', { transcript_id: 'decline', transcription_type: 'final', text });
        socket.event('output.transcript.stop', { transcript_id: 'decline' });
        clock.tick(50);
      }

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['Request declined.']);
      assert.equal(events.filter(event => event.type === 'audio').length, 1);
      assert.equal(events.filter(event => event.type === 'archive_audio').length, 1);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('keeps a Duplex transcript open across muted filler and the spoken tool answer', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('function_call', { name: 'gaia_task', call_id: 'weather' });
      const delegation = events.find(event => event.type === 'delegation')!;
      clock.tick(4_000);

      const transcript = { transcript_id: 'ongoing', transcription_type: 'final' };
      socket.event('output.transcript.start', { source: 'model', transcript_id: transcript.transcript_id });
      socket.event('output.transcript.delta', { ...transcript, text: 'Still waiting...' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
      clock.tick(100);

      connection.appendContext('commentary', 'Clear skies.', delegation.id, 'result:weather:1');
      const answer = Buffer.alloc(960, 2);
      socket.event('output.audio.append', { data: answer.toString('base64') });
      socket.event('output.transcript.delta', { ...transcript, text: 'Clear skies.' });
      socket.event('output.transcript.stop', { transcript_id: transcript.transcript_id });
      clock.tick(100);

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['Clear skies.']);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm), [answer]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('discards interrupted captions without unmuting guesses about a pending request', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, events } = setup();
      const transcript = { transcript_id: 'old', transcription_type: 'final' };
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'old' });
      socket.event('output.transcript.delta', { ...transcript, text: 'Stale text' });
      socket.event('output.interrupted');
      socket.event('function_call', { name: 'gaia_task', call_id: 'weather' });
      socket.event('output.interrupted');
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'guess' });
      socket.event('output.transcript.delta', { ...transcript, transcript_id: 'guess', text: 'Sunshine.' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
      socket.event('output.transcript.stop', { transcript_id: 'guess' });
      socket.event('output.transcript.start', { source: 'user', transcript_id: 'caller' });
      socket.event('output.transcript.delta', { ...transcript, transcript_id: 'caller', text: 'Change of plans.' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 2).toString('base64') });
      clock.tick(100);

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['Change of plans.']);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm[0]), [2]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('keeps result audio that arrives after its complete caption', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
      clock.tick(100);
      socket.event('function_call', { name: 'gaia_task', call_id: 'calculator' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', '391', delegation.id, 'result:calc');
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'answer' });
      socket.event('output.transcript.delta', { transcript_id: 'answer', transcription_type: 'final', text: '391.' });
      socket.event('output.transcript.stop', { transcript_id: 'answer' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 2).toString('base64') });
      clock.tick(100);

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['391.']);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm[0]), [1, 2]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('keeps a pre-check question, drops stale filler and plays the verified result only once', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, connection, events } = setup();
      const say = (id: string, text: string, value: number) => {
        socket.event('output.transcript.start', { source: 'model', transcript_id: id });
        socket.event('output.transcript.delta', { transcript_id: id, transcription_type: 'final', text });
        socket.event('output.audio.append', { data: Buffer.alloc(960, value).toString('base64') });
        socket.event('output.transcript.stop', { transcript_id: id });
      };
      socket.event('output.transcript.start', { source: 'model', transcript_id: 'question' });
      socket.event('output.transcript.delta', { transcript_id: 'question', transcription_type: 'final', text: 'Checking' });
      socket.event('function_call', { name: 'gaia_task', call_id: 'calculator' });
      const delegation = events.find(event => event.type === 'delegation')!;
      connection.appendContext('commentary', 'Approve?', delegation.id, 'approval:calc');
      socket.event('output.transcript.delta', { transcript_id: 'question', transcription_type: 'final', text: 'Approve?' });
      socket.event('output.audio.append', { data: Buffer.alloc(960, 1).toString('base64') });
      socket.event('output.transcript.stop', { transcript_id: 'question' });
      socket.event('function_call', { name: 'gaia_task_status', call_id: 'status' });
      say('waiting', 'Still waiting.', 2);
      clock.tick(15_000);
      socket.event('function_call', { name: 'gaia_task_status', call_id: 'renew' });
      clock.tick(7_000);
      connection.appendContext('commentary', '391', delegation.id, 'result:calc');
      say('answer', 'The result is 391.', 3);
      say('repeat', '391.', 4);
      clock.tick(100);

      assert.deepEqual(events.filter(event => event.type === 'transcript').map(event => event.text), ['Approve?', 'The result is 391.']);
      assert.deepEqual(events.filter(event => event.type === 'audio').map(event => event.pcm[0]), [1, 3]);
      assert.deepEqual(events.filter(event => event.type === 'archive_audio').map(event => event.pcm[0]), [1, 3]);
      socket.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('resamples microphone input, keeps Duplex alive with silence and drops stale output on interruption', async () => {
    const { connection, socket, events } = setup();
    connection.appendAudio(Buffer.alloc(4800, 4));
    connection.appendAudio(Buffer.alloc(960, 4));
    assert.equal(Buffer.from(String(socket.sent[1].data), 'base64').length, 3200);
    connection.setMicrophoneMuted(true, 'mute');
    connection.appendAudio(Buffer.alloc(4800, 7));
    socket.event('output.audio.append', { data: Buffer.alloc(960, 8).toString('base64') });
    await delay(210);
    assert.ok(events.some(event => event.type === 'audio'));
    assert.ok(events.some(event => event.type === 'archive_audio'));
    assert.equal(socket.sent.at(-1)?.data, Buffer.alloc(3200).toString('base64'));
    socket.event('output.audio.append', { data: Buffer.alloc(960, 7).toString('base64') });
    socket.event('output.interrupted');
    await delay(40);
    assert.equal(events.filter(event => event.type === 'audio').length, 1);
    assert.equal(events.at(-1)?.type, 'interrupted');
    const closing = connection.close();
    assert.equal(socket.sent.at(-1)?.event_type, 'interaction.complete');
    socket.event('interaction.completed');
    await closing;
  });

  it('distinguishes malformed audio from a recoverable backlog without exposing either payload', () => {
    for (const [data, code, recoverable] of [
      ['sensitive:bad_pcm', 'google_live_invalid_audio', false],
      [Buffer.alloc(8 * 48_000 + 2, 5).toString('base64'), 'google_live_audio_backlog', true],
    ] as const) {
      const { socket, events } = setup();
      socket.event('output.audio.append', { data });
      const failure = events.find(event => event.type === 'error');
      assert.equal(failure?.code, code);
      assert.equal(failure?.recoverable, recoverable);
      assert.equal(events.at(-1)?.type, 'closed');
      assert.ok(!JSON.stringify(events).includes(data));
    }
  });

  it('drains usage and existing captions but ignores new turns after hang-up', async () => {
    const { socket, connection, events } = setup(false);
    socket.event('output.transcript.start', { transcript_id: 'existing', source: 'model' });
    const closing = connection.close();

    for (const id of ['existing', 'new']) {
      socket.event('output.transcript.start', { transcript_id: id, source: 'model' });
      socket.event('output.transcript.delta', { transcript_id: id, transcription_type: 'final', text: id });
      socket.event('output.transcript.stop', { transcript_id: id });
    }
    socket.event('interaction.completed', { usage: { total_audio_seconds: 2 } });
    await closing;

    assert.deepEqual(events.filter(e => e.type === 'transcript').map(e => e.text), ['existing']);
    assert.deepEqual(events.at(-2), { type: 'usage', seconds: 2, final: true });
  });

  it('delivers reviewed replies as speech and keeps internal updates silent on Live 1', () => {
    const { socket, connection } = setup(false);

    connection.appendContext('thinking', 'Background status', null, 'status');
    assert.equal(socket.sent.at(-1)?.mode, 'silent');

    for (const kind of ['commentary', 'reply'] as const) {
      const prepared = 'The word is "sunflower".';
      connection.appendContext(kind, prepared, null, kind);

      const input = socket.sent.at(-1)!;
      assert.equal(input.event_type, 'input');
      assert.equal(input.mode, 'queue');

      const [{ text }] = input.content as { text: string }[];
      assert.match(text, /Read the following prepared GAIA message aloud/);
      assert.ok(text.endsWith(JSON.stringify(prepared)));
    }

    socket.event('interaction.completed');
  });

  it('sends typed context on Live 1, limits camera rate and never replays a frame after reconnection', () => {
    const { connection, socket, sockets, events } = setup(false);
    connection.appendContext('reply', 'New text', null, 'typed');
    assert.equal(socket.sent.at(-1)?.event_type, 'input');
    connection.appendVideo('/9j/2Q==');
    connection.appendVideo('/9j/2Q==');
    assert.equal(socket.sent.filter(event => event.event_type === 'input.video.append').length, 1);
    socket.event('interaction.requires_reconnection');
    socket.close();
    sockets[1].emit('open');
    sockets[1].event('interaction.connected', { interaction_id: 'temporary' });
    assert.deepEqual(sockets[1].sent, [{ event_type: 'interaction.connect', id: 'temporary' }]);
    assert.equal(events.filter(event => event.type === 'ready').length, 1);
    sockets[1].event('interaction.completed');
  });

  it('detaches a lingering maintenance socket and sends deferred work once after confirmation', () => {
    const clock = sinon.useFakeTimers();
    try {
      const observe = sinon.spy();
      const { connection, socket, sockets, events } = setup(false, false, observe);
      let late: ((error?: Error) => void) | undefined;
      const send = socket.send.bind(socket);
      socket.send = (json, done) => {
        late = done;
        socket.send = send;
        send(json, () => {});
      };
      connection.appendContext('reply', 'Earlier request', null, 'earlier');
      socket.event('interaction.requires_reconnection');
      clock.tick(800);
      socket.event('interaction.requires_reconnection');
      connection.appendContext('reply', 'Deferred task result', null, 'result');
      clock.tick(200);
      assert.equal(socket.sent.at(-1)?.event_type, 'interaction.disconnect');
      assert.equal(sockets.length, 2);
      const resumed = sockets[1];
      resumed.emit('open');
      assert.deepEqual(resumed.sent, [{ event_type: 'interaction.connect', id: 'temporary' }]);

      late?.(new Error('sensitive socket error'));
      socket.event('error');
      resumed.event('interaction.connected');
      clock.tick(2100);

      assert.equal(resumed.sent.length, 2);
      assert.match(JSON.stringify(resumed.sent[1]), /Deferred task result/);
      assert.deepEqual(events.filter(event => event.type === 'ack').map(event => event.commandId), ['result']);
      assert.equal(events.filter(event => event.type === 'ready').length, 1);
      assert.ok(!events.some(event => event.type === 'error'));
      assert.equal(observe.lastCall.args[1].recovered, true);
      resumed.event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('falls back to call recovery when detach stalls without opening a competing session', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { socket, sockets, events } = setup(false);
      socket.close = () => {};
      socket.event('interaction.requires_reconnection');
      clock.tick(3000);

      assert.equal(sockets.length, 1);
      const failure = events.find(event => event.type === 'error');
      assert.equal(failure?.code, 'google_live_timeout');
      assert.equal(failure?.recoverable, true);
      assert.equal(events.at(-1)?.type, 'closed');
    } finally {
      clock.restore();
    }
  });

  it('delegates abnormal loss during a drain to GAIA without exposing the close reason', () => {
    const observe = sinon.spy();
    const { socket, sockets, events } = setup(true, true, observe);
    socket.event('interaction.requires_reconnection');
    socket.readyState = 3;
    socket.emit('close', 1006, 'sensitive provider message');

    assert.equal(sockets.length, 1);
    assert.equal(observe.firstCall.args[1].wsCloseCode, 1006);
    const failure = events.find(event => event.type === 'error');
    assert.equal(failure?.recoverable, true);
    assert.equal(failure?.diagnostic?.stage, 'interaction_stream');
    assert.equal(failure?.transportLost, true);
    assert.doesNotMatch(JSON.stringify([events, observe.args]), /sensitive|temporary/);
  });

  it('distinguishes exhausted credits from an interrupted transport without leaking provider text', () => {
    const { socket, events } = setup();
    socket.event('error', { error: { message: 'Your prepayment credits are depleted. Private link.' } });
    const failure = events.find(event => event.type === 'error');
    assert.equal(failure?.code, 'google_live_credits');
    assert.equal(failure?.recoverable, false);
    assert.equal(failure?.transportLost, undefined);
    assert.doesNotMatch(JSON.stringify(events), /Private link/);
  });

  it('drops a transient wait notice during reconnection but still delivers the real Live 1 result', () => {
    const clock = sinon.useFakeTimers();
    try {
      const { connection, socket, sockets, events } = setup(false);
      socket.event('function_call', { name: 'gaia_task', call_id: 'pending' });
      const delegation = events.find(event => event.type === 'delegation')!;
      clock.tick(5_900);
      socket.event('interaction.requires_reconnection');
      socket.close();
      clock.tick(200);
      connection.appendContext('commentary', 'Complete', delegation.id, 'result:task');
      sockets[1].emit('open');
      sockets[1].event('interaction.connected', { interaction_id: 'temporary' });

      assert.deepEqual(sockets[1].sent.map(event => event.event_type), ['interaction.connect', 'function_result']);
      assert.deepEqual(events.filter(event => event.type === 'ack').map(event => event.commandId), ['result:task']);
      sockets[1].event('interaction.completed');
    } finally {
      clock.restore();
    }
  });

  it('preserves caller speech during barge-in and carries a pending task across a warm reconnect', () => {
    const { connection, socket, sockets, events } = setup(false);
    socket.event('output.transcript.start', { source: 'user', transcript_id: 'user' });
    socket.event('output.interrupted');
    socket.event('output.transcript.delta', { transcript_id: 'user', transcription_type: 'final', text: 'Please check.' });
    assert.ok(events.some(event => event.type === 'transcript' && event.text === 'Please check.'));
    socket.event('function_call', { name: 'gaia_task', call_id: 'pending' });
    socket.event('interaction.requires_reconnection');
    socket.close();
    const delegation = events.find(event => event.type === 'delegation')!;
    connection.appendContext('reply', 'First result', delegation.id, 'reply');
    sockets[1].emit('open');
    connection.appendContext('commentary', 'Second result', null, 'update');
    assert.equal(sockets[1].sent.length, 1);
    assert.ok(!events.some(event => event.type === 'ack'));
    sockets[1].event('interaction.connected', { interaction_id: 'temporary' });
    assert.deepEqual(sockets[1].sent.map(event => event.event_type), ['interaction.connect', 'function_result', 'input']);
    assert.deepEqual(events.filter(event => event.type === 'ack').map(event => event.commandId), ['reply', 'update']);
    sockets[1].event('interaction.completed');
  });

  it('rejects oversized, non-JPEG and remote inputs, respects video policy and sanitizes errors', () => {
    const { connection, socket, events } = setup(false, false);
    const jpeg = Buffer.from([255, 216, 255, 1, 255, 217]);
    assert.ok(liveVideoJpeg.safeParse(jpeg.toString('base64')).success);
    for (const data of ['https://example.com/', 'AAA=', 'data:image/jpeg;base64,/9j/2Q==',
      Buffer.concat([jpeg, Buffer.alloc(131072), jpeg]).toString('base64')])
      assert.equal(liveVideoJpeg.safeParse(data).success, false);
    connection.appendVideo(jpeg.toString('base64'));
    assert.equal(socket.sent.length, 1);
    socket.event('error', { message: 'secret' });
    assert.doesNotMatch(JSON.stringify(events), /secret/);
    assert.equal(events.at(-1)?.type, 'closed');
  });
});
