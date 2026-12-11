import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdaptiveIdentityClient } from '../src/clients/AdaptiveIdentityClient';

test('journal filters, change cursors and confirmed sharing keep their owner and destination', async () => {
  const calls: { path: string; method?: string; body?: BodyInit | null }[] = [];
  const signal = new AbortController().signal;
  const client = new AdaptiveIdentityClient({
    async request(path, init, token) {
      calls.push({ path, method: init.method, body: init.body });
      if (init.signal) {
        assert.equal(init.signal, signal);
        assert.equal(token, 'owner');
      }
      return Response.json({ entries: [] });
    },
  });
  const options = { signal, token: 'owner' };
  const owner = client.forAssistant();
  const named = client.forAssistant('named/a');
  await owner.journal(
    {
      projectId: null,
      kind: 'lesson',
      query: 'voice & pause',
      author: 'shared',
      status: 'active',
      from: '2026-11-05T00:00:00Z',
      to: '2026-11-06T00:00:00Z',
    },
    options,
  );
  const journal = new URL(calls[0].path, 'https://local.test');
  assert.equal(journal.pathname, '/me/identity/journal');
  assert.deepEqual(Object.fromEntries(journal.searchParams), {
    projectId: 'personal',
    kind: 'lesson',
    query: 'voice & pause',
    author: 'shared',
    status: 'active',
    from: '2026-11-05T00:00:00Z',
    to: '2026-11-06T00:00:00Z',
  });
  await named.changes('project/a', 'after/b', options);
  assert.equal(
    calls[1].path,
    '/assistants/named%2Fa/identity/changes?projectId=project%2Fa&cursor=after%2Fb',
  );
  await named.detail('a/b');
  assert.equal(calls[2].path, '/assistants/named%2Fa/identity/journal/a%2Fb');
  await named.share('a/b', 9);
  assert.equal(calls[3].path, '/assistants/named%2Fa/identity/journal/a%2Fb/share');
  assert.equal(calls[3].method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[3].body)), { revision: 9 });
  await named.impact('a/b', options);
  await owner.impact(undefined, options);
  assert.equal(calls[4].path, '/assistants/named%2Fa/identity/journal/a%2Fb/impact');
  assert.equal(calls[5].path, '/me/identity/journal/impact');
  assert.deepEqual(
    calls.slice(4).map((call) => call.method),
    ['GET', 'GET'],
  );
});
