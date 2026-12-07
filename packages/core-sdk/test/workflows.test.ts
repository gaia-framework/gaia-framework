import assert from 'node:assert/strict';
import test from 'node:test';
import { defineWorkflow, upstreamWorkflowNodes, workflowFieldPaths } from '../src/models/workflows/WorkflowAuthoring';
import { WorkflowsClient } from '../src/clients/WorkflowsClient';
import type { WorkflowDefinition } from '../src/models/workflows/Workflow';

const graph: WorkflowDefinition = {
  schemaVersion: 1,
  entry: 'result',
  nodes: [{ id: 'result', kind: 'output' }],
  edges: [],
};

test('workflow and execution pages preserve opaque cursors and encode filter values', async () => {
  const calls: URL[] = [];
  const api = new WorkflowsClient({
    async request(path) {
      calls.push(new URL(path, 'https://gaia.test'));
      return Response.json({
        workflows: [],
        executions: [],
        nextCursor: path.startsWith('/workflows/a%2Fb/') ? null : 'next',
      });
    },
  });
  const cursor = 'r+3/=';
  assert.equal((await api.listPage({ cursor, status: 'active' })).nextCursor, 'next');
  assert.equal(calls[0].searchParams.get('cursor'), cursor);
  await api.executionPage({ workflowId: 'a/b', status: 'waiting', limit: 4, since: '2026-01-01T00:00:00.000Z' });
  assert.equal(calls[1].pathname, '/workflow-executions');
  assert.equal(calls[1].searchParams.get('workflowId'), 'a/b');
  assert.equal(calls[1].searchParams.get('status'), 'waiting');
  assert.deepEqual(await api.executions('a/b'), []);
  assert.equal(calls[2].pathname, '/workflows/a%2Fb/executions');
});

test('conditional draft save and retry-safe workflow start send the protected graph contract', async () => {
  const requests: Array<{ path: string; init: RequestInit; token?: string }> = [];
  const client = new WorkflowsClient({
    async request(path, init, token) {
      requests.push({ path, init, token });
      return Response.json(
        path.endsWith('draft') ? { workflow: { id: 'w', revision: 3 } } : { execution: { id: 'e', version: 1 } },
      );
    },
  });
  const signal = new AbortController().signal;
  assert.equal((await client.saveDraft('w/a', graph, 2, { signal, token: 'test' })).revision, 3);
  assert.equal(requests[0].path, '/workflows/w%2Fa/draft');
  assert.equal(requests[0].token, 'test');
  assert.equal(requests[0].init.signal, signal);
  assert.equal(new Headers(requests[0].init.headers).get('if-match'), '"2"');
  assert.deepEqual(JSON.parse(String(requests[0].init.body)), graph);
  const input = { version: 1, input: { number: 42 }, runtimeProfile: 'native' };
  assert.equal((await client.start('w', input, 'one-logical-start')).id, 'e');
  assert.equal(new Headers(requests[1].init.headers).get('idempotency-key'), 'one-logical-start');
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), input);
});

test('array list methods follow all pages for existing callers', async () => {
  const client = new WorkflowsClient({
    async request(path) {
      const first = !path.includes('?cursor=');
      const key = path.includes('/executions') ? 'executions' : 'workflows';
      return Response.json({ [key]: [{ id: first ? 'first' : 'second' }], nextCursor: first ? 'continue' : null });
    },
  });
  assert.deepEqual(
    (await client.list()).map((row) => row.id),
    ['first', 'second'],
  );
  assert.deepEqual(
    (await client.executions('w')).map((row) => row.id),
    ['first', 'second'],
  );
});

test('history resumes by cursor and cannot silently swallow an authorization failure', async () => {
  const client = new WorkflowsClient({
    async request(path, init) {
      if (path.endsWith('after=9&limit=5'))
        return Response.json({ events: [{ sequence: 10 }], highWater: 10, nextCursor: 10 });
      if (new Headers(init.headers).get('accept') === 'text/event-stream') {
        assert.equal(new Headers(init.headers).get('last-event-id'), '10');
        return new Response(': ready\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json({ error: 'Not found' }, { status: 404 });
    },
  });
  assert.equal((await client.eventPage('e', 9, 5)).nextCursor, 10);
  assert.equal((await client.streamEvents('e', 10)).headers.get('content-type'), 'text/event-stream');
  await assert.rejects(client.getExecution('e'), { status: 404 });
});

test('decisions bind to a step or the reviewed argument hash', async () => {
  const calls: string[] = [];
  const client = new WorkflowsClient({
    async request(path, init) {
      calls.push(path);
      const body = JSON.parse(String(init.body));
      if (path.endsWith('/signals')) {
        assert.deepEqual(body, { stepId: 's', decision: 'reject' });
        return Response.json({ execution: { id: 'e' } });
      }
      assert.deepEqual(body, { requestHash: 'hash', decision: 'approve' });
      return Response.json({ approval: { id: 'op' } });
    },
  });
  assert.equal((await client.decide('e', 's', 'reject', 'id-1')).id, 'e');
  assert.equal((await client.decideTool('op', 'approve', 'hash', 'id-2')).id, 'op');
  assert.deepEqual(calls, ['/workflow-executions/e/signals', '/tool-operations/op/approval/decisions']);
});

test('templates select immutable versions and import explicitly supplied replacements into a new draft', async () => {
  const client = new WorkflowsClient({
    async request(path, init) {
      if (init.method === 'GET') {
        assert.equal(path, '/workflows/w/template?version=2');
        return Response.json({
          template: { format: 'gaia.workflow.template', formatVersion: 1, name: 'Demo', definition: graph, slots: [] },
        });
      }
      assert.equal(path, '/workflows/imports');
      const body = JSON.parse(String(init.body));
      assert.equal(body.template.formatVersion, 1);
      assert.deepEqual(body.bindings, {});
      return Response.json({ workflow: { id: 'new-draft' } }, { status: 201 });
    },
  });
  const template = await client.exportTemplate('w', 2);
  assert.equal((await client.importTemplate({ template, bindings: {} })).id, 'new-draft');
});

test('field mapping omits paths from alternatives at a join and unreachable draft nodes', () => {
  const nodes = ['select', 'pass', 'hold', 'join', 'island'].map((id) => ({ id, kind: 'output' as const }));
  const links = [
    ['select', 'pass'],
    ['select', 'hold'],
    ['pass', 'join'],
    ['hold', 'join'],
  ];
  const definition = defineWorkflow(
    nodes,
    links.map(([from, to], i) => ({ id: 'e' + i, from, to, outcome: 'success' })),
  );
  assert.deepEqual(
    upstreamWorkflowNodes(definition, 'join').map((n) => n.id),
    ['select'],
  );
  assert.deepEqual(upstreamWorkflowNodes(definition, 'island'), []);
  assert.deepEqual(
    workflowFieldPaths({
      type: 'object',
      properties: { stock: { type: 'object', properties: { quantity: { type: 'number' } } } },
    }),
    [
      { path: ['stock'], type: 'object' },
      { path: ['stock', 'quantity'], type: 'number' },
    ],
  );
});
