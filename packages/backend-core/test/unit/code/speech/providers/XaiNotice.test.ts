import assert from 'node:assert/strict';
import sinon from 'sinon';
import { XaiNotice } from '../../../../../src/infrastructure/code/speech/providers/XaiNotice.js';

const settings = {
  type: 'session.update',
  session: {
    instructions: 'Discuss the task.',
    voice: 'eve',
    turn_detection: { type: 'server_vad', create_response: false },
    tools: [],
  },
};

function setup() {
  const send = sinon.stub();
  const failed = sinon.spy();
  const notice = new XaiNotice(send, settings, failed);
  return { notice, send, failed };
}

describe('xAI Code voice notices', () => {
  afterEach(() => sinon.restore());

  it('waits for the acknowledged update and restores the original session before accepting more work', () => {
    const clock = sinon.useFakeTimers();
    const { notice, send, failed } = setup();
    const message = 'Task started. "Quoted text"\nSecond line.';
    assert.equal(notice.updated(), false);
    assert.equal(notice.done(), false);
    notice.announce(message);
    assert.equal(notice.busy, true);
    notice.announce('Do not overlap');
    assert.equal(notice.done(), false);
    sinon.assert.calledOnce(send);
    const update = send.firstCall.args[0];
    assert.equal(update.type, settings.type);
    assert.ok(update.session.instructions.endsWith(JSON.stringify(message)));
    assert.deepEqual({ ...update.session, instructions: 'Discuss the task.' }, settings.session);
    assert.equal(settings.session.instructions, 'Discuss the task.');

    assert.equal(notice.updated(), true);
    assert.equal(notice.updated(), false);
    assert.deepEqual(send.secondCall.args[0], {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Read the verified server receipt now.' }],
      },
    });
    assert.deepEqual(send.thirdCall.args[0], { type: 'response.create' });
    assert.equal(notice.done(), true);
    assert.equal(notice.done(), false);
    assert.equal(notice.busy, true);
    assert.equal(send.getCall(3).args[0], settings);
    assert.equal(notice.updated(), true);
    assert.equal(notice.busy, false);
    clock.tick(90_000);
    sinon.assert.notCalled(failed);
    notice.announce('Next receipt');
    assert.equal(send.callCount, 5);
    notice.close();
  });

  for (const phase of ['updating', 'speaking', 'restoring']) {
    it('fails closed on a stalled ' + phase + ' phase without late writes', () => {
      const clock = sinon.useFakeTimers();
      const { notice, send, failed } = setup();
      notice.announce('Update');
      if (phase !== 'updating') notice.updated();
      if (phase === 'restoring') notice.done();
      const writes = send.callCount;
      clock.tick(phase === 'speaking' ? 60_000 : 10_000);
      sinon.assert.calledOnce(failed);
      assert.equal(notice.busy, false);
      assert.equal(notice.updated(), false);
      assert.equal(notice.done(), false);
      notice.announce('Late');
      assert.equal(send.callCount, writes);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('does not send a response request after the item failed', () => {
    const clock = sinon.useFakeTimers();
    const { notice, send, failed } = setup();
    send.onSecondCall().throws();
    notice.announce('Update');
    assert.equal(notice.updated(), true);
    clock.tick(90_000);
    sinon.assert.calledTwice(send);
    sinon.assert.calledOnce(failed);
    assert.equal(notice.done(), false);
  });

  it('cancels outstanding timers and ignores late completion after hangup', () => {
    const clock = sinon.useFakeTimers();
    const { notice, send, failed } = setup();
    notice.announce('Update');
    notice.updated();
    notice.close();
    clock.tick(90_000);
    assert.equal(notice.done(), false);
    assert.equal(notice.updated(), false);
    sinon.assert.calledThrice(send);
    sinon.assert.notCalled(failed);
    assert.equal(clock.countTimers(), 0);
  });
});
