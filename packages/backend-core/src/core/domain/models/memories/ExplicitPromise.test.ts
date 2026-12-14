import assert from 'node:assert/strict';
import { includeExplicitPromise } from './ExplicitPromise.js';
import { validateClaims, type MemoryEvidence } from './ConsolidatedMemory.js';

function check(text: string) {
  const source: MemoryEvidence = {
    text,
    observedAt: 0,
    messageId: 'test',
    userId: 'owner',
    conversationId: 'conversation',
    token: 'test',
    projectId: null,
    sources: [],
    prior: [],
    saved: [],
  };
  return includeExplicitPromise(source, []);
}
describe('Direct time-bound owner promises', () => {
  it('preserves the original source span when the model omits a clear commitment', () => {
    const line = 'I will deliver the violet telescope report tomorrow.';
    const items = check(line + ' Just acknowledge this in one sentence.');
    assert.equal(items.length, 1);
    assert.equal(items[0].quote, line);
  });
  it('abstains for hypothetical, quoted, cancelled, conditional and multi-statement changes', () => {
    for (const line of [
      'Maybe I will deliver the report tomorrow.',
      'I will send the report if approved tomorrow.',
      '"I will deliver the report tomorrow."',
      'I will review the report tomorrow. Actually cancel that.',
      'I will never review the telescope tomorrow.',
      'Suppose I will deliver the report tomorrow.',
      'I will check if it rains tomorrow.',
    ]) {
      assert.deepEqual(check(line), [], line);
    }
  });
  it('never turns a day-only answer into a standalone promise or fact', () => {
    for (const quote of ['Tomorrow.', 'Today', 'on 2026-12-15', 'December 15th, 2026', '15 December 2026']) {
      const item = { kind: 'prospective', state: 'open', quote, verification: '', previousId: null };
      const fact = { ...item, kind: 'semantic', state: 'reported' };
      assert.deepEqual(validateClaims(quote, { items: [item, fact] }), []);
    }
  });
  it('keeps a spoken commitment when a one-time reply instruction shares its transcript', () => {
    const quote =
      'I will rehearse tomorrow, that is a firm commitment , please just acknowledge that in one sentence.';
    const base = { quote, verification: '', previousId: null };
    const items = [
      { ...base, kind: 'user_model', state: 'stated' },
      { ...base, kind: 'prospective', state: 'open' },
    ];
    assert.deepEqual(
      validateClaims(quote, { items }).map((claim) => claim.kind),
      ['prospective'],
    );
    const preference = 'I prefer when you just answer briefly.';
    const stated = { ...items[0], quote: preference };
    assert.equal(validateClaims(preference, { items: [stated] }).length, 1);
  });

  it('rejects an isolated affirmation of intent while preserving a separate lasting preference', () => {
    const text =
      'I will rehearse tomorrow. That is a firm commitment. I prefer tea. Please just acknowledge this.';
    const items = [
      'I will rehearse tomorrow.',
      'That is a firm commitment.',
      'I prefer tea.',
      'Please just acknowledge this.',
    ].map((quote) => ({ kind: 'user_model', state: 'stated', quote, verification: '', previousId: null }));
    assert.deepEqual(
      validateClaims(text, { items }).map((item) => item.quote),
      ['I prefer tea.'],
    );
  });

  it('does not classify a request about this answer as a cancellation or durable style', () => {
    for (const [quote, kind, state] of [
      ['Please say the short sentence.', 'prospective', 'cancelled'],
      ['Just acknowledge this in one sentence.', 'user_model', 'stated'],
    ]) {
      assert.deepEqual(
        validateClaims(quote, { items: [{ kind, state, quote, verification: '', previousId: null }] }),
        [],
      );
    }
  });
});
