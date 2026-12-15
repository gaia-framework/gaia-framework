import { strict as assert } from 'node:assert';
import { day, iso, personal, type Candidate } from './Insight.js';
import { memoryRules, type Statement } from './MemoryRules.js';
import { contextualize } from './ContextualEvidence.js';

const now = Date.parse('2027-03-10T12:00Z');
const usual = 'I checked the test results then I prepared the report.';
function episode(days: number, quote = usual): Statement {
  return {
    basis: 'episode',
    observed: now - days * day,
    quote,
    id: String(days),
    conversationId: 'c' + days,
  };
}

describe('Evidence for optional suggestions', () => {
  it('matches completed steps in order and keeps the three exact citations', () => {
    const records = [
      episode(2),
      episode(0, 'I checked the test results, and then prepared the report.'),
      episode(1),
      episode(6),
    ];
    const found = memoryRules(records, personal, now, 'UTC');
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].actions, ['draft']);
    assert.equal(found[0].classification, 'suggestion');
    assert.equal(found[0].urgent, false);
    assert.deepEqual(
      found[0].evidence.map((x) => x.excerpt),
      [records[1].quote, usual, usual],
    );
  });
  it('rejects reversed, failed, untrusted or repeated work and future evidence', () => {
    for (const other of [
      episode(-1),
      episode(0.5),
      { ...episode(2), conversationId: 'c0' },
      episode(2, 'I prepared the report then I checked the test results'),
      episode(2, 'I checked the unit tests then I prepared the report'),
    ])
      assert.deepEqual(memoryRules([episode(0), episode(1), other], personal, now, 'UTC'), []);
    for (const quote of [
      'I checked the logs but failed',
      'I checked the report if asked',
      'I sent the approval',
      'I sent the password to Sam',
      'I reviewed the report for alice@example.org',
      'I ran the export with session 9876',
    ]) {
      assert.deepEqual(
        memoryRules(
          [0, 1, 2].map((d) => episode(d, quote)),
          personal,
          now,
          'UTC',
        ),
        [],
        quote,
      );
    }
  });
  it('suggests a brief only for an opted-in, corroborated and timely calendar opportunity', () => {
    const event: Candidate = {
      ...personal,
      key: 'occurrence',
      kind: 'meeting',
      title: 'Bring plans',
      actions: ['draft'],
      summary: 'Next hour',
      why: 'An accepted meeting.',
      classification: 'verified',
      verifiedAt: iso(now),
      expiresAt: iso(now + 3600000),
      urgent: false,
      evidence: [
        { label: 'Work', source: 'calendar:account:id', observedAt: iso(now), excerpt: 'Next hour' },
      ],
    };
    const pref: Statement = { ...episode(1, 'I prefer meeting briefs.'), basis: 'preference' };
    const result = contextualize([pref], event, true, true);
    assert.match(result.why, /Consider drafting/);
    assert.equal(result.evidence.length, 2);
    assert.deepEqual(result.actions, event.actions);
    assert.equal(result.urgent, false);
    assert.equal(contextualize([pref], event, true).why, event.why);
    assert.equal(contextualize([pref], event, false, true).why, event.why);
    for (const edit of [
      { projectId: 'p' },
      { expiresAt: iso(now) },
      { expiresAt: iso(now + 2 * day) },
      { evidence: [] },
      { classification: 'suggestion' as const },
    ]) {
      assert.equal(contextualize([pref], { ...event, ...edit }, true, true).why, event.why);
    }
    for (const quote of [
      'I prefer fewer meeting briefs',
      'I prefer meeting briefs if asked',
      'I prefer meeting briefs for the team',
    ]) {
      assert.equal(contextualize([{ ...pref, quote }], event, true, true).why, event.why);
    }
  });
});
