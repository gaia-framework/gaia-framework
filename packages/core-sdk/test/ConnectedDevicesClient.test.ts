import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectedDevicesClient } from '../src/clients/ConnectedDevicesClient.js';
import type { Transport } from '../src/transport/index.js';

test('creates a local-agent session with its requested label and expiration', async () => {
  let captured: { path: string; init: RequestInit; token?: string } | undefined;
  const client = new ConnectedDevicesClient({
    request: async (path, init, token) => {
      captured = { path, init, token };
      return Response.json({
        sessionId: 'session-1',
        status: 'pending',
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        expiresAt: new Date(600_000).toISOString(),
      }, { status: 201 });
    },
  } satisfies Transport);

  await client.createLocalAgentSession({
    label: 'workstation',
    expiresInMinutes: 10,
  }, 'access-token');

  assert.equal(captured?.path, '/sessions/local-agent');
  assert.equal(captured?.init.method, 'POST');
  assert.deepEqual(captured?.init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(String(captured?.init.body)), {
    label: 'workstation',
    expiresInMinutes: 10,
  });
  assert.equal(captured?.token, 'access-token');
});

test('serializes history time bounds and attention grouping without changing old calls', async () => {
  const paths: string[] = [];
  const client = new ConnectedDevicesClient({
    request: async path => {
      paths.push(path);
      return Response.json({ events: [], commands: [] });
    },
  } satisfies Transport);
  const range = { from: '2026-10-16T10:00:00.000Z', to: '2026-10-16T11:00:00.000Z' };
  await client.listEvents({ ...range, severity: 'warn' });
  await client.listCommands({ ...range, statusGroup: 'attention', offset: 50 });
  await client.listCommands();

  const eventQuery = new URL(paths[0], 'https://gaia.example').searchParams;
  const commandQuery = new URL(paths[1], 'https://gaia.example').searchParams;
  assert.equal(eventQuery.get('from'), range.from);
  assert.equal(eventQuery.get('to'), range.to);
  assert.equal(eventQuery.get('severity'), 'warn');
  assert.equal(commandQuery.get('statusGroup'), 'attention');
  assert.equal(commandQuery.get('offset'), '50');
  assert.equal(commandQuery.get('from'), range.from);
  assert.equal(paths[2], '/connected-devices/commands');
});
