import assert from 'node:assert/strict';
import test from 'node:test';
import { machineAgentConfigDigest, type MachineAgentConfig } from './MachineAgentConfig.js';

function configuration(): MachineAgentConfig {
  return { version: 1, endpoint: 'wss://fixture.invalid/machine',
    disk: { mountpoint: '/srv/gaia-data', filesystemUuid: '11111111-1111-4111-8111-111111111111', minimumAvailableBytes: 1024 },
    images: { architecture: 'linux/amd64', allowed: { supervisor: [`sha256:${'a'.repeat(64)}`], workload: [`sha256:${'b'.repeat(64)}`] } },
    capacity: { cpuMillis: 2000, memoryBytes: 1_073_741_824 } };
}

test('capacity config fingerprint is stable across object property ordering', () => {
  const value = configuration();
  assert.equal(machineAgentConfigDigest(value), machineAgentConfigDigest({ capacity: value.capacity,
    images: value.images, disk: value.disk, endpoint: value.endpoint, version: value.version }));
});

test('capacity config fingerprint binds TOTAL, disk and images independently', () => {
  const value = configuration(), expected = machineAgentConfigDigest(value);
  assert.notEqual(machineAgentConfigDigest({ ...value, capacity: { ...value.capacity, cpuMillis: 3000 } }), expected);
  assert.notEqual(machineAgentConfigDigest({ ...value, disk: { ...value.disk, minimumAvailableBytes: 2048 } }), expected);
  assert.notEqual(machineAgentConfigDigest({ ...value, images: { ...value.images,
    allowed: { ...value.images.allowed, workload: [`sha256:${'c'.repeat(64)}`] } } }), expected);
});

test('capacity config fingerprint binds endpoint and optional public CA without mutating config', () => {
  const value = configuration(), before = structuredClone(value), expected = machineAgentConfigDigest(value);
  assert.notEqual(machineAgentConfigDigest({ ...value, endpoint: 'wss://other.invalid/machine' }), expected);
  assert.notEqual(machineAgentConfigDigest({ ...value, caPem: 'SYNTHETIC_PUBLIC_CA' }), expected);
  assert.deepEqual(value, before); assert.match(expected, /^[a-f0-9]{64}$/);
});
