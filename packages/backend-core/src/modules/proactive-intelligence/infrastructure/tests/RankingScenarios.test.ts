import { strict as assert } from 'node:assert';
import { isMemoryToolReference } from '../../../../core/domain/services/memory/FreshChatPolicy.js';
import { contextualize } from '../../domain/ContextualEvidence.js';
import { defaults, day, personal, iso, type Candidate } from '../../domain/Insight.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { prioritize, reference, type Match } from '../../application/Selection.js';
import type { Account } from '../../application/Ports.js';
import type { Statement } from '../../domain/MemoryRules.js';

const time = Date.parse('2027-01-08T13:00Z');
const owner: Account = {
  userId: 'synthetic',
  revision: 1,
  settings: { ...defaults(), enabled: true },
  since: time - 2 * day,
  due: time,
};
function item(key: string, kind: Candidate['kind']): Match {
  const candidate: Candidate = {
    ...personal,
    key,
    kind,
    urgent: false,
    classification: 'verified',
    verifiedAt: iso(time),
    expiresAt: iso(time + day),
    title: key,
    summary: key,
    why: 'Current status',
    actions: [],
    evidence: [{ source: 'activity', observedAt: iso(time), label: 'Status', excerpt: 'Failure' }],
  };
  return { candidate, row: reference(owner, candidate, time) };
}
describe('Reproducible ranking and access scenarios', () => {
  it('applies extended fewer feedback only to its source and respects forgetting the rating', () => {
    const previous = item('rated', 'failure');
    previous.row.state = 'dismissed';
    previous.row.response = 'fewer';
    const same = item('same source', 'failure');
    const other = item('external build', 'failure');
    other.candidate.evidence[0].source = 'github:selected';
    const meeting = item('calendar', 'meeting');
    other.row.createdAt -= 1;
    meeting.row.createdAt -= 2;
    const account: Account = {
      ...owner,
      settings: {
        ...owner.settings,
        personalize: true,
        sources: ['activity', 'github:selected'],
        reliability: { ...defaultPolicy(), learnOutcomes: true },
      },
      signals: [
        {
          ...personal,
          id: previous.row.id,
          kind: 'failure',
          source: 'activity',
          ranked: true,
          reason: 'outcome_fewer',
          at: time,
          expires: time + 30 * day,
          journal: false,
        },
      ],
    };
    const choices = [previous, same, other, meeting];
    assert.deepEqual(prioritize(choices, account, time), [other, meeting, same]);
    assert.deepEqual(prioritize(choices, { ...account, signals: [] }, time), [same, other, meeting]);
  });

  it('excludes the entire capability and all underlying tools from Fresh', () => {
    for (const key of [
      'insights',
      'review_situations',
      'track_situation_update',
      'list_mail_tracking',
      'track_mail_reply',
      'schedule_mail_briefing',
      'cancel_mail_tracking',
      'start_situation',
      'list_insights',
      'get_insight_briefing',
      'show_insight',
      'record_insight_feedback',
      'preview_insight_action',
    ]) {
      assert.equal(isMemoryToolReference(key), true, key);
    }
  });
  it('attaches a verified procedure and a preceding incident only to the referenced resource', () => {
    const resource = '11ba70db-088b-4b4d-a01c-38aa2c79cfd5';
    const records: Statement[] = [
      { id: 'incident', quote: 'Watcher ' + resource + ' failed.', observed: time - day, basis: 'episode' },
      {
        id: 'check',
        quote: 'I reconnected Watcher ' + resource + '.',
        observed: time - day,
        check: 'I verified three completed checks.',
        basis: 'procedure',
      },
    ];
    const { candidate } = item('watcher:' + resource, 'failure');
    assert.equal(contextualize(records, candidate, false).evidence.length, 4);
    assert.equal(
      contextualize(records, { ...candidate, key: 'watcher:another-id' }, false).evidence.length,
      1,
    );
    assert.equal(contextualize(records.slice(0, 1), candidate, false).evidence.length, 2);
  });
  it('improves top-choice relevance over a recency tie-break at an identical alert volume without overriding urgency', () => {
    let standard = 0,
      personalized = 0;
    for (let incident = 0; incident < 100; incident++) {
      const high = item('reports-' + incident, 'failure'),
        low = item('less-' + incident, 'meeting');
      const answer = item('dismissed-' + incident, 'meeting');
      answer.row.response = 'fewer';
      answer.row.state = 'dismissed';
      low.row.createdAt += incident % 2 ? 1 : -1;
      const entries = [high, low, answer];
      const adapted = { ...owner, settings: { ...owner.settings, personalize: true } };
      standard += Number(prioritize(entries, owner, time)[0] === high);
      personalized += Number(prioritize(entries, adapted, time)[0] === high);
      low.candidate.urgent = true;
      assert.equal(prioritize(entries, adapted, time)[0], low);
      low.candidate.urgent = false;
      answer.row.response = null;
      assert.deepEqual(prioritize(entries, adapted, time), prioritize(entries, owner, time));
    }
    assert.equal(standard, 50);
    assert.equal(personalized, 100);
  });
  it('respects explicit preference without changing access or promoting a suggestion to fact', () => {
    const { candidate } = item('planning', 'meeting');
    const notes: Statement[] = [
      { id: 'pref', quote: 'I prefer meeting preparation', observed: time - day, basis: 'preference' },
    ];
    assert.equal(contextualize(notes, candidate, false).evidence.length, 1);
    assert.equal(contextualize(notes, candidate, true).evidence.length, 2);
    assert.equal(
      contextualize([{ ...notes[0], quote: 'I prefer fewer meeting briefs' }], candidate, true).evidence
        .length,
      1,
    );
  });
});
