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
