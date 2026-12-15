// Run only against a disposable Insights fixture with Adaptive Identity and memory enabled.
import assert from 'node:assert/strict';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { db, seed } from './ControlsFixture.mts';

const path = root + '/preferences';
const goals = root + '/continuity';
const save = async (changes: object) =>
  api(path, { revision: (await api(path)).revision, ...changes }, 'PATCH');
const change = async (changes: object, status?: number) =>
  api(goals, { revision: (await api(path)).revision, ...changes }, 'POST', status);
interface Card {
  evidence: { conversationId?: string }[];
  revision: number;
  investigation?: string;
  id: string;
}
const load = async (conversationId: string) =>
  waitFor(
    async (): Promise<Card | undefined> =>
      (await api(root)).items.find((card: Card) =>
        card.evidence.some((e) => e.conversationId === conversationId),
      ),
    'grounded commitment',
  );
const respond = (item: Card, action: string) =>
  api(root + '/' + item.id + '/feedback', { revision: item.revision, action });

async function verifyDestinations(goal: object, personalId: string) {
  const project = await api('/projects', { name: 'Isolated nursery', memoryMode: 'project-only' });
  const assistant = await api('/assistants', {
    name: 'Inventory guide',
    model: process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini',
    instructions: 'Answer briefly.',
    description: 'Disposable owner test',
  });
  const { sources } = await api(path);
  const grants = [...sources, 'project:' + project.id, 'assistant:' + assistant.id];
  await save({ sources: grants });
  const scope = { projectId: project.id, assistantId: assistant.id };
  const scoped = goals + '?projectId=' + project.id + '&assistantId=' + assistant.id;
  await change({ ...goal, ...scope, id: personalId }, 404);
  const privateView = await change({ ...goal, ...scope, title: 'Check trial greenhouse' });
  assert.equal(privateView.goals.length, 1);
  assert.deepEqual(privateView.signals, []);
  assert.equal((await api(goals)).goals[0].id, personalId);
  assert.deepEqual((await api(goals + '?projectId=' + project.id)).goals, []);
  assert.deepEqual((await api(goals + '?assistantId=' + assistant.id)).goals, []);
  await change({ action: 'delete_goal', id: privateView.goals[0].id }, 404);
  await save({ sources });
  await api(scoped, undefined, 'GET', 404);
  await save({ sources: grants });
  assert.deepEqual((await api(scoped)).goals, []);
  await save({ sources });
  console.log('PASS personal, project, assistant and combined scope isolation, revocation and re-grant');
}

try {
  const { id: userId } = await db('users').where({ email: fixture.email }).first('id');
  const prefs = await api(path);
  const current = await api('/me/identity');
  if (current.mode !== 'learn')
    await api('/me/identity', { mode: 'learn', revision: current.revision }, 'PUT');
  await save({
    sources: [...new Set([...prefs.sources, 'identity', 'learned'])],
    personalize: true,
    reflectOnFeedback: true,
    reliability: { ...prefs.reliability, learnOutcomes: true },
    investigate: true,
    push: false,
    toast: false,
    voice: false,
    model: false,
  });
  const initial = await change({
    action: 'settings',
    rememberFeedback: true,
    smartCatchUp: true,
    backgroundInvestigations: true,
  });
  const goal = {
    action: 'save_goal',
    title: 'Botanical inventory',
    state: 'active',
    steps: [{ label: 'Count the trays', done: false }],
  };
  await change({ ...goal, steps: [{ label: 'npm invalid@latest', done: true }] }, 400);
  const created = await change(goal);
  await api(goals, { revision: initial.revision, ...goal }, 'POST', 409);
  assert.ok(created.goals.some((g: { title: string }) => g.title === goal.title));
  const examples = [];
  for (const plant of ['alpine roses', 'olive trees', 'winter jasmine']) {
    const source = await seed(
      userId,
      true,
      'I will check the botanical inventory of ' + plant + ' tomorrow at 5 PM.',
    );
    const item = await load(source.conversationId);
    assert.ok(item.investigation?.includes('evidence'));
    const list = await api(goals);
    assert.ok(list.groups.some((g: { itemIds: string[] }) => g.itemIds.includes(item.id)));
    assert.ok(list.goals.some((g: { matches: string[] }) => g.matches.includes(item.id)));
    examples.push(await respond(item, 'fewer'));
    if (examples.length === 1) await change({ action: 'settings', reviewBehavior: true });
    if (examples.length === 2) assert.deepEqual((await api(goals)).reflections, []);
  }
  const review = await waitFor(async () => {
    const result = await api(goals);
    return result.reflections.length ? result : undefined;
  }, 'periodic reflection');
  assert.match(review.reflections[0], /2 commitment/);
  assert.equal(review.signals.length, 3);
  const proposal = review.suggestions.find((s: { evidence?: string }) =>
    s.evidence?.includes('Adaptive Identity'),
  );
  assert.match(proposal?.evidence, /2 commitment/);
  assert(!('supportIds' in proposal), 'Internal approval references leaked to the client');
  const applied = await change({ action: 'accept_suggestion', id: proposal.id });
  const revert = applied.suggestions.find((s: { undo?: boolean }) => s.undo);
  assert(revert);
  await change({ action: 'accept_suggestion', id: revert.id });
  await verifyDestinations(goal, created.goals[0].id);
  console.log(
    'PASS live goal matches, grouped catch-up, investigations, stale writes and consent-bounded feedback review',
  );
  await respond(examples[2], 'undo');
  assert.deepEqual((await api(goals)).reflections, []);
  const removed = await change({ action: 'reset', id: examples[0].id });
  assert.equal(removed.signals.length, 1);
  await change({ action: 'settings', reviewBehavior: false });
  await change({ action: 'settings', reviewBehavior: true });
  assert.equal((await db('insight_learning').where({ userId, journal: true })).length, 0);
  await change({ action: 'reset' });
  assert.deepEqual((await api(goals)).signals, []);
  await save({ shadow: true });
  await api(goals, undefined, 'GET', 404);
  await save({ shadow: false, enabled: false });
  assert.equal((await db('insight_learning').where({ userId })).length, 0);
  assert.equal((await db('insight_accounts').where({ userId }).first()).continuity, null);
  console.log('PASS undo, per-signal reset, revocation, Preview only and account cleanup');
} finally {
  await db.destroy();
}
