import assert from 'node:assert/strict';
import { SpokenReply } from '../../../../../src/infrastructure/code/speech/delegation/SpokenReply.js';

describe('Realtime reply timing', () => {
  it('releases ordinary conversation in order once the caption is final', () => {
    const reply = new SpokenReply();
    const played: number[] = [];
    reply.begin();
    reply.output(24, () => played.push(1));
    reply.output(24, () => played.push(2));
    assert.equal(played.length, 0);
    reply.resolve(false);
    reply.output(24, () => played.push(3));
    assert.deepEqual(played, [1, 2, 3]);
  });

  it('suppresses an unverified task confirmation, then allows the receipt', () => {
    const reply = new SpokenReply();
    const played: string[] = [];
    reply.begin();
    reply.output(24, () => played.push('early'));
    reply.resolve(true);
    reply.output(24, () => played.push('late'));
    reply.receipt();
    reply.output(24, () => played.push('accepted'));
    assert.deepEqual(played, ['accepted']);
  });

  it('drops interrupted audio and bounds memory even if captions never arrive', () => {
    const reply = new SpokenReply();
    reply.begin();
    reply.output(24, () => assert.fail('interrupted'));
    reply.begin();
    reply.resolve(false);
    reply.begin();
    assert.throws(() => reply.output(300000, () => {}), /Late voice transcript/);
  });
});
