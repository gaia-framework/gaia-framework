import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { GaiaFrameworkClient, NodeTransport, ApiClientError } from '../src/index.js';

let endpoint: string;
const requests: IncomingMessage[] = [];
const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  requests.push(request);

  if (request.url?.includes('/slow')) {
    request.once('close', () => response.destroy());

    return;
  }

  if (request.url?.includes('/runs/missing')) {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ code: 'run_not_found', message: 'No such run' }));

    return;
  }

  if (request.url?.includes('/runs/example/events')) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = 'id: 1\nevent: message.delta\ndata: {"delta":"Hello 🌍"}\n\n';
    const bytes = Buffer.from(event);
    const split = bytes.indexOf(Buffer.from('🌍')) + 1;
    response.write(bytes.subarray(0, split));
    response.write(bytes.subarray(split));
    response.end('id: 2\nevent: run.completed\ndata: {"runId":"example","resultMessageId":"message-1"}\n\n');

    return;
  }

  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(request.url?.includes('/subagents') ? { subagents: [] } : { models: [] }));
});

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  endpoint = `http://127.0.0.1:${address.port}/api/v1`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('composed clients send and replace asynchronous credentials over HTTP', async () => {
  const client = new GaiaFrameworkClient({
    endpoint,
    auth: { credential: { getAccessToken: async () => 'rotating-token' } },
  });

  assert.deepEqual(await client.models.getModels('llm'), { models: [] });
  assert.equal(requests.at(-1)?.url, '/api/v1/models?type=llm');
  assert.equal(requests.at(-1)?.headers.authorization, 'Bearer rotating-token');

  client.setAuth({ credential: { apiKey: 'example-api-key' } });
  await client.models.getModels('llm', { token: 'request-token', headers: { 'x-test': 'retained' } });
  assert.equal(requests.at(-1)?.headers['x-api-key'], 'example-api-key');
  assert.equal(requests.at(-1)?.headers.authorization, 'Bearer request-token');
  assert.equal(requests.at(-1)?.headers['x-test'], 'retained');

  client.clearAuth();
  await client.models.getModels('llm');
  assert.equal(requests.at(-1)?.headers.authorization, undefined);
  assert.equal(requests.at(-1)?.headers['x-api-key'], undefined);
});

test('HTTP errors retain the API status', async () => {
  const client = new GaiaFrameworkClient({ endpoint });

  await assert.rejects(client.runs.getRun('missing'), error => {
    assert(error instanceof ApiClientError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'run_not_found');
    assert.equal(error.message, 'No such run');

    return true;
  });
});

for (const headers of [new Headers({ 'x-custom': 'retained', authorization: 'stale' }),
  [['x-custom', 'retained'], ['authorization', 'stale']] satisfies [string, string][]]) {
  test(`preserves ${headers instanceof Headers ? 'Headers' : 'tuple'} input and replaces authorization case-insensitively`, async () => {
    const transport = new NodeTransport({ endpoint, auth: { credential: { token: 'current-token' } } });

    await transport.request('/models', { headers });
    assert.equal(requests.at(-1)?.headers['x-custom'], 'retained');
    assert.equal(requests.at(-1)?.headers.authorization, 'Bearer current-token');
  });
}

test('cancellation aborts an active fetch', async () => {
  const transport = new NodeTransport({ endpoint });
  const controller = new AbortController();
  const requested = once(server, 'request');
  const pending = transport.request('/slow', { signal: controller.signal });
  const rejection = assert.rejects(pending, { name: 'AbortError' });

  await requested;
  controller.abort();
  await rejection;
});

test('Run SSE decodes chunked UTF-8 and retains the terminal result', async () => {
  const client = new GaiaFrameworkClient({ endpoint });
  const deltas: string[] = [];
  const result = await client.runs.streamRunEvents('example', {
    onMessageDelta: delta => { deltas.push(delta); },
  });

  assert.deepEqual(deltas, ['Hello 🌍']);
  assert.equal(result.resultMessageId, 'message-1');
  assert.equal(result.terminalEvent, 'run.completed');
});


test('agent team requests use the Node transport and replay key', async () => {
  const client = new GaiaFrameworkClient({ endpoint, auth: { credential: { apiKey: 'test-key' } } });
  await client.agentTeams.edit('parent/id', { expectedRevision: 2, roles: [{ key: 'review', name: 'Reviewer' }] }, { idempotencyKey: 'edit-1' });
  assert.equal(requests.at(-1)?.url, '/api/v1/runs/parent%2Fid/team/edits');
  assert.equal(requests.at(-1)?.headers['x-api-key'], 'test-key');
  assert.equal(requests.at(-1)?.headers['idempotency-key'], 'edit-1');
});

test('composed subagents client uses the Node credentials and request options', async () => {
  const client = new GaiaFrameworkClient({ endpoint, auth: { credential: { apiKey: 'test-key' } } });
  assert.deepEqual(await client.subagents.listSubagents('parent/id', { limit: 10 }), { subagents: [] });
  assert.equal(requests.at(-1)?.url, '/api/v1/runs/parent%2Fid/subagents?limit=10');
  assert.equal(requests.at(-1)?.headers['x-api-key'], 'test-key');
});
