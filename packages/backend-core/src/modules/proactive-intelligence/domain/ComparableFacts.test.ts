import assert from 'node:assert/strict';
import { day, iso } from './Insight.js';
import { memoryRules, type Statement } from './MemoryRules.js';

describe('Comparable current facts', () => {
  const now = Date.parse('2026-12-13T12:00Z');
  const scope = { projectId: 'alpine', assistantId: 'a' };
  const first: Statement = {
    id: 'a',
    basis: 'saved',
    quote: 'My daily limit is 20 requests.',
    observed: now,
  };
  const second: Statement = {
    id: 'b',
    basis: 'fact',
    quote: 'My daily limit is 30 requests.',
    observed: now - day,
  };
  const conflicts = (...records: Statement[]) =>
    memoryRules(records, scope, now, 'UTC').filter((item) => item.kind === 'conflict');

  it('keeps both original excerpts and expires when either claim is no longer current', () => {
    const pair = conflicts(second, first);
    assert.equal(pair.length, 1);
    assert.deepEqual(
      pair[0].evidence.map((item) => item.excerpt),
      [first.quote, second.quote],
    );
    assert.equal(pair[0].expiresAt, iso(second.observed + 7 * day));
    assert.equal(pair[0].projectId, scope.projectId);
    assert.equal(pair[0].assistantId, scope.assistantId);
    assert.equal(pair[0].urgent, false);
    assert.match(pair[0].title, /Which daily limit applies now\?/);
    assert.deepEqual(conflicts(first, second, { ...second, id: 'c', observed: now - 2 * day }), pair);
  });

  it('compares exact amounts only in matching units and recognizes host aliases', () => {
    for (const [subject, a, b] of [
      ['preferred host', 'Azure', 'local'],
      ['budget', 'USD 12.50', '15 USD'],
      ['weight', '70.5 kilograms', '72 kg'],
      ['storage limit', '8 GB', '16 GB'],
      ['timeout', '1 minute', '2 min'],
      ['daily goal', '1000', '2000'],
    ]) {
      assert.equal(
        conflicts(
          { ...first, quote: 'My ' + subject + ' is ' + a },
          { ...second, quote: 'My ' + subject + ' is ' + b },
        ).length,
        1,
        subject,
      );
    }
  });

  it('abstains on aliases, punctuation, unit changes, historical or conditional clauses and non-exclusive prose', () => {
    for (const [left, right] of [
      ['preferred host is Azure', 'preferred host is microsoft azure.'],
      ['preferred host is AWS', 'preferred host is Amazon Web Services'],
      ['preferred host is Local', 'preferred  host is  local.'],
      ['timeout is 60 seconds', 'timeout is 1 minute'],
      ['budget is $0010.50', 'budget is 10.5 dollars'],
      ['budget is USD 5', 'budget is EUR 10'],
      ['weight is 60 kg', 'weight is 180 lb'],
      ['storage limit is 8 GB', 'storage limit is 16 Gb'],
      ['daily goal is 10', 'daily goal is 20 steps'],
      ['budget is 30 USD this week', 'budget is 50 USD next week'],
      ['previous budget is 3', 'previous budget is 5'],
      ['budget is 30', 'budget is now 50'],
      ['budget is 30', 'budget is 50 if approved'],
      ['budget is 30', 'budget is about 35'],
      ['budget is 30', 'budget is at least 20'],
      ['preferred host is Azure', 'preferred host is local for testing'],
      ['preferred host is Azure', 'preferred host is actually local'],
      ['hobby is running', 'hobby is climbing'],
    ])
      assert.deepEqual(
        conflicts({ ...first, quote: 'My ' + left }, { ...second, quote: 'My ' + right }),
        [],
        right,
      );
  });

  it('excludes repeated, stale, future, non-factual and superseded evidence', () => {
    for (const patch of [
      { id: first.id },
      { observed: now - 7 * day },
      { observed: now + 1 },
      { basis: 'episode' as const },
    ])
      assert.deepEqual(conflicts(first, { ...second, ...patch }), []);
    assert.deepEqual(conflicts({ ...first, messageId: 'm' }, { ...second, messageId: 'm' }), []);
    assert.deepEqual(
      conflicts(first, second, {
        ...first,
        id: 'corrected',
        quote: 'My daily limit is now 45 requests.',
        observed: now - 1,
      }),
      [],
    );
    assert.deepEqual(
      conflicts(first, second, {
        ...first,
        id: 'correction',
        quote: 'Correction: my daily limit is 45 requests.',
        observed: now - 1,
      }),
      [],
    );
  });
});
