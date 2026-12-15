import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const fixture = JSON.parse(await readFile(process.env.GAIA_INSIGHTS_FIXTURE_FILE!, 'utf8'));
const { port } = new URL(fixture.GAIA_INSIGHTS_FIXTURE_API);
const base = 'http://127.0.0.1:' + port + '/api/v1';
assert.ok(port);
assert.equal(fixture.GAIA_INSIGHTS_FIXTURE_API, base);

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value))
    throw new Error('Invalid fixture ID');
  return encodeURIComponent(value);
}

const model = 'openai/gpt-5.4-mini';
const root = '/me/insights';
async function api(path: string, body?: object, method = body ? 'POST' : 'GET') {
  // Keep the authenticated origin fixed, including for IDs returned by a run.
  const target = new URL(base);
  const [route, query = ''] = path.split('?');
  target.pathname += route;
  target.search = query;
  if (!target.pathname.startsWith('/api/v1/')) throw new Error('Unexpected fixture path');
  const result = await fetch(target, {
    method,
    redirect: 'error',
    headers: {
      authorization: 'Bearer ' + fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  assert.ok(result.ok, path + ' returned ' + result.status);
  return result.status === 204 ? {} : result.json();
}
async function poll(test: () => Promise<boolean>, message: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await test()) return;
    await sleep(1200);
  }
  throw new Error(message);
}
async function statement(text: string, options: object) {
  const chat = await api('/conversations', { title: 'Synthetic scope test', model, ...options });
  const run = await api('/runs', {
    conversationId: chat.id,
    model,
    content: [{ type: 'text', text: text + ' Just acknowledge this in one sentence.' }],
    tools: [],
  });
  await poll(async () => {
    const r = await api('/runs/' + identifier(run.runId));
    const status = r.status ?? r.run?.status;
    assert.ok(!['failed', 'cancelled'].includes(status), 'Synthetic conversation failed');
    return status === 'completed';
  }, 'Chat timed out');
  return chat.id as string;
}
const feed = async (suffix = '') =>
  (await api(root + suffix)).items as {
    id: string;
    kind: string;
    summary: string;
    evidence: { conversationId?: string }[];
  }[];
const from = async (id: string, scope = '') =>
  (await feed(scope)).find((i) => i.evidence.some((e) => e.conversationId === id));
const personal = await statement('I will deliver the violet telescope report tomorrow.', { fresh: false });
const excluded = await statement('I will publish the blue waterfall report tomorrow.', { fresh: true });
await api('/memories/organize', { projectId: null });
await poll(async () => Boolean(await from(personal)), 'Missing commitment from owner chat');
assert.equal(await from(excluded), undefined);
const card = await from(personal);
assert.equal(card?.kind, 'commitment');
await api('/conversations/' + identifier(personal), { fresh: true }, 'PUT');
assert.equal(await from(personal), undefined);
console.log('PASS • live Run, finalized commitment, Fresh exclusion, immediate withdrawal');
if (process.argv.includes('--chat-only')) process.exit(0);

const project = await api('/projects', { name: 'Proactive private rehearsal', memoryMode: 'project-only' });
const assistant = await api('/assistants', {
  name: 'Observatory Guide',
  description: 'Scoped test',
  model,
  instructions: 'Answer briefly.',
});
const preferences = await api(root + '/preferences');
const grants = ['project:' + project.id, 'assistant:' + assistant.id];
const settings = await api(
  root + '/preferences',
  { revision: preferences.revision, sources: [...preferences.sources, ...grants] },
  'PATCH',
);
try {
  const projectQuery = '?projectId=' + identifier(project.id);
  const assistantQuery = '?assistantId=' + identifier(assistant.id);
  const privateChat = await statement('I will arrange the project spectrometer calibration tomorrow.', {
    projectId: project.id,
  });
  const namedChat = await statement('I will finish the aurora review tomorrow.', {
    assistantId: assistant.id,
  });
  await api('/memories/organize', { projectId: project.id });
  await api('/memories/organize', { projectId: null });
  await poll(async () => Boolean(await from(privateChat, projectQuery)), 'Missing project commitment');
  await poll(
    async () => Boolean(await from(namedChat, assistantQuery)),
    'Missing named assistant commitment',
  );
  assert.equal(await from(privateChat), undefined);
  assert.equal(await from(namedChat), undefined);
  assert.equal(await from(namedChat, projectQuery), undefined);
  assert.equal(await from(privateChat, assistantQuery), undefined);
  console.log('PASS • scoped project-only chat, named assistant, Personal isolation');
  if (process.argv.includes('--discuss')) {
    const { verifyDrafts } = await import('./DiscussionScopes.mjs');
    await verifyDrafts(project.id, assistant.id);
  }
} finally {
  await api(root + '/preferences', { revision: settings.revision, sources: preferences.sources }, 'PATCH');
}
assert.deepEqual(await feed('?projectId=' + identifier(project.id)), []);
assert.deepEqual(await feed('?assistantId=' + identifier(assistant.id)), []);
console.log('PASS • revoked grants immediately hide both private destinations');
