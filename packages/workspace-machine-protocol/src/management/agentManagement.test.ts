import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { parseMachineManagementAgentFrame } from './test-fixtures/previousManagementFrames.js';
import { parseAgentFrame } from './test-fixtures/previousSessionFrames.js';
function frame() {
  return {
    version: 2, id: randomUUID(), kind: 'machine.capacity-report', credential: 'SYNTHETIC'.repeat(8),
    report: {
      version: 1, assignment: { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 },
      policy: { id: randomUUID(), revision: 1, digest: 'a'.repeat(64), configDigest: 'b'.repeat(64) },
      total: { cpuMillis: 2000, memoryBytes: 1073741824 }, netFree: { cpuMillis: 1000, memoryBytes: 536870912 },
      inventoryWatermark: 'c'.repeat(64), phase: 'pending-reconciliation', admission: 'closed-prerequisites'
    }
  };
}
test('management selects only strict closed v2 reports while the legacy parser remains v1-only', () => {
  const input = frame();
  assert.deepEqual(parseMachineManagementAgentFrame(JSON.stringify(input)), input);
  assert.throws(() => parseAgentFrame(JSON.stringify(input)));
});
test('ordinary v1 heartbeat remains byte-shape compatible', () => {
  const input = {
    version: 1, id: randomUUID(), kind: 'machine.heartbeat', credential: 'SYNTHETIC'.repeat(8),
    assignment: frame().report.assignment, availableCpuMillis: 1000, availableMemoryBytes: 536870912, storageReady: true
  };
  assert.deepEqual(parseMachineManagementAgentFrame(JSON.stringify(input)), parseAgentFrame(JSON.stringify(input)));
});
test('unwired v2 observations and unknown versions refuse instead of falling through to legacy', () => {
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame(), kind: 'operation.observed' })));
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame(), version: 3 })));
});
test('open admission labels and unknown fields refuse', () => {
  const input = frame();
  input.report.admission = 'open';
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify(input)));
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify({ ...frame(), config: 'untrusted' })));
});
test('NET-free cannot exceed separate finite TOTAL', () => {
  const input = frame();
  input.report.netFree.cpuMillis = 3000;
  assert.throws(() => parseMachineManagementAgentFrame(JSON.stringify(input)));
});
test('malformed and oversized management frames refuse before schema selection', () => {
  assert.throws(() => parseMachineManagementAgentFrame('{'));
  assert.throws(() => parseMachineManagementAgentFrame(' '.repeat(65537)));
});
