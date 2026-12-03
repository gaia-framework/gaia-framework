import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import { possibleLegacyMachineCapacityWriter, assertPossibleLegacyMachineDemand } from '../../../../../src/modules/workspaces/domain/models/machines/PossibleLegacyMachineCapacityHold.js';
import { possibleLegacyCaptureReference } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/PossibleLegacyMachineCapacityHolds.js';
import type { MachineConnection } from '../../../../../src/modules/workspaces/domain/models/machines/MachineConnection.js';

function fixture() {
  const unsigned = {
    version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
    binding: {
      computerId: randomUUID(), machineId: randomUUID(), userId: 'owner', assignmentGeneration: 3,
      workspaceId: randomUUID(), workspaceGeneration: 7
    },
    spec: {
      supervisorImage: 'sha256:' + 'a'.repeat(64), workloadImage: 'sha256:' + 'b'.repeat(64), gui: false,
      cpuMillis: 1000, memoryBytes: 536870912
    }
  };
  const operation: MachineOperation = { ...unsigned, requestDigest: operationDigest(unsigned) };
  return {
    operation, row: {
      id: operation.id, ...operation.binding, requestDigest: operation.requestDigest,
      operation: JSON.stringify(operation), operationVersion: 1, capacityReservationId: null,
      capacityDispatchAuthority: null, capacityRetirementProof: null, state: 'outcome_unknown'
    }
  };
}
describe('Possible accepted legacy SQL capacity writers (no inventory authority)', () => {
  it('records only the original connection fence and credential epoch from a full socket claim', () => {
    const connection: MachineConnection = {
      machineId: randomUUID(), connectionId: randomUUID(), generation: 2, credentialEpoch: 3,
      assignmentGeneration: 4, createdAt: new Date(), expiresAt: new Date(Date.now() + 60000),
    };
    const writer = { ensureOperationId: randomUUID(), requestDigest: 'a'.repeat(64) };
    const ref = possibleLegacyCaptureReference(randomUUID(), writer, connection, connection.credentialEpoch);

    assert.deepEqual(ref.observedConnection, {
      machineId: connection.machineId, connectionId: connection.connectionId,
      generation: 2, credentialEpoch: 3
    });
    assert.throws(() => possibleLegacyCaptureReference(ref.registrationId, writer, { ...connection, generation: -1 }, 3));
  });

  it('refuses unsafe and nonpositive original demand before BigInt while preserving individual SQL bounds', () => {
    for (const value of [NaN, Infinity, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => assertPossibleLegacyMachineDemand(value, 536870912), /exact positive integer/);
      assert.throws(() => assertPossibleLegacyMachineDemand(1000, value), /exact positive integer/);
    }
    assert.throws(() => assertPossibleLegacyMachineDemand(2147483648, 536870912), /SQL column/);
    assert.doesNotThrow(() => assertPossibleLegacyMachineDemand(2147483647, Number.MAX_SAFE_INTEGER));
  });
  it('derives exact original writer, demand and spec from the validated accepted request', () => {
    const f = fixture(), result = possibleLegacyMachineCapacityWriter(f.row, f.operation.binding.computerId);
    assert(result);
    assert.deepEqual(result.binding, f.operation.binding);
    assert.equal(result.ensureOperationId, f.operation.id);
    assert.equal(result.requestDigest, f.operation.requestDigest);
    assert.equal(result.cpuMillis, 1000);
    assert.equal(result.memoryBytes, 536870912);
    assert.match(result.specDigest, /^[a-f0-9]{64}$/);
  });
  it('never treats a failed, stopped-looking or unknown outcome as writer retirement', () => {
    const f = fixture(), expected = possibleLegacyMachineCapacityWriter(f.row, f.operation.binding.computerId);
    for (const state of ['prepared', 'accepted', 'running', 'stopped', 'deleted', 'failed', 'outcome_unknown']) {
      assert.deepEqual(possibleLegacyMachineCapacityWriter({ ...f.row, state }, f.operation.binding.computerId), expected);
    }
  });
  it('rejects any original digest/body substitution instead of deriving new authority', () => {
    const f = fixture();
    assert(f.operation.kind === 'workspace.ensure');
    const operation = { ...f.operation, spec: { ...f.operation.spec, cpuMillis: 2000 } };
    assert.throws(() => possibleLegacyMachineCapacityWriter({ ...f.row, operation }, f.operation.binding.computerId), /binding differs/);
  });
  it('requires exact persisted owner, operation and original generation columns', () => {
    const f = fixture();
    for (const key of ['id', 'computerId', 'machineId', 'userId', 'workspaceId', 'requestDigest']) {
      assert.throws(() => possibleLegacyMachineCapacityWriter({ ...f.row, [key]: randomUUID() }, f.operation.binding.computerId), /binding differs/);
    }
    assert.throws(() => possibleLegacyMachineCapacityWriter({ ...f.row, workspaceGeneration: 8 }, f.operation.binding.computerId), /binding differs/);
    assert.throws(() => possibleLegacyMachineCapacityWriter(f.row, randomUUID()), /binding differs/);
  });
  it('refuses v2 or any prelinked capacity authority on the legacy capture path', () => {
    const f = fixture();
    for (const row of [{ ...f.row, operationVersion: 2 }, { ...f.row, capacityReservationId: randomUUID() },
    { ...f.row, capacityDispatchAuthority: {} }, { ...f.row, capacityRetirementProof: {} }]) {
      assert.throws(() => possibleLegacyMachineCapacityWriter(row, f.operation.binding.computerId), /source is unavailable/);
    }
  });
  it('validates a stop receipt tuple but never converts it into a demand or release', () => {
    const f = fixture(), unsigned = { version: 1 as const, id: f.operation.id, kind: 'workspace.stop' as const, binding: f.operation.binding };
    const operation = { ...unsigned, requestDigest: operationDigest(unsigned) };
    assert.equal(possibleLegacyMachineCapacityWriter({ ...f.row, operation, requestDigest: operation.requestDigest }, operation.binding.computerId), null);
  });
  it('does not substitute the current assignment or workspace generation for the accepted writer', () => {
    const f = fixture(), result = possibleLegacyMachineCapacityWriter(f.row, f.operation.binding.computerId);
    assert(result);
    assert.equal(result.binding.assignmentGeneration, 3);
    assert.equal(result.binding.workspaceGeneration, 7);
  });
});
