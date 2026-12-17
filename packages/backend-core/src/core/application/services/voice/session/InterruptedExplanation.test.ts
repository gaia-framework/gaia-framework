import { strict as assert } from 'node:assert';
import { InterruptedExplanation } from './InterruptedExplanation.js';

function interrupted() {
  const state = new InterruptedExplanation();
  state.observe({ speaker: 'assistant', id: 'topic', text: 'One detail', startMs: 0, endMs: 100 }, 100);
  return state;
}

function caller(text: string, id = 'caller', startMs = 95) {
  return { speaker: 'user' as const, id, text, startMs, endMs: startMs + 200 };
}

describe('Interrupted explanations', () => {
  it('supports one short clarification and consumes the reference exactly once', () => {
    const state = interrupted();
    state.observe(caller('Did that include Android?'), 200);
    assert.equal(state.poll(1000), undefined);
    state.observe({ speaker: 'assistant', id: 'reply', text: 'Yes', startMs: 1100, endMs: 1200 }, 1200);
    state.observe(caller('Continue.', 'next', 1300), 1400);
    assert.equal(state.poll(1500), undefined);
    assert.deepEqual(state.poll(2100), { id: 'topic', clarification: true });
    assert.equal(state.poll(2101), undefined);
  });

  it('recognizes a spoken acknowledgement before an explicit request to resume', () => {
    for (const prompt of ['Okay, continue.', 'Alright, continue.', 'OK. Please go on.']) {
      const state = interrupted();
      state.observe(caller('Did the Android checks actually pass?'), 200);
      assert.equal(state.poll(1000), undefined);
      state.observe(caller(prompt, 'next', 1300), 1400);
      assert.deepEqual(state.poll(2100), { id: 'topic', clarification: true });
    }
  });

  it('keeps the original reference across a delegated clarification and its result', () => {
    const state = interrupted();
    state.discarded(140);
    state.taskBoundary(180);
    state.observe(caller('Wait, how many minutes?', 'question', 220), 300);
    assert.equal(state.poll(900), undefined);
    state.taskBoundary(1000);
    state.observe({ speaker: 'assistant', id: 'answer', text: 'Twelve', startMs: 1100, endMs: 1400 }, 1400);
    state.observe(caller('Okay, continue.', 'next', 1550), 1600);
    assert.deepEqual(state.poll(2300), { id: 'topic', clarification: true });
    assert.equal(state.poll(2301), undefined);
  });

  it('never uses a completed task or unrelated command to revive a topic', () => {
    const state = interrupted();
    state.taskBoundary(120);
    state.discarded(150);
    state.observe(caller('Continue'), 200);
    assert.equal(state.poll(900), undefined);
    const other = interrupted();
    other.observe(caller('Create a reminder for Friday'), 200);
    other.taskBoundary(300);
    assert.equal(other.poll(900), undefined);
    other.observe(caller('Continue', 'next', 950), 1000);
    assert.equal(other.poll(1800), undefined);
  });

  it('requires evidence of overlap or playback discard, and never retains the content as an instruction', () => {
    const state = interrupted();
    state.observe(caller('Continue', 'unrelated', 101), 200);
    assert.equal(state.poll(800), undefined);
    state.discarded(900);
    state.observe(caller('Go on', 'new', 1000), 1100);
    assert.deepEqual(state.poll(1800), { id: 'topic', clarification: false });
  });

  it('drops explicit abandonment, unrelated topics, changes in authorization and expired references', () => {
    for (const text of ['Never mind', 'Stop talking.', 'Continue the deployment', 'Okay, continue deployment', 'What is a nebula?']) {
      const state = interrupted();
      state.observe(caller(text), 200);
      assert.equal(state.poll(900), undefined);
      state.observe(caller('Continue', 'other', 1500), 1500);
      assert.equal(state.poll(2300), undefined);
    }
    const expired = interrupted();
    expired.observe(caller('Continue'), 200);
    assert.equal(expired.poll(91000), undefined);
    const closed = interrupted();
    closed.observe(caller('Continue'), 200);
    closed.clear();
    assert.equal(closed.poll(900), undefined);
  });
});
