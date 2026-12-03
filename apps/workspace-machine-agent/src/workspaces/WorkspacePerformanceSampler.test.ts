import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import type { ManagedWorkspace } from './WorkspaceLifecycleContracts.js';
import { WorkspacePerformanceSampler } from './WorkspacePerformanceSampler.js';

test('samples only the assigned running GUI and requires two observations of the same container pair', async () => {
  const assignment = { machineId: 'machine', computerId: 'computer', userId: 'owner', assignmentGeneration: 1 };
  const workspace: ManagedWorkspace = {
    binding: { ...assignment, workspaceId: 'desktop', workspaceGeneration: 3 },
    spec: { supervisorImage: 'supervisor', workloadImage: 'workload', gui: true, cpuMillis: 2000, memoryBytes: 1024 },
    operationId: 'ensure', state: 'running', updatedAt: new Date().toISOString(),
  };
  const other = { ...workspace, binding: { ...workspace.binding, userId: 'another-owner' } };
  const headless = { ...workspace, spec: { ...workspace.spec, gui: false } };
  let identity = 'original';
  const sampler = new WorkspacePerformanceSampler({ listExisting: async () => [other, headless, workspace] }, async selected => {
    assert.equal(selected, workspace);
    return { identity, cpuNs: performance.now() * 500000, memoryBytes: 768, supports60: true };
  });
  assert.deepEqual(sampler.snapshot(assignment), []);
  await setTimeout(125);
  assert.deepEqual(sampler.snapshot(assignment), []);
  await setImmediate();
  const [sample] = sampler.snapshot(assignment);
  assert.equal(sample.workspaceId, 'desktop');
  assert.equal(sample.generation, 3);
  assert.ok(sample.cpuMillis >= 450 && sample.cpuMillis <= 550);
  assert.equal(sample.memoryBytes, 768);
  assert.equal(sample.cpuLimitMillis, 2000);
  assert.equal(sample.supports60, true);
  await setImmediate();
  identity = 'replacement';
  await setTimeout(125);
  sampler.snapshot(assignment);
  await setImmediate();
  assert.deepEqual(sampler.snapshot(assignment), []);
  assert.deepEqual(sampler.snapshot({ ...assignment, assignmentGeneration: 2 }), []);
});
