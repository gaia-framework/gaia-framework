import assert from 'node:assert/strict';
import sinon from 'sinon';
import {
  VertexQuestionAudio,
  hasMicrophoneActivity,
} from '../../../../../src/infrastructure/code/speech/providers/VertexQuestionAudio.js';

function samples(milliseconds: number, value = 0) {
  const pcm = Buffer.alloc(milliseconds * 48);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
  return pcm;
}

describe('Vertex question microphone boundaries', () => {
  afterEach(() => sinon.restore());

  it('uses the same signed PCM threshold on either side of zero', () => {
    for (const sample of [0, 1, -1, 64, -64])
      assert.equal(hasMicrophoneActivity(samples(100, sample)), false);
    for (const sample of [65, -65, -32768, 32767])
      assert.equal(hasMicrophoneActivity(samples(100, sample)), true);
  });

  it('never ends an open stream for silence alone or outside a pending question', () => {
    const flush = sinon.spy();
    const state = new VertexQuestionAudio(flush);
    state.observe(samples(2000), true);
    state.observe(samples(100, 300), false);
    state.observe(samples(2000), false);
    state.observe(samples(100, 300), true);
    state.observe(samples(800), true);
    state.observe(samples(100), false);
    state.observe(samples(1000), true);
    sinon.assert.notCalled(flush);
  });

  it('counts 1100ms of consecutive PCM silence independent of network timing and restarts on speech', () => {
    const clock = sinon.useFakeTimers();
    const flush = sinon.spy();
    const state = new VertexQuestionAudio(flush);
    state.observe(samples(50, -160), true);
    state.observe(samples(990), true);
    clock.tick(5000);
    state.observe(samples(20, 120), true);
    state.observe(samples(1099), true);
    sinon.assert.notCalled(flush);
    state.observe(samples(1), true);
    sinon.assert.calledOnce(flush);
    state.finish();
    sinon.assert.calledOnce(flush);
  });

  it('resets the quiet count at mute and never drops the first nonzero sample on unmute', () => {
    const flush = sinon.spy();
    const state = new VertexQuestionAudio(flush);
    state.observe(samples(50, 300), true);
    state.observe(samples(900), true);
    state.finish();
    assert.equal(state.resume(samples(100)), false);
    const quiet = samples(100);
    quiet.writeInt16LE(1, quiet.length - 2);
    assert.equal(state.resume(quiet), true);
    state.observe(quiet, true);
    state.observe(samples(500), true);
    sinon.assert.calledOnce(flush);
    state.observe(samples(30, -72), true);
    state.observe(samples(1100), true);
    sinon.assert.calledTwice(flush);
  });
});
