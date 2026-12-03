import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { MachineOperationSchema } from './messages.js';
import { parseMachineChannelServerFrame } from './machineChannelFrames.js';
import { operationDigest } from './signing.js';

test('keeps private Run authority outside journaled operation identity and binds it to one workspace generation', () => {
  const request = { version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
    binding: { machineId: randomUUID(), userId: 'owner', computerId: randomUUID(), assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 2 },
    spec: { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false, cpuMillis: 1000, memoryBytes: 536870912 } };
  const operation = { ...request, requestDigest: operationDigest(request) };
  const authority = { workspaceId: request.binding.workspaceId, generation: 2, token: 'PRIVATE_RUN_SENTINEL', refreshToken: 'PRIVATE_REFRESH_SENTINEL',
    expiresAt: new Date(Date.now() + 60000).toISOString(), httpUrl: 'https://control.example/api', websocketUrl: 'wss://control.example/runner' };
  const frame = {
    version: 3, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1, commitId: null,
    connection: { machineId: request.binding.machineId, connectionId: randomUUID(), generation: 1 },
    operation, authority,
  };
  assert.equal(parseMachineChannelServerFrame(JSON.stringify(frame)).kind, 'operation.dispatch');
  assert(!JSON.stringify(operation).includes('PRIVATE_'));
  assert.throws(() => MachineOperationSchema.parse({ ...operation, authority }));
  for (const changed of [{ workspaceId: randomUUID() }, { generation: 3 }, { httpUrl: 'http://control.example/api' },
    { websocketUrl: 'wss://user:PRIVATE@control.example/runner' }, { caPem: '-----BEGIN PRIVATE KEY-----' }]) {
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify({ ...frame, authority: { ...authority, ...changed } })), error => error instanceof Error && !error.message.includes('PRIVATE_'));
  }
  const stop = { version: 1 as const, id: randomUUID(), kind: 'workspace.stop' as const, binding: request.binding };
  assert.throws(() => parseMachineChannelServerFrame(JSON.stringify({ ...frame, operation: { ...stop, requestDigest: operationDigest(stop) } })));
});
