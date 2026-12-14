import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InsightsClient } from '../src/clients/InsightsClient';
import { InsightActions } from '../src/models/insights/Insight';

test('situation edits are revision checked and keep the selected project, Assistant and zero limit', async () => {
  const scope = { projectId: 'project', assistantId: 'assistant' };
  const commands: unknown[] = [];
  const client = new InsightsClient({
    async request(path, init) {
      assert.equal(path, '/me/insights/continuity');
      commands.push(JSON.parse(String(init.body)));
      return Response.json({ situations: [], investigationLimit: 0 });
    },
  });
  const edit = {
    ...scope,
    revision: 7,
    action: 'situation_link',
    id: 'goal',
    itemId: 'item',
    decision: 'exclude',
  } as const;
  const budget = { ...scope, revision: 8, action: 'settings', investigationLimit: 0 } as const;
  assert.deepEqual((await client.updateContinuity(edit)).situations, []);
  assert.equal((await client.updateContinuity(budget)).investigationLimit, 0);
  assert.deepEqual(commands, [edit, budget]);
});

test('Preview accepts each supported operation without submitting a confirmation', async () => {
  const requests: string[] = [];
  const client = new InsightsClient({
    async request(path, init) {
      assert.equal(path, '/me/insights/card/actions/preview');
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.revision, 4);
      requests.push(payload.action);
      return Response.json({});
    },
  });
  for (const action of InsightActions) await client.preview('card', { action, revision: 4 });
  assert.deepEqual(requests, InsightActions);
});

test('Insights uses owner routes with explicit revision, channel and preview details', async () => {
  const signal = new AbortController().signal;
  const options = { signal, token: 'fixture', headers: { 'x-request-id': 'test' } };
  const calls: Array<[string, unknown]> = [];
  const client = new InsightsClient({
    async request(path, init, token) {
      assert.equal(token, options.token);
      assert.equal(init.signal, signal);
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-request-id'), 'test');
      if (init.body) assert.equal(headers.get('content-type'), 'application/json');
      calls.push([init.method + ' ' + path, init.body ? JSON.parse(String(init.body)) : undefined]);
      return Response.json({});
    },
  });
  const edit = { revision: 9, briefingTime: null, push: false, dailyModelLimit: 0, clarifyDates: true };
  const scope = { projectId: 'a b', assistantId: 'atlas' };
  await client.catchUp(scope, options);
  await client.acknowledge({ ...scope, checkpoint: 'a'.repeat(64) }, options);
  await client.quiet({ ...scope, preview: { dailyLimit: 0 } }, options);
  await client.status(options);
  await client.preferences(options);
  await client.update(edit, options);
  await client.sources(options);
  await client.sources({ ...options, destinationsOnly: true });
  await client.list({ ...scope, history: true, after: 'cursor' }, options);
  await client.briefing({}, options);
  await client.get('a b', options);
  await client.evidence('a b', options);
  await client.response('a b', { action: 'acknowledge', revision: 3 }, options);
  await client.response('a b', { action: 'received', revision: 3, notificationId: 'notice' }, options);
  await client.feedback('a b', { action: 'dismiss', revision: 3 }, options);
  await client.refresh(scope, options);
  await client.clear(options);
  await client.preview('a b', { revision: 3, action: 'draft' }, options);
  await client.confirm('a b', { revision: 3, previewId: 'approved' }, options);
  await client.voice({ conversationId: 'chat', sessionId: 'session' }, options);
  assert.deepEqual(calls, [
    ['GET /me/insights/catch-up?projectId=a+b&assistantId=atlas', undefined],
    ['POST /me/insights/catch-up/acknowledge', { ...scope, checkpoint: 'a'.repeat(64) }],
    ['POST /me/insights/quiet', { ...scope, preview: { dailyLimit: 0 } }],
    ['GET /me/insights/status', undefined],
    ['GET /me/insights/preferences', undefined],
    ['PATCH /me/insights/preferences', edit],
    ['GET /me/insights/sources', undefined],
    ['GET /me/insights/sources?destinationsOnly=true', undefined],
    ['GET /me/insights?projectId=a+b&assistantId=atlas&history=true&after=cursor', undefined],
    ['GET /me/insights/briefing', undefined],
    ['GET /me/insights/a%20b', undefined],
    ['GET /me/insights/a%20b/evidence', undefined],
    ['POST /me/insights/a%20b/response', { action: 'acknowledge', revision: 3 }],
    ['POST /me/insights/a%20b/response', { action: 'received', revision: 3, notificationId: 'notice' }],
    ['POST /me/insights/a%20b/feedback', { action: 'dismiss', revision: 3 }],
    ['POST /me/insights/refresh', scope],
    ['DELETE /me/insights/history', undefined],
    ['POST /me/insights/a%20b/actions/preview', { action: 'draft', revision: 3 }],
    ['POST /me/insights/a%20b/actions', { revision: 3, previewId: 'approved' }],
    ['POST /me/insights/voice', { conversationId: 'chat', sessionId: 'session' }],
  ]);
});

test('Insights rejects malformed IDs and never retries a conflicting confirmation', async () => {
  let attempts = 0;
  const client = new InsightsClient({
    async request() {
      attempts++;
      return Response.json({ error: 'Stale preview' }, { status: 409 });
    },
  });
  for (const id of ['', '..', '.', 'x/y', 'x\\y']) assert.throws(() => client.get(id), TypeError);
  assert.equal(attempts, 0);
  await assert.rejects(client.confirm('safe', { revision: 1, previewId: 'obsolete' }), {
    status: 409,
    message: 'Stale preview',
  });
  assert.equal(attempts, 1);
});
