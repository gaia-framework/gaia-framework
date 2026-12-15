import assert from 'node:assert/strict';
import { day } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { minute, owner, replay, start, type Engine } from './Engine.js';

export type Profile = 'silent' | 'sparse' | 'noisy' | 'contradictory' | 'switching' | 'explicit' | 'behavior';

interface Schedule {
  meetingLatest: boolean[];
  wrongRating: boolean[];
}

async function choose(engine: Engine, index: number, meetingLatest: boolean) {
  engine.now = start + index * day;
  const meeting = engine.event(
    'meeting',
    'Walk through the consignment ' + index,
    undefined,
    'calendar:work',
  );
  const failure = engine.event('failure', 'Production crating check failed ' + index, undefined, 'activity');
  // Stagger arrival under a busy hold so there is never a tie settled by random IDs.
  // Both are available at the same instant when the hold ends.
  engine.busy = true;
  const events = meetingLatest ? [failure, meeting] : [meeting, failure];
  engine.records = events.slice(0, 1);
  assert.deepEqual(await engine.scan(), []);
  engine.records = events;
  engine.busy = false;
  const notices = await engine.scan(engine.now + minute);
  assert.equal(notices.length, 1, 'Expected one interruption after the hold ended');
  const inbox = await engine.inbox();
  assert.equal(inbox.length, 2);
  const picked = inbox.find((i) => i.id === notices[0].itemId);
  assert(picked, 'Delivery missing from the inbox');
  return picked;
}

function answer(profile: Profile, index: number, useful: boolean, wrongRating: boolean) {
  if (profile === 'silent' || profile === 'behavior') return;
  if (profile === 'sparse' && index % 9 !== 1) return;
  const invert = (profile === 'noisy' && index % 4 === 0) || (profile === 'contradictory' && wrongRating);
  return useful !== invert ? 'useful' : 'incorrect';
}

export function ranking(profile: Profile, days: number, schedule?: Schedule) {
  return replay(
    {
      preferences: { dailyLimit: 1 },
      rules: {
        priorities: profile === 'explicit' ? ['Production failures'] : [],
        learnBehavior: profile === 'behavior',
        learnOutcomes: !['silent', 'behavior'].includes(profile),
      },
    },
    async (engine) => {
      let hits = 0;
      let feedback = 0;
      let afterChange = 0;
      let streak = 0;
      let longestUnwanted = 0;
      for (let i = 0; i < days; i++) {
        const item = await choose(engine, i, schedule?.meetingLatest[i] ?? i % 2 === 0);
        const changed = profile === 'switching' && i >= days / 2;
        const useful = item.kind === (changed ? 'meeting' : 'failure');
        if (useful) hits++;
        if (useful && changed) afterChange++;
        streak = useful ? 0 : streak + 1;
        longestUnwanted = Math.max(longestUnwanted, streak);
        const action = answer(profile, i, useful, schedule?.wrongRating[i] ?? i % 2 === 0);
        if (action) {
          // Explicit priorities are challenged with consistently wrong feedback.
          const rating = profile === 'explicit' ? 'incorrect' : action;
          await engine.api.response(owner, item.id, {
            action: rating,
            revision: item.revision,
          });
          feedback++;
        }
        if (profile === 'behavior' && !useful) {
          await engine.api.feedback(owner, item.id, {
            action: 'dismiss',
            revision: item.revision,
          });
          feedback++;
        }
      }
      return {
        profile,
        decisions: days,
        feedback,
        hits,
        unwanted: days - hits,
        longestUnwanted,
        afterChange: profile === 'switching' ? afterChange : null,
      };
    },
  );
}

export async function compareRanking(days: number) {
  const reports = [];
  for (const profile of [
    'silent',
    'sparse',
    'noisy',
    'contradictory',
    'switching',
    'explicit',
    'behavior',
  ] as const)
    reports.push(await ranking(profile, days));
  const [baseline, sparse, noisy, conflicting, changed, explicit, behavior] = reports;
  assert.equal(baseline.hits, days / 2);
  assert.equal(explicit.hits, days, 'An inferred signal defeated a current explicit preference');
  assert(sparse.hits >= baseline.hits, 'Sparse preferences regressed against recency');
  assert(noisy.hits >= baseline.hits, 'Noise regressed against recency');
  // Opposed ratings carry no reliable preference. Allow one pair of mistakes
  // during warm-up, but reject a lasting feedback loop that defeats recency.
  assert(conflicting.hits >= baseline.hits - 2, 'Alternating ratings caused a persistent wrong preference');
  assert(changed.hits >= baseline.hits, 'Changing preferences regressed against recency');
  const reversalHits = changed.afterChange ?? 0;
  assert(reversalHits >= days / 4, 'Did worse than recency after the preference reversal');
  assert(days / 2 - reversalHits <= 7, 'Over a week of unwanted alerts after the preference reversal');
  assert(behavior.hits > baseline.hits, 'Consistent dismissals were ignored');
  return reports;
}
