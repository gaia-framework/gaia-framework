import assert from 'node:assert/strict';
import { day, personal } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { owner, replay, start, type Engine } from './Engine.js';

async function checkBuild(engine: Engine, index: number, expected: number) {
  engine.now = start + index * day;
  engine.records = [engine.event('failure', 'Packaging check ' + index + ' failed')];
  const sent = await engine.scan();
  assert.equal(sent.length, expected, 'Unexpected interruption count on day ' + index);
  const items = await engine.inbox();
  assert.equal(items.length, 1, 'A hold removed an item from the inbox');
  return items[0];
}

async function collectRatings(engine: Engine) {
  const ratings = ['useful', 'incorrect', 'missed', 'incorrect'] as const;
  for (const [index, action] of ratings.entries()) {
    const item = await checkBuild(engine, index, 1);
    await engine.api.response(owner, item.id, { action, revision: item.revision });
    const page = await engine.api.continuity.read(owner, personal);
    if (index < ratings.length - 1) assert(!page.suggestions.some((s) => s.question));
  }
}

export function clarificationReplay() {
  return replay(
    { preferences: { briefingTime: '15:00' }, rules: { learnOutcomes: true } },
    async (engine) => {
      const api = engine.api.continuity;
      const original = await engine.api.settings(owner);
      await collectRatings(engine);
      const before = await api.read(owner, personal);
      const question = before.suggestions.find((s) => s.question);
      assert(question?.evidence, 'Expected a supported clarification after mixed ratings');
      assert.match(question.text, /release/);
      // A question alone has no effect. Only explicit acceptance should hold routine updates.
      await checkBuild(engine, 4, 1);
      const accepted = await api.update(owner, {
        action: 'accept_suggestion',
        revision: before.revision,
        id: question.id,
      });
      const undo = accepted.suggestions.find((s) => s.undo);
      assert(undo && undo.effect === 'briefing');
      await checkBuild(engine, 5, 0);
      const goal = await api.update(owner, {
        action: 'save_goal',
        revision: accepted.revision,
        title: 'App release',
        state: 'active',
        steps: [{ label: 'npm @demo/app@2.3.1', done: false }],
      });
      await checkBuild(engine, 6, 1);
      const closed = await api.update(owner, {
        action: 'delete_goal',
        id: goal.goals[0].id,
        revision: goal.revision,
      });
      await checkBuild(engine, 7, 0);
      const restored = await api.update(owner, {
        action: 'accept_suggestion',
        revision: closed.revision,
        id: undo.id,
      });
      await checkBuild(engine, 8, 1);
      const dismissed = await api.update(owner, {
        action: 'dismiss_suggestion',
        revision: restored.revision,
        id: question.id,
      });
      assert(
        !dismissed.suggestions.some((s) => s.id === question.id),
        'Dismissed question was immediately repeated',
      );
      const after = await engine.api.settings(owner);
      assert.deepEqual(
        after,
        { ...original, revision: after.revision },
        'Changed permissions or account settings',
      );
      return { asked: 1, intentionalHolds: 2, activeReleaseDelivered: 1, restoredDelivery: 1 };
    },
  );
}
