import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActivityClient } from '../src/clients/ActivityClient';

test('briefings preserve both destination identifiers and submit exactly one reviewed revision', async () => {
  const requests: { url: string; method?: string; body?: unknown }[] = [];
  const client = new ActivityClient({
    async request(url, init) {
      requests.push({
        url,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({ revision: 0, alerts: 'inbox' });
    },
  });
  const scope = { projectId: 'p', assistantId: 'a' };
  assert.equal((await client.continuity()).revision, 0);
  await client.continuity(scope);
  const change = { ...scope, action: 'settings', revision: 0, alerts: 'important', learning: false } as const;
  await client.updateContinuity(change);
  assert.deepEqual(requests, [
    { url: '/me/activity/continuity', method: 'GET', body: undefined },
    { url: '/me/activity/continuity?projectId=p&assistantId=a', method: 'GET', body: undefined },
    { url: '/me/activity/continuity', method: 'POST', body: change },
  ]);
});

test('planning reuses the scoped mutation with typed routine values and optimistic versions', async () => {
  const sent: unknown[] = [];
  const api = new ActivityClient({
    async request(url, init) {
      assert.equal(url, '/me/activity/continuity');
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ revision: sent.length });
    },
  });
  const scope = { assistantId: 'assistant', projectId: 'project' };
  const actions = [
    {
      ...scope,
      action: 'planning',
      suggestPlans: true,
      autoReplan: true,
      suggestRoutines: false,
      maxReplans: 2,
      revision: 0,
    },
    {
      ...scope,
      action: 'editRoutine',
      routineId: 'r',
      version: 1,
      title: 'New',
      enabled: true,
      defaults: { p1: 'org/repo' },
      revision: 1,
    },
    { ...scope, action: 'restoreRoutine', routineId: 'r', version: 2, restoreVersion: 1, revision: 2 },
    { ...scope, action: 'plan', routineId: 'r', inputs: { p1: 'other/repo' }, revision: 3 },
  ] as const;
  for (const action of actions) await api.updateContinuity(action);
  assert.deepEqual(sent, actions);
});
