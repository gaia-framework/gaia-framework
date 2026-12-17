import assert from 'node:assert/strict';
import { OpenAILiveReadbackCaptions } from './OpenAILiveReadbackCaptions.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

type Caption = Extract<VoiceProviderEvent, { type: 'transcript' }>;

function fixture() {
  const emitted: Caption[] = [];
  const captions = new OpenAILiveReadbackCaptions(event => emitted.push(event));
  let time = 0;
  const send = (text: string, speaker: Caption['speaker'] = 'assistant') => {
    const startMs = time;
    time += 50;
    captions.accept({ type: 'transcript', id: String(time), startMs, endMs: time, speaker, text });
  };
  return { captions, emitted, send };
}

describe('Live readback captions', () => {
  it('removes only an exact single-use application envelope, including split tags', () => {
    const { captions, emitted, send } = fixture();
    captions.instructions('green valley');
    for (const part of [' <sa', 'y>green', ' valley</', 'say>']) send(part);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].text, 'green valley');
    assert.equal(emitted[0].startMs, 0);
    assert.equal(emitted[0].endMs, 200);
    send('<say>green valley</say>');
    assert.equal(emitted[1].text, '<say>green valley</say>');
  });

  it('restores the actual escaped text and passes ordinary speech through immediately', () => {
    const { captions, emitted, send } = fixture();
    captions.instructions('1 < 2 & 3');
    send('<say>1 &lt; 2 &amp; 3</say>');
    captions.instructions('hello');
    send('Hello.');
    assert.deepEqual(emitted.map(e => e.text), ['1 < 2 & 3', 'Hello.']);
  });

  it('never rewrites the caller, a different answer, or interrupted text', () => {
    const { captions, emitted, send } = fixture();
    captions.instructions('hello');
    send('<say>hello</say>', 'user');
    captions.instructions('hello');
    send('<say>');
    send('something else</say>');
    captions.instructions('hello');
    send('<say>hel');
    captions.flush();
    assert.deepEqual(emitted.map(e => e.text), ['<say>hello</say>', '<say>', 'something else</say>', '<say>hel']);
  });
});
