import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign, verify, randomUUID } from 'node:crypto';
import { MachineOperationSchema, MAX_MACHINE_FRAME_BYTES } from './messages.js';
import { parseAgentFrame, parseServerFrame } from '../test-fixtures/previousSessionFrames.js';
import { operationDigest, machineProof } from './signing.js';

const binding = {
  machineId: randomUUID(), userId: 'owner', computerId: randomUUID(), assignmentGeneration: 1,
  workspaceId: randomUUID(), workspaceGeneration: 1
};
const operation = {
  version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const, binding,
  spec: {
    supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false,
    cpuMillis: 1000, memoryBytes: 536_870_912
  }
};

test('accepts only narrow pinned-image lifecycle operations with complete ownership and generation', () => {
  const accepted = MachineOperationSchema.parse({ ...operation, requestDigest: operationDigest(operation) });
  assert.equal(accepted.binding.userId, 'owner');
  for (const extension of [{ docker: { privileged: true } }, { hostPath: '/etc' }, { credentials: 'secret' }, { command: 'root shell' }]) {
    assert.throws(() => MachineOperationSchema.parse({ ...accepted, ...extension }));
  }
  assert.throws(() => MachineOperationSchema.parse({ ...accepted, spec: { ...operation.spec, workloadImage: 'node:latest' } }));
  assert.throws(() => MachineOperationSchema.parse({ ...accepted, binding: { ...binding, workspaceGeneration: 0 } }));
});

test('canonical digests survive key order but change for another owner or assignment', () => {
  const reordered = {
    spec: {
      memoryBytes: 536_870_912, cpuMillis: 1000, gui: false,
      workloadImage: operation.spec.workloadImage, supervisorImage: operation.spec.supervisorImage
    },
    binding: { ...binding }, kind: operation.kind, id: operation.id, version: operation.version
  };
  assert.equal(operationDigest(operation), operationDigest(reordered));
  assert.notEqual(operationDigest(operation), operationDigest({ ...operation, binding: { ...binding, userId: 'other' } }));
  assert.notEqual(operationDigest(operation), operationDigest({ ...operation, binding: { ...binding, assignmentGeneration: 2 } }));
});

test('Ed25519 proofs bind audience, nonce and intent and cannot be reused for another machine', () => {
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ format: 'jwk' }).x!;
  const challenge = { purpose: 'authenticate' as const, audience: 'wss://control.example/machines', nonce: 'a'.repeat(64), machineId: binding.machineId, publicKey };
  const signature = sign(null, machineProof(challenge), keys.privateKey);
  assert(verify(null, machineProof(challenge), keys.publicKey, signature));
  for (const changed of [{ audience: 'wss://other.example/machines' }, { nonce: 'b'.repeat(64) }, { machineId: randomUUID() }, { purpose: 'enroll' as const }]) {
    assert(!verify(null, machineProof({ ...challenge, ...changed }), keys.publicKey, signature));
  }
});

test('bounds frames before parsing and rejects unsupported versions and malformed messages', () => {
  assert.throws(() => parseAgentFrame(' '.repeat(MAX_MACHINE_FRAME_BYTES + 1)), /exceeds/);
  assert.throws(() => parseAgentFrame('{'));
  assert.throws(() => parseServerFrame(JSON.stringify({ version: 2, kind: 'machine.rejected', id: randomUUID(), code: 'revoked' })));
  assert.throws(() => parseServerFrame(JSON.stringify({ version: 1, kind: 'machine.rejected', id: randomUUID(), code: 'revoked', host: '/etc' })));
});

test('GUI wire admission has a shared finite floor without changing headless fields or version', () => {
  const guiSpec = { ...operation.spec, gui: true, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 };
  const unsigned = { ...operation, spec: guiSpec };
  const valid = MachineOperationSchema.parse({ ...unsigned, requestDigest: operationDigest(unsigned) });
  assert(valid.kind === 'workspace.ensure');
  assert.deepEqual(valid.spec, guiSpec);
  assert.equal(valid.version, 1);
  assert.equal(Object.hasOwn(valid.spec, 'guiProfile'), false);
  for (const change of [{ cpuMillis: 999 }, { memoryBytes: 2 * 1024 ** 3 - 1 }]) {
    const below = { ...unsigned, spec: { ...guiSpec, ...change } };
    assert.throws(() => MachineOperationSchema.parse({ ...below, requestDigest: operationDigest(below) }));
  }
  const headless = { ...unsigned, spec: { ...operation.spec, gui: false, cpuMillis: 100, memoryBytes: 134_217_728 } };
  const parsed = MachineOperationSchema.parse({ ...headless, requestDigest: operationDigest(headless) });
  assert(parsed.kind === 'workspace.ensure');
  assert.equal(JSON.stringify(parsed.spec), JSON.stringify(headless.spec));
  const headlessComparison = { ...unsigned, spec: { ...guiSpec, gui: false } } satisfies typeof unsigned;
  assert.notEqual(operationDigest(unsigned), operationDigest(headlessComparison));
  assert.throws(() => MachineOperationSchema.parse({ ...valid, spec: { ...valid.spec, guiProfile: 'gui-v1' } }));
});
