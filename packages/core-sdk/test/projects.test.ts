import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectsClient } from '../src/clients/ProjectsClient';
import { MemoriesClient } from '../src/clients/MemoriesClient';
import { EmbeddingsClient } from '../src/clients/EmbeddingsClient';
import { ConversationsClient } from '../src/clients/ConversationsClient';

for (const headers of [
  { Cookie: 'fixture=session', 'x-csrf-token': 'synthetic', 'Content-Type': 'text/plain' },
  new Headers({ Cookie: 'fixture=session', 'x-csrf-token': 'synthetic', 'Content-Type': 'text/plain' }),
  [['Cookie', 'fixture=session'], ['x-csrf-token', 'synthetic'], ['Content-Type', 'text/plain']] as [string, string][],
]) {
  test(`memory writes and document moves preserve ${headers.constructor.name} request headers without mutating them`, async () => {
    const signal = new AbortController().signal;
    const paths: string[] = [];
    const transport = {
      request: async (path: string, init: RequestInit, token?: string) => {
        paths.push(path);
        const forwarded = new Headers(init.headers);
        assert.equal(forwarded.get('cookie'), 'fixture=session');
        assert.equal(forwarded.get('x-csrf-token'), 'synthetic');
        assert.equal(forwarded.get('content-type'), 'application/json');
        assert.equal(init.signal, signal);
        assert.equal(token, 'fixture-token');

        return new Response(null, { status: 204 });
      },
    };
    const options = { headers, signal, token: 'fixture-token' };
    const memories = new MemoriesClient(transport);

    await memories.create('A synthetic preference', 'project', options);
    await memories.move('memory/one', null, options);
    await new EmbeddingsClient(transport).moveDocument('document/one', 'project', options);

    assert.deepEqual(paths, ['/memories', '/memories/memory%2Fone/project', '/embeddings/documents/document%2Fone/project']);
    assert.equal(new Headers(headers).get('content-type'), 'text/plain');
  });
}

test('project CRUD and moves preserve routing, nullable assignment, auth and cancellation', async () => {
  const calls: Array<{ path: string; method?: string; body: unknown }> = [];
  const signal = new AbortController().signal;
  const client = new ProjectsClient({
    request: async (path, init, token) => {
      assert.equal(init.signal, signal);
      assert.equal(token, 'fixture');
      calls.push({
        path,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });

      return init.method === 'DELETE' || init.method === 'PUT'
        ? new Response(null, { status: 204 })
        : Response.json({ id: 'project' });
    },
  });
  const options = { signal, token: 'fixture' };

  await client.create({ name: 'Aurora' }, options);
  await client.update(
    'project/one',
    { instructions: 'Use metric units', expectedRevision: 3 },
    options,
  );
  await client.moveConversation('chat/one', null, options);
  await client.delete('project/one', options);

  assert.deepEqual(calls, [
    { path: '/projects', method: 'POST', body: { name: 'Aurora' } },
    {
      path: '/projects/project%2Fone',
      method: 'PATCH',
      body: { instructions: 'Use metric units', expectedRevision: 3 },
    },
    {
      path: '/projects/conversations/chat%2Fone',
      method: 'PUT',
      body: { projectId: null },
    },
    { path: '/projects/project%2Fone', method: 'DELETE', body: undefined },
  ]);
});

test('a project conflict surfaces the server explanation without retrying', async () => {
  let calls = 0;
  const client = new ProjectsClient({
    request: async () => {
      calls++;
      return Response.json(
        { error: 'Finish the active Run first' },
        { status: 409 },
      );
    },
  });

  await assert.rejects(
    client.moveConversation('chat', null),
    /Finish the active Run first/,
  );

  assert.equal(calls, 1);
});

test('conversation creation includes the project without replacing chat instructions', async () => {
  const input = {
    title: 'Plan',
    model: 'model',
    projectId: 'project',
    instructions: 'Chat preference',
  };
  const client = new ConversationsClient({
    request: async (_path, init) => {
      assert.deepEqual(JSON.parse(String(init.body)), input);
      return Response.json({ id: 'chat', ...input });
    },
  });

  const conversation = await client.createConversation(input);

  assert.equal(conversation.projectId, 'project');
  assert.equal(conversation.instructions, 'Chat preference');
});


test('project chat creation preserves an explicit opt-out from the default Assistant', async () => {
  const client = new ConversationsClient({
    request: async (_path, init) => {
      assert.equal(JSON.parse(String(init.body)).assistantId, null);
      return Response.json({ id: 'chat' });
    },
  });

  await client.createConversation({ title: 'Plan', model: 'model', projectId: 'project', assistantId: null });
});

test('project memory and document management preserve explicit scopes and nullable moves', async () => {
  const calls: Array<{ path: string; body: unknown }> = [];
  const transport = {
    request: async (path: string, init: RequestInit) => {
      calls.push({ path, body: init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : init.body ? JSON.parse(String(init.body)) : undefined });
      return init.method === 'PUT' ? new Response(null, { status: 204 }) : Response.json({});
    },
  };
  const projects = new ProjectsClient(transport);
  const memories = new MemoriesClient(transport);
  const documents = new EmbeddingsClient(transport);

  await projects.create({ name: 'Private', memoryMode: 'project-only' });
  await memories.create('Scoped fact', 'private');
  await memories.list({ projectId: 'private' });
  await memories.move('memory/id', null);
  await memories.clear(undefined, 'private');
  await documents.uploadDocument(new Blob(['Reference']), 'notes.txt', 'request', undefined, 'private');
  await documents.listDocuments(0, 20, undefined, 'private');
  await documents.moveDocument('document/id', null);

  assert.deepEqual(calls[0].body, { name: 'Private', memoryMode: 'project-only' });
  assert.deepEqual(calls[1].body, { memory: 'Scoped fact', projectId: 'private' });
  assert.equal(calls[2].path, '/memories?limit=50&projectId=private');
  assert.deepEqual(calls[3], { path: '/memories/memory%2Fid/project', body: { projectId: null } });
  assert.equal(calls[4].path, '/memories?projectId=private');
  assert.equal((calls[5].body as Record<string, unknown>).projectId, 'private');
  assert.equal(calls[6].path, '/embeddings/documents?offset=0&limit=20&projectId=private');
  assert.deepEqual(calls[7], { path: '/embeddings/documents/document%2Fid/project', body: { projectId: null } });
});
