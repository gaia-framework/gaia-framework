import type { JournalEntry, JournalPage } from '../../../src/core/domain/models/identity/AdaptiveIdentity.js';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const fixturePath = process.env.GAIA_IDENTITY_LOCAL_FIXTURE;
assert(fixturePath, 'Provide a disposable loopback fixture including api, token and model.');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const url = new URL(fixture.api);
const port = Number(url.port);
assert.equal(url.href, 'http://127.0.0.1:' + port + '/api/v1');
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const apiOrigin = 'http://127.0.0.1:' + port;
const proof = new Database(join(fixture.directory, 'test.sqlite'), { readonly: true });
function hits(runId: string) {
  const rows = proof
    .prepare('SELECT displayResult FROM tool_invocations WHERE runId = ? AND functionName = ? AND status = ?')
    .all(runId, 'search_self_memories', 'completed') as { displayResult: string }[];
  assert.ok(rows.length, 'The actual retrieval tool must complete.');
  return rows.flatMap(
    (row) => JSON.parse(row.displayResult).value.entries as { id: string; projectId: string | null }[],
  );
}
async function request(path: string, method = 'GET', body?: unknown) {
  const { token } = JSON.parse(await readFile(fixturePath!, 'utf8'));
  // Treat API-returned IDs as data. Allow only plain path segments and encode the query separately.
  const [pathname, query] = path.split('?', 2);
  const segments = pathname.slice(1).split('/');
  assert.ok(pathname.startsWith('/') && segments.every((segment) => /^[a-z0-9_-]+$/i.test(segment)));
  const target = new URL(
    '/api/v1/' + segments.map((segment) => encodeURIComponent(segment)).join('/'),
    apiOrigin,
  );
  target.search = new URLSearchParams(query).toString();
  return fetch(target, {
    redirect: 'error',
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function api<T = unknown>(path: string, method?: string, body?: unknown): Promise<T> {
  const response = await request(path, method, body);
  assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
  return (response.status === 204 ? undefined : await response.json()) as T;
}
async function until<T>(fn: () => Promise<T | undefined>) {
  const start = Date.now();
  do {
    const value = await fn();
    if (value !== undefined) return value;
    await delay(750);
  } while (Date.now() - start < 95_000);
  throw new Error('Timed out waiting for an observable result.');
}
async function turn(conversationId: string, text: string, tools: string[] = []) {
  const run = await api<{ runId: string }>('/runs', 'POST', {
    conversationId,
    model: fixture.model,
    content: [{ type: 'text', text }],
    tools: tools.map((name) => ({ name })),
  });
  return until(async () => {
    const status = await api<{ run?: { status: string }; status?: string }>('/runs/' + run.runId);
    if ((status.run?.status ?? status.status) === 'failed') throw new Error('Acceptance Run failed.');
    if ((status.run?.status ?? status.status) !== 'completed') return;
    return { runId: run.runId, result: await api('/runs/' + run.runId + '/result') };
  });
}
const suffix = randomUUID().slice(0, 8);
const voicePace = 'unhurried ' + suffix;
const project = await api<{ id: string; revision: number }>('/projects', 'POST', {
  name: 'Adaptive voice lab ' + suffix,
  memoryMode: 'default',
});
async function chat(fields: object = {}) {
  return (
    await api<{ id: string }>('/conversations', 'POST', {
      title: 'Identity acceptance ' + suffix,
      model: fixture.model,
      ...fields,
    })
  ).id;
}
const root = '/me/identity';
const original = await api<{ revision: number }>(root);
await api(root, 'PUT', { mode: 'learn', revision: original.revision });
if (process.env.GAIA_TEST_ONLY_TENDENCIES !== 'true') {
  const sourceChat = await chat({ projectId: project.id });
  const evidence =
    'We tested the ' + voicePace + ' voice together and I confirmed the longer pauses worked well.';
  await turn(sourceChat, evidence);
  const learned = await until(async () => {
    const { entries } = await api<JournalPage>(root + '/journal?projectId=' + project.id);
    return entries.find(
      (entry: { conversationId: string; evidence: string }) =>
        entry.conversationId === sourceChat && evidence.includes(entry.evidence),
    );
  });
  assert.equal(learned.author, 'identity');
  const independentChat = await chat();
  const recall = await turn(
    independentChat,
    'Use search_self_memories with the exact query ' +
      suffix +
      ' and no kind filter. Report the matching voice entry.',
    ['search_self_memories'],
  );
  assert.ok(
    hits(recall.runId).some((hit) => hit.projectId === project.id),
    'Default-project evidence should be recalled in a different chat.',
  );
  const named = '/assistants/' + fixture.assistants.web + '/identity';
  assert.equal((await api<JournalPage>(named + '/journal?projectId=' + project.id)).entries.length, 0);
  const freshChat = await chat({ fresh: true, projectId: project.id });
  await turn(
    freshChat,
    'We tested a completely different ' + suffix + ' fresh tempo; I loved your slowed delivery.',
  );
  const freshItems = (await api<JournalPage>(root + '/journal?projectId=' + project.id)).entries.filter(
    (entry: { conversationId: string }) => entry.conversationId === freshChat,
  );
  assert.equal(freshItems.length, 0);
  assert.equal(
    (
      proof
        .prepare(
          'SELECT COUNT(*) AS n FROM adaptive_sources a JOIN memory_sources s ON s.messageId = a.messageId WHERE s.conversationId = ?',
        )
        .get(freshChat) as { n: number }
    ).n,
    0,
  );
  const corrected = await api<JournalEntry>(root + '/journal/' + learned.id, 'PATCH', {
    revision: learned.revision,
    content: 'We tried a softer ' + suffix + ' tempo.',
    pinned: true,
  });
  assert.equal(corrected.author, 'owner');
  assert.equal((await api<JournalPage>(root + '/journal/' + learned.id + '/revisions')).entries.length, 2);
  await api('/projects/' + project.id, 'PATCH', {
    expectedRevision: project.revision,
    memoryMode: 'project-only',
  });
  const scopeProbe =
    'Use search_self_memories with the exact query ' +
    suffix +
    ' and no kind filter. Report whether there is a matching journal entry.';
  const outside = await turn(await chat(), scopeProbe, ['search_self_memories']);
  assert.ok(
    hits(outside.runId).every((hit) => hit.projectId !== project.id),
    'No project-only entry may leave the project.',
  );
  const inside = await turn(await chat({ projectId: project.id }), scopeProbe, ['search_self_memories']);
  assert.ok(
    hits(inside.runId).some((hit) => hit.projectId === project.id),
    'Same-project recall must remain useful after tightening.',
  );
  await api(root + '/journal/' + learned.id + '?revision=' + corrected.revision, 'DELETE');
  assert.equal((await request(root + '/journal/' + learned.id + '/revisions')).status, 404);
  const atlasSettings = await api<{ revision: number }>(named);
  await api(named, 'PUT', { mode: 'learn', revision: atlasSettings.revision });
  const studio = await api<{ id: string; revision: number }>('/projects', 'POST', {
    name: 'Atlas studio ' + suffix,
    defaultAssistantId: fixture.assistants.web,
    memoryMode: 'project-only',
  });
  const boundChat = await chat({ projectId: studio.id });
  await turn(
    boundChat,
    'Atlas, we recorded a full duet together and your quiet opening gave me time to find the beat.',
  );
  await until(async () =>
    (await api<JournalPage>(named + '/journal?projectId=' + studio.id)).entries.find(
      (entry: { conversationId: string }) => entry.conversationId === boundChat,
    ),
  );
  assert.equal((await api<JournalPage>(root + '/journal?projectId=' + studio.id)).entries.length, 0);
  const personalChat = await chat();
  const saved = await turn(
    personalChat,
    'Use create_memory to remember that my test studio label is Jasmine ' + suffix + '.',
    ['create_memory'],
  );
  assert.ok(
    proof
      .prepare(
        "SELECT 1 FROM tool_invocations WHERE runId = ? AND functionName = 'create_memory' AND status = 'completed'",
      )
      .get(saved.runId),
  );
  assert.ok(
    proof.prepare('SELECT 1 FROM memories WHERE lower(content) LIKE ?').get('%jasmine%' + suffix + '%'),
  );
  const lookupOnly = await chat({ projectId: studio.id });
  await turn(
    lookupOnly,
    'Atlas, what name did we choose together for our very first rehearsal Tell me in one sentence If you do not know the name, just say you do not know.',
  );
  await until(
    async () =>
      proof
        .prepare(
          'SELECT 1 AS done FROM adaptive_sources a JOIN memory_sources s ON s.messageId = a.messageId WHERE s.conversationId = ? AND a.dueAt IS NULL AND a.attempts > 0',
        )
        .get(lookupOnly) || undefined,
  );
  assert.ok(
    !(await api<JournalPage>(named + '/journal?projectId=' + studio.id)).entries.some(
      (item: { conversationId: string }) => item.conversationId === lookupOnly,
    ),
  );
}
if (process.env.GAIA_TEST_IDENTITY_CONTINUITY === 'true') {
  const trial = await api<{ id: string; revision: number }>('/projects', 'POST', {
    name: 'Map rehearsals ' + suffix,
    memoryMode: 'default',
  });
  const events = [
    'During our first orienteering rehearsal you grouped the directions into pairs and waited for me to repeat them. I completed the course without a wrong turn. Giving two instructions at a time worked for us.',
    'On a new trail this morning you presented two navigation steps, then waited for my readback before continuing. I reached the checkpoint without missing a turn. That pairing technique worked again.',
    'In our third navigation exercise I stayed on course because you divided the route into two-step chunks and paused for me to repeat each chunk before giving more guidance.',
  ];
  type Support = { tendencyId: string; supportId: string };
  const profile = () => api<JournalPage>(root + '/profile');
  let edge: Support | undefined;
  for (const text of events) {
    const conversation = await chat({ projectId: trial.id });
    await turn(conversation, text);
    await until(
      async () =>
        proof
          .prepare(
            'SELECT 1 FROM adaptive_sources a JOIN memory_sources s ON s.messageId = a.messageId ' +
              'WHERE s.conversationId = ? AND a.dueAt IS NULL AND a.attempts > 0',
          )
          .get(conversation) || undefined,
    );
    const edges = proof
      .prepare(
        'SELECT l.tendencyId, l.supportId FROM adaptive_tendency_support l ' +
          'JOIN adaptive_entries a ON a.id=l.tendencyId JOIN adaptive_entries b ON b.id=l.supportId ' +
          'JOIN memory_sources x ON x.messageId=a.messageId JOIN memory_sources y ON y.messageId=b.messageId ' +
          'WHERE a.contentHash <> b.contentHash AND x.projectId=? AND y.projectId=? AND x.conversationId<>y.conversationId',
      )
      .all(trial.id, trial.id) as Support[];
    const current = await profile();
    edge = edges.find((pair) => current.entries.some((entry) => entry.id === pair.tendencyId));
    if (edge) break;
  }
  if (!edge)
    console.log(
      'Fixture journal kinds and relationships:',
      proof
        .prepare(
          'SELECT e.kind, coalesce(l.relation,?) AS link, count(*) AS total FROM adaptive_entries e JOIN memory_sources s ON s.messageId=e.messageId LEFT JOIN adaptive_entry_links l ON l.entryId=e.id WHERE s.projectId=? GROUP BY e.kind,l.relation',
        )
        .all('none', trial.id),
    );
  assert.ok(edge, 'A real independently worded experience must support a prior tendency.');
  const related = await api<{ related: { relation: string; entry: JournalEntry }[] }>(
    root + '/journal/' + edge.tendencyId,
  );
  assert.ok(related.related.some((link) => link.relation === 'supports' && link.entry.id === edge.supportId));
  const impact = await api<{ affectedTendencies: { id: string }[] }>(root + '/journal/impact');
  assert.ok(impact.affectedTendencies.some((row) => row.id === edge.tendencyId));
  await api('/projects/' + trial.id, 'PATCH', {
    expectedRevision: trial.revision,
    memoryMode: 'project-only',
  });
  assert.ok(!(await profile()).entries.some((row) => row.id === edge.tendencyId));
  assert.ok(
    (await api<JournalPage>(root + '/profile?projectId=' + trial.id)).entries.some(
      (row) => row.id === edge.tendencyId,
    ),
  );
  const contraryChat = await chat({ projectId: trial.id });
  await turn(
    contraryChat,
    'In the fourth navigation rehearsal, giving me directions in pairs failed. I missed the checkpoint. One instruction at a time worked better on that route.',
  );
  await until(
    async () =>
      proof
        .prepare(
          'SELECT 1 FROM adaptive_sources a JOIN memory_sources s ON s.messageId=a.messageId WHERE s.conversationId=? AND a.dueAt IS NULL AND a.attempts>0',
        )
        .get(contraryChat) || undefined,
  );
  assert.ok(
    !proof
      .prepare(
        'SELECT 1 FROM adaptive_tendency_support l JOIN adaptive_entries e ON e.id=l.supportId ' +
          'JOIN memory_sources s ON s.messageId=e.messageId WHERE l.tendencyId=? AND s.conversationId=?',
      )
      .get(edge.tendencyId, contraryChat),
    'Contrary feedback must not reinforce the same tendency.',
  );
  console.log(
    'PASS: independent real-model paraphrases promoted one tendency, named it in the impact preview and respected project tightening.',
  );
}
proof.close();
if (process.env.GAIA_TEST_ONLY_TENDENCIES !== 'true')
  console.log(
    'PASS: real interactive Runs, background reflection, cross-chat recall, Fresh, named isolation, correction, project tightening, forget, project default Assistant, ordinary create_memory and lookup-only speech exclusion.',
  );
