import assert from 'node:assert/strict';
import { iso, personal } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { memoryRules } from '../../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import { destinations, east, minute, owner, privateProject, replay, start, west } from './Engine.js';

// Authored separately from the detector vocabulary. Dates are oracle values, never
// rounded results from GAIA. Include clear promises, paraphrases and unsafe decoys.
const due = [
  ["I've got to proofread the garden labels by 1:18 pm today.", 18],
  ['I promised Mei I’d collect the maps today at 13:11.', 11],
  ['Today at 13:07 I have agreed to unlock the studio.', 7],
  ['I am due to upload the field notes at 1:29 PM today.', 29],
  ['I intend to check the telescope by 13:09 UTC today.', 9],
  ['I am responsible for returning the library kit today at 13:06.', 6],
  ['I have to send the first draft at 13:21 on 2028-01-11.', 21],
  ['I personally will file the orchard permit by 1:14 pm today.', 14],
  ['By 1:28 PM today, I will pack the blue prints.', 28],
  ['I promise that I’ll empty the drying rack by 13:12 today.', 12],
  ['I’m on the hook to send the tasting sheet by 1:15 PM today.', 15],
  ['Count on me to post the rehearsal notes by 13:17 today.', 17],
] as const;

const withhold = [
  'We might post the tickets today at 13:10.',
  'I have to send the draft today around 13:15.',
  'I was told I would have to check the forecast today at 13:10.',
  'I will call Dana at 1:23 PM today if the vendor confirms.',
  'Did I agree to update the schedule by 13:18 today?',
  'I will update the route by 1:18 PM today or by 2 PM tomorrow.',
  'I will not collect the maps by 13:11 today.',
  'Nia said “I have to review the binder by 1:20 pm today.”',
  'I will check the garden today at 12:55 pm.',
  'I will try to return the loaner at 13:06 today.',
  'I am no longer responsible for filing the permit at 13:14 today.',
  'I’ll bring the forms at 1:29 PM.',
];

export function checkWording() {
  function find(quote: string) {
    const records = [{ id: 'probe', basis: 'prospective' as const, observed: start, quote }];
    return memoryRules(records, personal, start, 'UTC').filter((c) => c.confirmedDueAt || c.urgent);
  }
  const missing: number[] = [];
  for (const [index, [quote, offset]] of due.entries()) {
    const matches = find(quote);
    if (matches.length === 0) missing.push(index + 1);
    else {
      assert.equal(matches.length, 1, quote);
      assert.equal(matches[0].confirmedDueAt, iso(start + offset * minute), quote);
      assert.equal(matches[0].urgent, true, quote);
    }
  }
  const falseAlerts = withhold.filter((quote) => find(quote).length > 0);
  assert.deepEqual(falseAlerts, [], 'Unsupported or unsafe deadline');
  return {
    positive: due.length,
    exact: due.length - missing.length,
    missedPhrases: missing,
    withheld: withhold.length,
    falseAlerts: falseAlerts.length,
  };
}

export function competingDeadlines() {
  return replay(
    {
      scopes: destinations,
      preferences: { dailyLimit: 2, level: 'balanced' },
      rules: { alertProjects: ['east', 'west'], bypassCooldown: true },
    },
    async (engine) => {
      // Reverse the due order relative to the account scan. A private project is
      // deliberately first by time. Its own inbox stays accessible, never alerted.
      engine.promise('case', 'I will review local invoices by 13:23 today.');
      engine.promise('case', 'I must inspect the garden tools at 13:15 today.', east);
      engine.promise('case', 'I intend to verify the coats by 13:06 today.', west);
      engine.promise('case', 'I will collect the key by 13:04 today.', privateProject);
      const sent = await engine.scan();
      const ids = await Promise.all(
        destinations.map(async (scope) => {
          const items = await engine.inbox(scope);
          assert.equal(items.length, 1);
          assert.equal(items[0].projectId, scope.projectId);
          return items[0].id;
        }),
      );
      assert.equal(new Set(ids).size, 4, 'Shared statement ID crossed scopes');
      assert.deepEqual(
        sent.map((s) => s.itemId),
        [ids[2], ids[1]],
        'Earliest authorized deadlines must win',
      );
      assert.deepEqual(await engine.scan(start + minute), [], 'Daily cap exceeded or duplicate sent');
      return { expected: 2, delivered: sent.length, heldByLimit: 1, heldByScope: 1 };
    },
  );
}

export function changedCommitments() {
  return replay({ preferences: { level: 'balanced' }, rules: { bypassCooldown: true } }, async (engine) => {
    engine.promise('dock', 'I need to check the pier at 13:21 today.');
    engine.promise('guest', 'I must greet the keynote speaker by 13:44 today.');
    const [first, ...unexpected] = await engine.scan();
    assert.deepEqual(unexpected, [], 'Interrupted before the second deadline was eligible');
    assert(first);
    const before = await engine.api.get(owner, first.itemId);
    const acknowledged = await engine.api.response(owner, first.itemId, {
      revision: before.revision,
      action: 'acknowledge',
    });
    engine.promise('dock', 'I need to check the pier at 14:12 today.');
    engine.promise('guest', 'I will not greet the keynote speaker at 13:44 today.');
    assert.deepEqual(await engine.scan(start + 2 * minute), []);
    const [moved, ...extra] = await engine.inbox();
    assert.equal(extra.length, 0);
    assert.equal(moved.id, first.itemId);
    assert.equal(moved.confirmedDueAt, iso(start + 72 * minute));
    assert.equal(moved.delivery?.acknowledged, false, 'Old acknowledgment silenced the new deadline');
    await assert.rejects(
      engine.api.response(owner, moved.id, { revision: acknowledged.revision, action: 'acknowledge' }),
      { statusCode: 409 },
    );
    assert.deepEqual(
      await engine.scan(start + 15 * minute),
      [],
      'Alert sent against an old date or cancellation',
    );
    const later = await engine.scan(start + 43 * minute);
    assert.deepEqual(
      later.map((a) => a.itemId),
      [first.itemId],
    );
    assert.notEqual(later[0].id, first.id);
    assert.deepEqual(await engine.scan(start + 45 * minute), [], 'Duplicate alert');
    return { expected: 2, delivered: 1 + later.length, cancelled: 1, staleResponsesRejected: 1 };
  });
}
