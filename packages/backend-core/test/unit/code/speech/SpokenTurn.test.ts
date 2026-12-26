import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SpokenTurn } from '../../../../src/infrastructure/code/speech/SpokenTurn.js';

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

  it('never turns two unrelated phrases into consent', () => {
    caller.caption('Approve');
    caller.caption('orange sky');
    clock.tick(3000);
    assert.deepEqual(delivered, ['Approve', 'orange sky']);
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
