import assert from 'node:assert/strict';
import { compareTendencies } from '../../../src/core/infrastructure/ai/memory/IdentityTendencyComparison.js';
import type { ReflectionTask } from '../../../src/core/application/services/identity/IdentityReflection.js';
import type { ReflectionProposal } from '../../../src/core/domain/models/identity/AdaptiveIdentity.js';

describe('Independent evidence for differently worded identity tendencies', () => {
  const current = {
    kind: 'lesson' as const,
    content: 'Two directions at a time worked in our rehearsal.',
    evidence: 'I completed the new route when we paired the directions.',
  };
  const prior = {
    id: 'prior',
    revision: 4,
    kind: 'lesson',
    content: 'I group navigation steps into pairs.',
    evidence: 'My first route went well because your prompts came in pairs.',
  };
  const task: ReflectionTask = {
    source: current.evidence,
    lease: 'test',
    messageId: 'current',
    userId: 'owner',
    comparisonCandidates: [prior],
    reserveComparison: async () => true,
  };
  const evaluated = (choice: string) => ({
    occasion: 'independent_event',
    sameApproachAndSubject: true,
    compatibleConditions: true,
    earlier: 'favorable',
    current: 'favorable',
    choice,
  });
  const yes = async () => JSON.stringify({ current_0: evaluated('supports:0') });
  it('preserves both wordings, grounding and compared revision', async () => {
    const [result] = await compareTendencies(task, [current], yes);
    assert.deepEqual(result, { ...current, corroborates: { id: prior.id, revision: prior.revision } });
  });
  it('declines uncertain, ambiguous, unrelated or invalid nominations', async () => {
    for (const choice of [
      null,
      evaluated('supports:1'),
      evaluated('contradicts:0'),
      ['supports:0', 'supports:0'],
      { ...evaluated('supports:0'), occasion: 'same_event' },
      { ...evaluated('supports:0'), sameApproachAndSubject: false },
      { ...evaluated('supports:0'), compatibleConditions: false },
      { ...evaluated('supports:0'), current: 'unfavorable' },
      { ...evaluated('supports:0'), earlier: 'unclear', current: 'unclear' },
    ]) {
      assert.deepEqual(
        await compareTendencies(task, [current], async () => JSON.stringify({ current_0: choice })),
        [current],
      );
    }
  });

  it('offers independent support and same-destination corrections as distinct per-record choices', async () => {
    const experience = { ...current, kind: 'experience' as const };
    const repeated = Array.from({ length: 20 }, (_, i) => ({
      ...prior,
      content: current.content + ' ' + i,
      id: 'x' + i,
      kind: 'experience',
      sameDestination: true,
    }));
    const differentProject = { ...prior, id: 'cross', sameDestination: false, independentConversation: true };
    const input = { ...task, comparisonCandidates: [...repeated, differentProject] };
    const [linked] = await compareTendencies(input, [experience], async ({ messages, outputSchema }) => {
      const payload = JSON.parse(messages[0].content[0].text);
      const visible = payload.prior as { prior: number; content: string; kind: string }[];
      const targetIndex = visible.find((candidate) => candidate.content === prior.content)!.prior;
      const localIndex = visible.find((candidate) => candidate.kind === 'experience')!.prior;
      assert.ok(visible.length <= 16);
      assert.deepEqual(payload.current[0].allowedSupports, [targetIndex]);
      assert.ok(payload.current[0].allowedJournalRelations.includes(localIndex));
      assert.ok(!payload.current[0].allowedJournalRelations.includes(targetIndex));
      const schema = JSON.stringify(outputSchema.schema);
      assert.ok(!schema.includes('"supports:' + localIndex + '"'));
      assert.ok(!schema.includes('"contradicts:' + targetIndex + '"'));
      return JSON.stringify({ current_0: evaluated('supports:' + targetIndex) });
    });
    assert.deepEqual(linked.corroborates, { id: 'cross', revision: prior.revision });
  });

  it('permits a same-destination contradiction while excluding same-chat support', async () => {
    const input = {
      ...task,
      comparisonCandidates: [{ ...prior, sameDestination: true, independentConversation: false }],
    };
    const [result] = await compareTendencies(input, [current], async ({ messages }) => {
      const menu = JSON.parse(messages[0].content[0].text).current[0];
      assert.deepEqual(menu.allowedSupports, []);
      assert.deepEqual(menu.allowedJournalRelations, [0]);
      return JSON.stringify({ current_0: { ...evaluated('contradicts:0'), current: 'unfavorable' } });
    });
    assert.deepEqual(result.related, { id: prior.id, revision: prior.revision, relation: 'contradicts' });
  });

  it('requires evidence of the same incident for derivation or an explicit revision for replacement', async () => {
    const scoped = { ...task, comparisonCandidates: [{ ...prior, sameDestination: true }] };
    for (const [relation, required] of [
      ['derived_from', 'same_event'],
      ['supersedes', 'explicit_revision'],
    ]) {
      const choice = evaluated(relation + ':0');
      const attempt = (occasion: string) =>
        compareTendencies(scoped, [current], async () =>
          JSON.stringify({ current_0: { ...choice, occasion } }),
        );
      assert.deepEqual(await attempt('independent_event'), [current]);
      assert.equal((await attempt(required))[0].related?.relation, relation);
    }
  });

  it('does not spend model budget on ineligible, dependent or repeated evidence', async () => {
    const unexpected = async () => {
      throw new Error('unexpected comparison request');
    };
    for (const item of [
      { ...current, related: { id: prior.id, revision: 4, relation: 'derived_from' } },
    ] as ReflectionProposal[]) {
      assert.deepEqual(await compareTendencies(task, [item], unexpected), [item]);
    }
    assert.deepEqual(
      await compareTendencies({ ...task, reserveComparison: async () => false }, [current], unexpected),
      [current],
    );
    assert.deepEqual(
      await compareTendencies(
        { ...task, comparisonCandidates: [{ ...prior, evidence: current.evidence }] },
        [current],
        unexpected,
      ),
      [current],
    );
  });
});
