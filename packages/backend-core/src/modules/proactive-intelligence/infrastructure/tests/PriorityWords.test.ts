import { strict as assert } from 'node:assert';
import { defaults, personal, type Candidate, type Category } from '../../domain/Insight.js';
import { emptyContinuity } from '../../domain/continuity/Continuity.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { matchesPhrase, priorityRank } from '../../domain/reliability/Ranking.js';

function item(kind: Category, title: string, summary = ''): Candidate {
  const verifiedAt = '2026-12-14T14:00:00Z';
  return {
    ...personal,
    kind,
    title,
    summary,
    key: 'sample',
    classification: 'verified',
    why: 'Checked source',
    verifiedAt,
    expiresAt: '2026-12-15T14:00:00Z',
    urgent: false,
    actions: [],
    evidence: [{ source: 'activity', observedAt: verifiedAt, label: 'Status', excerpt: summary }],
  };
}

describe('Explicit insight priorities', () => {
  it('requires positive evidence of the qualified topic rather than a bag of category synonyms', () => {
    const phrase = 'Prioritize production failures';
    for (const event of [
      item('failure', 'Production build failed'),
      item('failure', 'PROD deploy failing'),
      item('failure', 'Watcher checks failed', 'Production health check'),
      item('failure', 'ＰＲＯＤＵＣＴＩＯＮ failure'),
      item('dependency', 'Production release check failed'),
    ])
      assert.equal(matchesPhrase(phrase, event), true, event.title);
    for (const event of [
      item('failure', 'Scheduled task failed'),
      item('failure', 'Staging build failed', 'Production is healthy.'),
      item('failure', 'Staging build failed', 'Production runs tomorrow.'),
      item('failure', 'Staging build failed', 'Production normal.'),
      item('failure', 'No production failures'),
      item('failure', 'Non-production build failed'),
      item('failure', 'Production failure resolved'),
      item('meeting', 'Review production failures'),
      item('commitment', 'I will review production failures tomorrow.'),
      item('dependency', 'Production deployment ready'),
      item('failure', 'Reproduction failed'),
    ])
      assert.equal(matchesPhrase(phrase, event), false, event.title);
    assert.equal(matchesPhrase('Failed builds', item('failure', 'Watcher checks failed')), false);
    assert.equal(matchesPhrase('Failed tasks', item('failure', 'Scheduled task failed')), true);
  });

  it('requires a current blocker and release evidence, excluding merged or unrelated dependencies', () => {
    const phrase = 'Release blockers';
    for (const event of [
      item('dependency', 'Release blocked by approval'),
      item('dependency', 'A missing review blocks the release'),
      item('dependency', 'Release blocker'),
      item('dependency', 'Dependency check failed · org/app#12', 'I will release after this PR merges.'),
    ])
      assert.equal(matchesPhrase(phrase, event), true, event.title);
    for (const event of [
      item('dependency', 'Release published'),
      item('dependency', 'The blocker was released'),
      item('dependency', 'Dependency merged', 'This PR was a release blocker.'),
      item('dependency', 'Dependency check failed', 'Prepare the demo'),
      item('dependency', 'Dependency check failed · org/release-tools#12', 'Prepare the demo'),
      item('dependency', 'Release is no longer blocked'),
      item('dependency', 'No release blockers remain'),
      item('dependency', 'Release blockers cleared'),
      item('dependency', 'Release changes', 'A different project is blocked.'),
      item('dependency', 'Update blocked'),
    ])
      assert.equal(matchesPhrase(phrase, event), false, event.title);
  });

  it('matches successful releases for a general topic without calling them blockers', () => {
    const completed = item('dependency', 'Release checks passed');
    assert.equal(matchesPhrase('Releases', completed), true);
    assert.equal(matchesPhrase('Release blockers', completed), false);
  });

  it('keeps comparisons directional and refuses negative or conditional requests', () => {
    const first = item('failure', 'Production task failed');
    const other = item('meeting', 'Stand-up');
    for (const join of ['over', 'above', 'rather than', 'instead of', 'ahead of']) {
      const phrase = 'I prefer production failures ' + join + ' meetings';
      assert.equal(matchesPhrase(phrase, first), true);
      assert.equal(matchesPhrase(phrase, other), false);
    }
    for (const phrase of [
      'Never prioritize failures',
      'I don’t prioritize failures',
      "Don't prioritize failures",
      'Ignore failures',
      'Deprioritize failures',
      'Fewer failures',
      'Only if production fails',
      'No failures',
      'Not failures',
      'Avoid production failures',
    ])
      assert.equal(matchesPhrase(phrase, first), false, phrase);
    assert.equal(matchesPhrase('Deadlines and meetings', other), true);
    assert.equal(matchesPhrase('Failures, meetings', first), true);
    assert.equal(matchesPhrase('Production and staging failures', item('meeting', 'Production')), false);
    assert.equal(matchesPhrase('Please prioritize', first), false);
  });

  it('preserves explicit order ahead of learned choices without outranking urgent and critical items', () => {
    const settings = {
      ...defaults(),
      personalize: true,
      reliability: {
        ...defaultPolicy(),
        priorities: ['Production failures', 'Meetings'],
        learnOutcomes: true,
      },
    };
    const production = item('failure', 'Production checks failed');
    const meeting = item('meeting', 'Stand-up');
    const stated = item('commitment', 'Follow up');
    stated.evidence.push({ ...stated.evidence[0], label: 'Stated priority' });
    const learned = { ...emptyContinuity(), tuning: [{ ...personal, kind: stated.kind, raise: true }] };
    const rank = (candidate: Candidate) => priorityRank(settings, candidate, undefined, true, learned);
    assert.ok(rank(production) > rank(meeting));
    assert.ok(rank(meeting) > rank(stated));
    assert.ok(rank(stated) > rank(item('commitment', 'Follow up')));
    assert.ok(rank({ ...meeting, urgent: true }) > rank(production));
    assert.ok(priorityRank(settings, stated, { protected: true }, false) > rank(production));
    assert.equal(priorityRank(settings, production, undefined, false), rank(production));
    assert.equal(priorityRank(settings, stated, undefined, false), 0);
    settings.reliability.priorities.reverse();
    assert.ok(rank(meeting) > rank(production));
  });

  it('never promotes suggestions, historical items or incidental context from prior incidents', () => {
    const c = item('failure', 'Staging task failed');
    c.evidence.push({ ...c.evidence[0], label: 'Prior incident', excerpt: 'Production failure' });
    assert.equal(matchesPhrase('Production failures', c), false);
    assert.equal(matchesPhrase('Failures', { ...c, historical: true }), false);
    assert.equal(matchesPhrase('Failures', { ...c, classification: 'suggestion' }), false);
  });
});
