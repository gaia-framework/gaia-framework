import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { MachineCapacityArmSchema, MachineCapacityHeldWriterSchema, MachineCapacityInstallationReferenceSchema } from './capacityActivation.js';

test('an arm cannot assert active or open admission', () => {
  const arm = { version: 1, activationId: randomUUID(), reconciliationDigest: 'a'.repeat(64), activationGeneration: 1,
    policyDigest: 'b'.repeat(64), connection: { machineId: randomUUID(), connectionId: randomUUID(), generation: 1, credentialEpoch: 1 },
    admission: 'closed-prerequisites' };
  assert(MachineCapacityArmSchema.safeParse(arm).success);
  assert.equal(MachineCapacityArmSchema.safeParse({ ...arm, admission: 'open' }).success, false);
  assert.equal(MachineCapacityArmSchema.safeParse({ ...arm, phase: 'active' }).success, false);
});

test('held charges retain exact decimal demand beyond JavaScript safe integer range', () => {
  const hold = { reservationId: randomUUID(), ensureOperationId: randomUUID(), binding: { machineId: randomUUID(), computerId: randomUUID(),
    userId: 'owner', assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 1 },
    requestDigest: 'a'.repeat(64), specDigest: 'b'.repeat(64), cpuMillis: '1000', memoryBytes: '9007199254740993',
    origin: 'reconciled-legacy', startPhase: 'unknown' };
  assert.equal(MachineCapacityHeldWriterSchema.parse(hold).memoryBytes, '9007199254740993');
  assert.equal(MachineCapacityHeldWriterSchema.safeParse({ ...hold, memoryBytes: '0' }).success, false);
  assert.equal(MachineCapacityHeldWriterSchema.safeParse({ ...hold, cpuMillis: '1e3' }).success, false);
});

test('installation authority requires exact kernel invocation and retained mount identities', () => {
  assert.equal(MachineCapacityInstallationReferenceSchema.safeParse({ installationId: 'fixture',
    configurationSha256: 'a'.repeat(64), bootstrapAuthoritySha256: 'b'.repeat(64) }).success, false);
});


test('malformed held demand returns a schema failure without throwing or converting the original decimal', () => {
  const hold = { reservationId: randomUUID(), ensureOperationId: randomUUID(), binding: { machineId: randomUUID(), computerId: randomUUID(),
    userId: 'owner', assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 1 },
    requestDigest: 'a'.repeat(64), specDigest: 'b'.repeat(64), cpuMillis: '1000', memoryBytes: '9007199254740993',
    origin: 'reconciled-legacy', startPhase: 'unknown' };
  const malformed: unknown[] = ['1e3', '+1', '-1', '01', '1.0', '', ' 1', '1 ', '0x10', '9'.repeat(41), '0', 1, null];
  for (const field of ['cpuMillis', 'memoryBytes'] as const) {
    for (const value of malformed) {
      assert.doesNotThrow(() => {
        const result = MachineCapacityHeldWriterSchema.safeParse({ ...hold, [field]: value });
        assert.equal(result.success, false, `${field} must refuse ${JSON.stringify(value)}`);
      });
    }
    for (const value of ['1', '9007199254740993', '9'.repeat(40)]) {
      assert.equal(MachineCapacityHeldWriterSchema.parse({ ...hold, [field]: value })[field], value);
    }
  }
});
