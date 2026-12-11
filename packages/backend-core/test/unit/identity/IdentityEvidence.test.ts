import assert from 'node:assert/strict';
import { supportedProposals } from '../../../src/core/domain/models/identity/AdaptiveIdentity.js';

describe('Adaptive Identity evidence quality', () => {
  const accept = (source: string, evidence = source) =>
    supportedProposals(
      [{ kind: 'reflection', content: 'I learned something from a shared rehearsal.', evidence }],
      source,
    );
  it('excludes lookup questions and playback instructions even when ASR loses punctuation', () => {
    for (const source of [
      'What was the code name of our rehearsal',
      'Atlas, what name did we choose together for our very first rehearsal Tell me in one sentence If you do not know the name, just say you do not know.',
      'Blue Finch what voice style did we choose yesterday',
      'Tell me what you remember.',
      "Don't guess.",
      'Only answer if you remember.',
      'If you do not know the name, just say you do not know.',
      'Atlas, what name did we choose? If you do not know the name, just say you do not know.',
      'Could you recall that evening?',
      'Use search_self_memories to find my earlier voice recording.',
    ])
      assert.deepEqual(accept(source), []);
  });
  it('grounds mixed requests in the report and keeps conditional feedback', () => {
    const report = 'When you slowed down, I understood the instructions better.';
    const question = 'Can you remember that?';
    assert.equal(accept(report + ' ' + question, report).length, 1);
    assert.equal(accept(report + ' ' + question, question).length, 0);
    assert.equal(accept(report, '“' + report + '”')[0].evidence, report);
    assert.equal(accept(report, 'a plausible invented quote').length, 0);
  });
});
