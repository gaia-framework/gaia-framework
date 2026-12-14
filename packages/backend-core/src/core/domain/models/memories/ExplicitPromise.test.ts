import assert from 'node:assert/strict';
import { includeExplicitPromise, recoverClockPromise } from './ExplicitPromise.js';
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

  it('keeps the evidence span with a confirmation and rejects an unrelated long suffix', () => {
    const line = 'I will review the report today.';
    const confirmation = line + ' That is a firm commitment';
    assert.equal(check(confirmation + ' . Please just acknowledge this.')[0]?.quote, line);
    assert.deepEqual(check(confirmation + ' '.repeat(20_000) + 'or maybe later.'), []);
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
      'I will send today or tomorrow.',
      'I will send the report tomorrow today.',
      'I will send the report today tomorrow.',
    ]) {
      assert.deepEqual(check(line), [], line);
    }
  });
  it('uses new evidence after a fresh grant without inheriting an older date or changing prior records', async () => {
    const quote = 'I will send the observatory report at five p.m.';
    const current: MemoryEvidence = {
      text: quote,
      observedAt: 300,
      messageId: 'new',
      userId: 'owner',
      conversationId: 'second',
      token: 'test',
      projectId: null,
      sources: [],
      saved: [],
      prior: [
        {
          id: 'old',
          kind: 'prospective',
          quote: 'I will send the observatory report at 5 p.m.',
          state: 'open',
          verification: '',
          previousId: null,
          basis: 'owner_statement',
          pinned: false,
          conversationId: 'first',
          messageId: 'old',
          projectId: null,
          observedAt: 100,
          supersededAt: null,
        },
      ],
    };
    const granted = async () => 200;
    const [item] = await recoverClockPromise(current, [], granted);
    assert.equal(item.quote, quote);
    assert.equal(item.previousId, null);
    assert.deepEqual(await recoverClockPromise(current, []), []);
    for (const since of [0, 301, undefined]) {
      assert.deepEqual(await recoverClockPromise(current, [], async () => since), []);
    }
    for (const text of [
      'Tomorrow.',
      'I will check the report if asked at five PM.',
      'I will send my password at five PM.',
      'I might send it at five PM.',
    ]) {
      assert.deepEqual(await recoverClockPromise({ ...current, text }, [], granted), []);
    }
    assert.deepEqual(await recoverClockPromise({ ...current, conversationId: 'first' }, [], granted), []);
    assert.deepEqual(
      await recoverClockPromise({ ...current, precedingCallerId: 'partial' }, [], granted),
      [],
    );
    assert.deepEqual(
      await recoverClockPromise({ ...current, prior: [{ ...current.prior[0], pinned: true }] }, [], granted),
      [],
    );
  });

  it('does not store a request to review Insights as a personal promise', () => {
    for (const quote of [
      'Use the review situations tool to tell me the next step of my active goal.',
      'Please invoke list_insights.',
    ]) {
      const claim = { kind: 'prospective', state: 'open', quote, previousId: null, verification: '' };
      assert.deepEqual(validateClaims(quote, { items: [claim] }), []);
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
