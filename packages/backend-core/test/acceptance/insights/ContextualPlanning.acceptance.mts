// Only run against an isolated disposable owner. No provider writes are required.
import assert from 'node:assert/strict';
import { api, root } from './DisposableInsightsOwner.mts';

const path = root + '/continuity';
const prefs = root + '/preferences';
const before = await api(prefs);
const planning = root + '/planning';
const time = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();

await api(
  prefs,
  {
    revision: before.revision,
    enabled: true,
    shadow: false,
    categories: ['commitment'],
    sources: [],
    model: false,
    push: false,
    voice: false,
    toast: false,
    reliability: { ...before.reliability, planning: true },
  },
  'PATCH',
);
let state = await api(path);
assert.equal(state.goals.length, 0, 'Use a clean owner without prior goals');
state = await api(path, {
  action: 'settings',
  revision: state.revision,
  timeZone: 'UTC',
  workSchedule: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, start: '00:00', end: '23:59' })),
});
for (const [title, label, minutes] of [
  ['Android release', 'Review the Android compatibility changes', 12],
  ['Windows release', 'Check desktop packaging', 30],
] as const) {
  state = await api(path, {
    action: 'save_goal',
    revision: state.revision,
    title,
    state: 'active',
    targetAt: time(minutes * 20),
    steps: [{ label, minutes, done: false }],
  });
}

const { revision, goals } = state;
const goalId = goals.find((g: { title: string }) => g.title === 'Android release').id;
const other = goals.find((g: { id: string }) => g.id !== goalId).id;
const ask = (availableMinutes: number) => api(planning + '/next', { revision, availableMinutes });
const scenario = (value: object, status = 200) =>
  api(planning + '/scenario', { revision, goalId, scenario: value }, 'POST', status);

assert.equal((await ask(5)).status, 'no_fit');
const result = await ask(20);
// The default end of a shift can shorten the interval during the last few UTC minutes.
if (result.availableMinutes >= 12) assert.equal(result.recommendation?.goalId, goalId);
else assert.equal(result.status, 'no_fit');
const effort = await scenario({ type: 'effort', minutes: 45, step: 1 });
assert.equal(effort.current.milestones[0].minutes, 12);
assert.equal(effort.proposed.milestones[0].minutes, 45);
await scenario({ type: 'target', targetAt: time(300) });
await scenario({ type: 'delay_start', startAt: time(150) });
await scenario({ type: 'busy', startAt: time(90), endAt: time(150) });
await scenario({ type: 'prioritize', beforeGoalId: other });
await scenario({ type: 'dependency', availableAt: time(5) }, 400);
await api(planning + '/next', { revision: revision - 1, availableMinutes: 25 }, 'POST', 409);
const after = await api(path);
assert.equal(after.revision, revision);
assert.deepEqual(after.goals, goals);
const defaults = await api('/memories/chat-default');
assert.equal(defaults.workUpdatesSupported, true);
const conversation = await api('/conversations', {
  title: 'Planning policy',
  model: 'openai/gpt-5.4-mini',
  workUpdates: 'on_request',
  fresh: false,
});
assert.equal(conversation.workUpdates, 'on_request');
console.log(
  'PASS contextual planning, five comparisons, unavailable dependency, stale revision, quiet chat, no goal writes',
);
