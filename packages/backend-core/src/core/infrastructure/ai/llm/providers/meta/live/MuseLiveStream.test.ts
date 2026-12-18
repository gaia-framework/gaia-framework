import assert from 'node:assert/strict';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { MuseLiveStream } from './MuseLiveStream.js';

function fixture() {
  const events: VoiceProviderEvent[] = [];
  const stream = new MuseLiveStream(event => events.push(event), () => {});
  let now = 0;
  const send = (type: string, fields = {}) => stream.handle(type, fields, now);
  const tick = (advance = 40) => stream.tick(now += advance);
  const start = (id = 'reply') => send('response.created', { response: { id } });
  const audio = (id = 'reply') => send('response.output_audio.delta', {
    response_id: id, delta: Buffer.alloc(1920, 1).toString('base64'),
  });
  const delta = (text: string, id = 'reply') =>
    send('response.output_audio_transcript.delta', { response_id: id, delta: text });
  const final = (text: string) => send('response.output_audio_transcript.done', { transcript: text });
  const done = (status = 'completed', id = 'reply') => send('response.done', { response: { id, status } });
  const captions = () => events.filter(e => e.type === 'caption_preview');
  const committed = () => events.filter(e => e.type === 'transcript');

  return { stream, send, start, audio, delta, final, done, tick, captions, committed, events };
}

describe('Muse live captions', () => {
  it('streams cumulative text on both sides and only commits the authoritative wording once', () => {
    const f = fixture();
    const item = { item_id: 'provider-input' };
    f.send('input_audio_buffer.speech_started', item);
    f.send('conversation.item.input_audio_transcription.delta', { ...item, delta: 'Yes' });
    f.tick();
    f.send('conversation.item.input_audio_transcription.delta', { ...item, delta: ' please' });
    f.tick(20);
    assert.deepEqual(f.captions().map(c => c.text), ['Yes']);
    f.tick(60);
    f.send('input_audio_buffer.speech_stopped', item);
    f.start();
    f.delta('I');
    f.audio();
    f.tick();
    assert.deepEqual(f.captions().map(c => c.text), ['Yes', 'Yes please', 'I']);
    assert.equal(f.committed().length, 0);

    f.send('conversation.item.input_audio_transcription.completed', { ...item, transcript: 'No, please stop.' });
    f.send('conversation.item.input_audio_transcription.completed', { ...item, transcript: 'Duplicate' });
    f.delta(' ');
    f.delta('will');
    f.tick(80);
    f.audio();
    f.final('I will stop.');
    f.done();
    assert.deepEqual(f.committed().map(c => c.text), ['No, please stop.']);
    f.tick();

    const previews = f.captions();
    assert.deepEqual(previews.map(c => c.text), ['Yes', 'Yes please', 'I', '', 'I will', '']);
    assert.equal(previews[0].id, previews[3].id);
    assert.equal(previews[2].id, previews[5].id);
    assert.notEqual(previews[0].id, previews[2].id);
    assert.ok(!JSON.stringify(previews).includes('provider-input'));
    assert.deepEqual(f.committed().map(c => c.text), ['No, please stop.', 'I will stop.']);
    assert.equal(f.committed()[1].completeReply, true);
  });

  it('retires interrupted questions and ignores late audio, text and completions for an older reply', () => {
    const f = fixture();
    f.start();
    f.audio();
    f.audio();
    f.delta('Do you approve?');
    f.tick();
    f.final('Do you approve?');
    f.done();
    f.send('input_audio_buffer.speech_started', { item_id: 'new' });
    f.start('next');
    f.delta('Old question');
    f.audio();
    f.done('cancelled');
    f.audio('next');
    f.delta('Stopping', 'next');
    f.tick();
    f.final('Stopping.');
    f.done('completed', 'next');
    assert.deepEqual(f.captions().map(c => c.text), ['Do you approve?', '', 'Stopping', '']);
    assert.deepEqual(f.committed().map(c => c.text), ['Stopping.']);
    assert.equal(f.events.filter(e => e.type === 'audio').length, 2);
  });

  for (const status of ['failed', 'cancelled', 'incomplete']) {
    it('never accepts a ' + status + ' response as a completed approval question', () => {
      const f = fixture();
      f.start();
      f.delta('Approve');
      f.audio();
      f.tick();
      f.final('Approve?');
      f.done(status);
      assert.deepEqual(f.captions().map(c => c.text), ['Approve', '']);
      assert.equal(f.committed().length, 0);
      assert.equal(f.events.some(e => e.type === 'error' && !e.fatal), status !== 'cancelled');
    });
  }

  it('keeps the next turn when a previous transcription fails late', () => {
    const f = fixture();
    const first = { item_id: 'first' };
    const second = { item_id: 'second' };
    f.send('input_audio_buffer.speech_started', first);
    f.send('conversation.item.input_audio_transcription.delta', { ...first, delta: 'Yes' });
    f.tick();
    f.send('input_audio_buffer.speech_started', second);
    f.send('conversation.item.input_audio_transcription.delta', { ...second, delta: 'Wait' });
    f.tick();
    f.send('conversation.item.input_audio_transcription.failed', { ...first, error: 'private' });
    f.send('conversation.item.input_audio_transcription.delta', { ...first, delta: 'please' });
    f.tick(100);
    assert.deepEqual(f.captions().map(c => c.text), ['Yes', '', 'Wait']);
    assert.ok(f.events.some(e => e.type === 'error' && !e.fatal));
    assert.ok(!JSON.stringify(f.events).includes('private'));
    f.send('conversation.item.input_audio_transcription.completed', { ...second, transcript: 'Wait.' });
    assert.deepEqual(f.committed().map(c => c.text), ['Wait.']);
  });

  it('handles consecutive replies without displaying a queued result over a speaking turn', () => {
    const f = fixture();
    for (const id of ['first', 'second']) {
      f.start(id);
      f.audio(id);
      f.delta(id, id);
      f.final(id);
      f.done('completed', id);
    }
    f.tick();
    f.tick();
    assert.deepEqual(f.captions().map(c => c.text), ['first', '', 'second', '']);
    assert.deepEqual(f.committed().map(c => c.text), ['first', 'second']);
  });

  it('bounds long previews, clears on close and never promotes unfinished input to a final', () => {
    const f = fixture();
    const item = { item_id: 'input' };
    f.send('input_audio_buffer.speech_started', item);
    f.send('conversation.item.input_audio_transcription.delta', { ...item, delta: 'A😀' + 'a'.repeat(8190) });
    f.tick();
    const text = f.captions()[0].text;
    assert.ok(text.length <= 8192 && Buffer.from(text).toString() === text);
    f.send('conversation.item.input_audio_transcription.completed', item);
    f.start();
    f.delta('working');
    f.tick();
    f.stream.close();
    f.tick();
    assert.deepEqual(f.captions().slice(1).map(c => c.text), ['', 'working', '']);
    assert.equal(f.committed().length, 0);
  });
});
