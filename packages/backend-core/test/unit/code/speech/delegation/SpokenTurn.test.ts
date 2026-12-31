import assert from 'node:assert/strict';
import sinon from 'sinon';
import { RealtimeCaptions } from '../../../../../src/infrastructure/code/speech/providers/RealtimeCaptions.js';
import { AnswerPause, SpokenTurn } from '../../../../../src/infrastructure/code/speech/delegation/SpokenTurn.js';

describe('Code microphone instruction boundaries', () => {
  const delivered: string[] = [];
  let caller: SpokenTurn;
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers();
    delivered.length = 0;
    caller = new SpokenTurn((text) => delivered.push(text));
  });

  afterEach(() => {
    caller.close();
    clock.restore();
  });

  it('keeps the second sentence even when STT completed the first and began another', () => {
    caller.caption('Code task, check hello.js.');
    clock.tick(1000);
    caller.activity(true);
    clock.tick(4000);
    caller.activity(false);
    clock.tick(1700);
    caller.caption('Leave files unchanged.');
    clock.tick(2000);
    assert.deepEqual(delivered, []);
    clock.tick(1000);
    assert.deepEqual(delivered, ['Code task, check hello.js. Leave files unchanged.']);
  });

  it('does not let ongoing assistant audio hold back the caller', () => {
    caller.caption('Code task, check this file.');
    for (let n = 0; n < 32; n++) {
      caller.activity(false);
      clock.tick(100);
    }
    assert.deepEqual(delivered, ['Code task, check this file.']);
  });

  it('does not deliver an instruction after hangup', () => {
    caller.caption('Code task, check hello.js.');
    caller.close();
    clock.tick(3000);
    assert.deepEqual(delivered, []);
  });

  it('waits through a thinking pause and preserves which question started the reply', () => {
    const deliver = sinon.spy();
    let cursor = 1;
    caller = new SpokenTurn(deliver, () => cursor);
    caller.caption('Code answer.');
    clock.tick(6500);
    sinon.assert.notCalled(deliver);
    caller.caption('Brief.');
    cursor++;
    clock.tick(2800);
    sinon.assert.calledOnceWithExactly(deliver, 'Code answer. Brief.', 1);

    caller.caption('Code answer');
    clock.tick(450);
    caller.caption('London');
    clock.tick(2800);
    sinon.assert.calledWithExactly(deliver, 'Code answer London', undefined);
  });

  it('allows a 16-second choice pause but routes the answer to read-back only', () => {
    const deliver = sinon.spy();
    caller = new SpokenTurn(deliver, () => 7);
    caller.caption('Code answer');
    clock.tick(16_000);
    sinon.assert.notCalled(deliver);

    caller.caption('Brief');
    clock.tick(2800);
    sinon.assert.calledOnceWithExactly(deliver, 'Code answer Brief', 7);
    assert.equal(caller.awaitingAnswer, false);
  });

  it('expires a missing answer without carrying its prefix to another turn', () => {
    caller = new SpokenTurn(
      (text) => delivered.push(text),
      () => 0,
    );
    caller.caption('Code answer');
    clock.tick(18_000);
    caller.caption('Detailed');
    assert.deepEqual(delivered, ['Code answer', 'Detailed']);
    assert.equal(caller.awaitingAnswer, false);
  });

  it('pins complete commands to their original question during the delivery delay', () => {
    const deliver = sinon.spy();
    let cursor = 0;
    caller = new SpokenTurn(deliver, () => cursor);
    caller.caption('Code answer London');
    cursor++;
    clock.tick(2800);
    sinon.assert.calledOnceWithExactly(deliver, 'Code answer London', 0);

    caller.caption('Code answer');
    caller.caption('Code next question');
    clock.tick(2800);
    sinon.assert.calledWithExactly(deliver, 'Code answer Code next question', 1);
  });

  it('preserves numbers, dotfiles and signed values after separate Live captions', () => {
    const pause = new AnswerPause(() => 0);
    for (const value of ['2026', '.env', '-5']) {
      pause.track('Code answer:');
      assert.equal(pause.delay('Code answer:', 4200), 18_000);
      clock.tick(5000);
      assert.equal(pause.separate('Code answer:', value), true);
      const text = 'Code answer: ' + value;
      pause.track(text);
      assert.equal(pause.finish(text, 4200), 0);
    }
  });

  it('never turns two unrelated phrases into consent', () => {
    caller.caption('Approve');
    caller.caption('orange sky');
    clock.tick(3000);
    assert.deepEqual(delivered, ['Approve', 'orange sky']);
  });

  it('ignores duplicate finals and a late failure after a newer caption', () => {
    const captions = new RealtimeCaptions();
    captions.start('a');
    captions.start('b');
    assert.equal(captions.accept('b'), true);
    assert.equal(captions.accept('a', true), false);
    assert.equal(captions.accept('b'), false);
    assert.equal(captions.accept('c', true), true);
    assert.equal(captions.accept('c'), false);
    for (let i = 0; i < 5000; i++) assert.equal(captions.accept('turn-' + i), true);
    assert.equal(captions.accept('turn-4999'), false);
  });

  it('holds a decision for a possible correction and keeps normal conversation responsive', () => {
    caller.caption('Hi');
    caller.caption('Approve blue sky.');
    clock.tick(800);
    caller.caption('Wait, no.');
    assert.deepEqual(delivered, ['Hi']);
    clock.tick(3000);
    assert.equal(delivered[1], 'Approve blue sky. Wait, no.');
  });
});
