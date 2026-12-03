import assert from 'node:assert/strict';
import test from 'node:test';
import { assertGuiContainerResources, workspaceContainerResources, workloadReadinessTimeoutMs } from './DockerWorkspaceResourceProfile.js';

test('GUI has a bounded browser task budget and orphan reaper within the original whole-workspace reservation', () => {
  const spec = Object.freeze({ gui: true, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 });
  assert.deepEqual(workspaceContainerResources(spec, 'workload'), { nanoCpus: 500_000_000, memoryBytes: 1024 ** 3, pidsLimit: 512, init: true });
  assert.deepEqual(workspaceContainerResources(spec, 'supervisor'), { nanoCpus: 500_000_000, memoryBytes: 1024 ** 3, pidsLimit: 128, init: false });
  assert.equal(workspaceContainerResources(spec, 'workload').memoryBytes + workspaceContainerResources(spec, 'supervisor').memoryBytes, spec.memoryBytes);
  assert(Object.isFrozen(workspaceContainerResources(spec, 'workload')));
  assert.equal(workloadReadinessTimeoutMs(spec), 60_000);
});

test('headless keeps the original per-role limits and does not request an init', () => {
  for (const gui of [undefined, false]) {
    const spec = { gui, cpuMillis: 1000, memoryBytes: 536_870_912 };
    assert.equal(workloadReadinessTimeoutMs(spec), 15_000);
    for (const role of ['supervisor', 'workload'] as const) {
      assert.deepEqual(workspaceContainerResources(spec, role), { nanoCpus: 500_000_000, memoryBytes: 268_435_456, pidsLimit: 128, init: false });
    }
  }
});

test('unsupported GUI minima and invalid numeric reservations refuse rather than creating an undersized or unlimited container', () => {
  const valid = { gui: true, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 };
  for (const change of [{ cpuMillis: 999 }, { memoryBytes: 2 * 1024 ** 3 - 1 }, { cpuMillis: NaN }, { memoryBytes: Infinity }, { cpuMillis: 1.5 }]) {
    assert.throws(() => workspaceContainerResources({ ...valid, ...change }, 'workload'), error => error instanceof Error && 'code' in error && error.code === 'capacity_unavailable');
  }
  assert.throws(() => workspaceContainerResources({ gui: false, cpuMillis: 1000, memoryBytes: 1 }, 'workload'));
});

test('actual GUI resource readback must match both roles, including init and the finite PID ceiling', () => {
  const spec = { gui: true, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 };
  for (const role of ['supervisor', 'workload'] as const) {
    const limits = workspaceContainerResources(spec, role);
    const actual = { NanoCpus: limits.nanoCpus, Memory: limits.memoryBytes, PidsLimit: limits.pidsLimit, Init: limits.init };
    assert.doesNotThrow(() => assertGuiContainerResources(spec, role, actual));
    for (const change of [{ NanoCpus: actual.NanoCpus + 1 }, { Memory: actual.Memory - 1 }, { PidsLimit: 0 }, { PidsLimit: actual.PidsLimit + 1 }, { Init: !limits.init }]) {
      assert.throws(() => assertGuiContainerResources(spec, role, { ...actual, ...change }), /profile differs/);
    }
  }
  assert.throws(() => assertGuiContainerResources(spec, 'workload', { NanoCpus: 500_000_000, Memory: 1024 ** 3, PidsLimit: 512 }), /profile differs/);
  for (const Init of [undefined, null, false]) {
    assert.doesNotThrow(() => assertGuiContainerResources(spec, 'supervisor', { NanoCpus: 500_000_000, Memory: 1024 ** 3, PidsLimit: 128, Init }));
  }
});
