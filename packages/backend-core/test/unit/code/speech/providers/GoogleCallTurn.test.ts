import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { LiveServerContent } from '@google/genai';
import { GoogleCallTurn } from '../../../../../src/infrastructure/code/speech/providers/GoogleCallTurn.js';
import type { AudioSink } from '../../../../../src/infrastructure/code/speech/archive/CallEvents.js';

function setup(waitsForIdle = false, isCommand?: (text: string) => boolean, endAudioStream?: () => void) {
  const messages: string[] = [];
  const sink: AudioSink = {
    ready() {},
    sound: (pcm) => messages.push('audio ' + pcm.toString('hex')),
    transcript: (speaker, text) => messages.push(speaker + ' ' + text),
    interrupt: () => messages.push('interrupt'),
    end: () => assert.fail('unexpected hangup'),
  };
  return { turn: new GoogleCallTurn(sink, waitsForIdle, isCommand, endAudioStream), messages };
}

const audio = { parts: [{ inlineData: { data: 'AQI=', mimeType: 'audio/pcm;rate=24000' } }] };

describe('Code Google and Vertex calls', () => {
  it('flushes only once on mute, resumes after unmute and cancels on hangup', () => {
    const clock = sinon.useFakeTimers();
    try {
      const flush = sinon.spy();
      const { turn } = setup(false, undefined, flush);
      turn.microphoneFrame();
      clock.tick(900);
      turn.microphoneFrame();
      clock.tick(1000);
      sinon.assert.notCalled(flush);

      clock.tick(5000);
      sinon.assert.calledOnce(flush);
      turn.microphoneFrame();
      clock.tick(1100);
      sinon.assert.calledTwice(flush);

      turn.microphoneFrame();
      turn.close();
      clock.tick(2000);
      sinon.assert.calledTwice(flush);
      assert.equal(clock.countTimers(), 0);
    } finally {
      clock.restore();
    }
  });

  it('restores missing spaces only at packet boundaries in a complete task read-back', () => {
    const { turn, messages } = setup();
    const receipt = 'Question 2 of 3. Say Code submit answers.';
    turn.expectReadback(receipt);
    for (const text of ['Question 2', 'of 3. Say Code sub', 'mit', 'answers.']) {
      turn.receive({ outputTranscription: { text } });
    }
    turn.receive({ turnComplete: true });
    turn.receive({ outputTranscription: { text: 'Question 2of 3.' }, turnComplete: true });
    assert.deepEqual(messages, ['assistant ' + receipt, 'assistant Question 2of 3.']);
  });

  it('preserves paraphrases, partial replies, single-packet differences and caller input verbatim', () => {
    const { turn, messages } = setup();
    const receipt = 'Question 2 of 3. Pick one.';
    for (const tail of ['of 3. Pick two.', 'of 3.']) {
      turn.expectReadback(receipt);
      turn.receive({ outputTranscription: { text: 'Question 2' } });
      turn.receive({ outputTranscription: { text: tail }, turnComplete: true });
    }
    turn.expectReadback(receipt);
    turn.receive({ outputTranscription: { text: 'Question 2of 3. Pick one.' }, turnComplete: true });
    turn.expectReadback(receipt);
    turn.receive({ inputTranscription: { text: 'Question 2' } });
    turn.receive({ inputTranscription: { text: 'of 3. Pick one.', finished: true }, turnComplete: true });

    assert.deepEqual(messages, [
      'assistant Question 2of 3. Pick two.',
      'assistant Question 2of 3.',
      'assistant Question 2of 3. Pick one.',
      'user Question 2of 3. Pick one.',
    ]);
  });

  it('drops a read-back reference on interruption', () => {
    const { turn, messages } = setup();
    turn.expectReadback('Code task started.');
    turn.receive({ interrupted: true, turnComplete: true });
    turn.receive({ outputTranscription: { text: 'Code task' } });
    turn.receive({ outputTranscription: { text: 'started.' }, turnComplete: true });
    assert.deepEqual(messages, ['interrupt', 'assistant Code taskstarted.']);
  });

  it('finishes speech before a model reply, including a separate final marker', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code answer, ', finished: false } });
    assert.equal(turn.speaking, true);
    turn.receive({ inputTranscription: { text: 'both' } });
    assert.deepEqual(messages, []);
    const state = turn.receive({ inputTranscription: { finished: true } });
    assert.deepEqual(state, { responding: false, completed: false });
    assert.equal(turn.speaking, false);
    turn.receive({ turnComplete: true });
    assert.deepEqual(messages, ['user Code answer, both']);
  });

  it('delivers a late final caption without starting another model response or joining two commands', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code task, inspect', finished: false } });
    turn.receive({ outputTranscription: { text: 'Listening' }, turnComplete: true });
    assert.deepEqual(messages, ['assistant Listening']);
    const state = turn.receive({ inputTranscription: { text: ' only.', finished: true } });
    assert.equal(state.responding, false);
    assert.equal(turn.speaking, false);
    turn.receive({ inputTranscription: { text: 'Code status', finished: true } });
    assert.deepEqual(messages, ['assistant Listening', 'user Code task, inspect only.', 'user Code status']);
  });

  it('never issues a command from a hypothesis or from an explicitly unfinished turn', () => {
    const { turn, messages } = setup();
    turn.receive({ interimInputTranscription: { text: 'approve green river' } });
    assert.equal(turn.speaking, true);
    turn.receive({ turnComplete: true });
    assert.equal(turn.speaking, false);
    turn.receive({ inputTranscription: { text: 'reject green river', finished: false } });
    turn.receive({ generationComplete: true, turnComplete: true });
    assert.deepEqual(messages, []);
    turn.receive({ inputTranscription: { finished: true } });
    assert.deepEqual(messages, ['user reject green river']);
  });

  it('keeps legacy committed captions until the actual end of the utterance', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code task, check' }, generationComplete: true });
    turn.receive({ waitingForInput: true, turnComplete: true });
    assert.deepEqual(messages, []);
    turn.receive({ inputTranscription: { text: ' the file.' }, turnComplete: true });
    assert.deepEqual(messages, ['user Code task, check the file.']);
  });

  it('suppresses premature task claims until the server sends its own receipt', () => {
    const { turn, messages } = setup(false, (value) => value.startsWith('Code task'));
    turn.receive({ inputTranscription: { text: 'Code task, read.' } });
    turn.receive({ modelTurn: audio, outputTranscription: { text: 'I changed files.' }, turnComplete: true });
    assert.deepEqual(messages, ['user Code task, read.']);
    turn.receive({ modelTurn: audio, outputTranscription: { text: 'Ready.' }, turnComplete: true });
    assert.deepEqual(messages, ['user Code task, read.', 'audio 0102', 'assistant Ready.']);
  });

  it('keeps a committed task when a trailing constraint interrupts the model', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code task, read the file.' } });
    turn.receive({ interrupted: true });
    turn.receive({ turnComplete: true });
    assert.deepEqual(messages, ['interrupt']);
    turn.receive({ inputTranscription: { text: 'Leave files unchanged.' } });
    turn.receive({ turnComplete: true });
    assert.deepEqual(messages, ['interrupt', 'user Code task, read the file. Leave files unchanged.']);
  });

  it('never merges an interrupted command with consent or a second command', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code task, test.' } });
    turn.receive({ interrupted: true });
    turn.receive({ turnComplete: true });
    turn.receive({ inputTranscription: { text: 'Code status', finished: true } });
    assert.deepEqual(messages, ['interrupt', 'user Code status']);
  });

  it('keeps spoken decisions separate from interrupted instructions', () => {
    for (const words of ['I approve blue pencil', 'I reject red camera']) {
      const { turn, messages } = setup();
      turn.receive({ inputTranscription: { text: 'Code task, test.' } });
      turn.receive({ interrupted: true });
      turn.receive({ turnComplete: true });
      turn.receive({ inputTranscription: { text: words, finished: true } });
      assert.deepEqual(messages, ['interrupt', 'user ' + words]);
    }
  });

  it('discards interrupted output but keeps the new caller across an old completion', () => {
    const { turn, messages } = setup();
    turn.receive({ modelTurn: audio, outputTranscription: { text: 'Old' } });
    turn.receive({
      interrupted: true,
      outputTranscription: { text: ' output' },
      modelTurn: audio,
      inputTranscription: { text: 'Code answer, ' },
    });
    turn.receive({ turnComplete: true });
    assert.equal(turn.speaking, true);
    assert.deepEqual(messages, ['audio 0102', 'interrupt']);
    turn.receive({ inputTranscription: { text: 'short', finished: true } });
    turn.receive({ outputTranscription: { text: 'New' }, turnComplete: true });
    assert.deepEqual(messages, ['audio 0102', 'interrupt', 'user Code answer, short', 'assistant New']);
  });

  it('waits for IDLE before announcing new work during Extended Thinking', () => {
    const { turn, messages } = setup(true);
    const inProgress = 'IN_PROGRESS' as LiveServerContent['interactionStatus'];
    const idle = 'IDLE' as LiveServerContent['interactionStatus'];
    assert.deepEqual(
      turn.receive({
        outputTranscription: { text: 'Part' },
        turnComplete: true,
        interactionStatus: inProgress,
      }),
      { responding: true, completed: false },
    );
    assert.deepEqual(messages, []);
    turn.receive({ outputTranscription: { text: ' two' }, generationComplete: true });
    assert.deepEqual(turn.receive({ turnComplete: true, interactionStatus: idle }), {
      responding: false,
      completed: true,
    });
    assert.deepEqual(messages, ['assistant Part two']);
  });

  it('separates an audio-only recording from the next answer and ignores non-audio parts', () => {
    const { turn, messages } = setup();
    turn.receive({ modelTurn: audio, turnComplete: true });
    turn.receive({
      modelTurn: { parts: [{ inlineData: { data: 'AQI=', mimeType: 'image/png' } }] },
      outputTranscription: { text: 'Second answer' },
      turnComplete: true,
    });
    assert.deepEqual(messages, ['audio 0102', 'assistant ', 'assistant Second answer']);
  });

  it('bounds the transcript before it can reach the task command parser', () => {
    const { turn, messages } = setup();
    turn.receive({ inputTranscription: { text: 'Code task,' } });
    assert.throws(() => turn.receive({ inputTranscription: { text: 'x'.repeat(64000), finished: true } }));
    assert.deepEqual(messages, []);
  });
});
