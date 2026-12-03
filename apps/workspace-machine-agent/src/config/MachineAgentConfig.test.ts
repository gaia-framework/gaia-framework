import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMachineAgentConfig, machineAgentConfigDigest, machineStatePath, type MachineAgentConfig } from './MachineAgentConfig.js';

const image = `sha256:${'a'.repeat(64)}`;
function configuration() {
  return { version: 1, endpoint: 'wss://gaia.example/workspace-machines/connect',
    disk: { mountpoint: '/srv/gaia-data', filesystemUuid: '11111111-1111-4111-8111-111111111111', minimumAvailableBytes: 1024 },
    images: { architecture: 'linux/amd64', allowed: { supervisor: [image], workload: [image] } },
    capacity: { cpuMillis: 2000, memoryBytes: 536870912 } };
}

test('operator settings select retained state without accepting alternate state paths or Docker definitions', () => {
  const input = configuration(), parsed = parseMachineAgentConfig(JSON.stringify(input));
  assert.equal(machineStatePath(parsed), '/srv/gaia-data/machine-agent');
  for (const key of ['state', 'dockerSocket', 'supervisorExtraHosts', 'enrollmentToken', 'insecure']) {
    assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...input, [key]: 'UNTRUSTED_SENTINEL' })), /^Error: Machine agent configuration is invalid$/);
  }
});

test('rejects insecure endpoints, mutable images and invalid capacity without reflecting secrets', () => {
  const input = configuration();
  const invalid = [
    { ...input, endpoint: 'ws://gaia.example/connect' }, { ...input, endpoint: 'wss://user:secret@gaia.example/connect' },
    { ...input, endpoint: 'wss://gaia.example/connect?secret=value' },
    { ...input, images: { ...input.images, allowed: { supervisor: ['image:latest'], workload: [image] } } },
    { ...input, images: { ...input.images, architecture: ['linux/amd64'] } },
    { ...input, capacity: { cpuMillis: 0, memoryBytes: 1 } },
    { ...input, disk: { ...input.disk, mountpoint: '/srv/../srv/gaia-data' } },
    { ...input, caPem: '-----BEGIN PRIVATE KEY-----\nSECRET' },
  ];
  for (const value of invalid) assert.throws(() => parseMachineAgentConfig(JSON.stringify(value)), /^Error: Machine agent configuration is invalid$/);
  assert.throws(() => parseMachineAgentConfig('{SECRET'), /^Error: Machine agent configuration is invalid$/);
});

test('legacy protected configuration retains its exact pre-handoff digest and no capability', () => {
  const parsed = parseMachineAgentConfig(JSON.stringify(configuration()));
  assert.equal(parsed.pendingCapacityPolicyHandoff, undefined);
  assert.equal(machineAgentConfigDigest(parsed), 'b1a82e53bafce24952f43e1cfb01b2caac62a79f0590502736cb929bfbd6ac49');
});
test('pending handoff is explicit protected configuration and cannot supply a caller-selected policy', () => {
  const original = parseMachineAgentConfig(JSON.stringify(configuration()));
  const optedIn = parseMachineAgentConfig(JSON.stringify({ ...configuration(), pendingCapacityPolicyHandoff: true }));
  assert.equal(optedIn.pendingCapacityPolicyHandoff, true); assert.notEqual(machineAgentConfigDigest(optedIn), machineAgentConfigDigest(original));
  assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...configuration(), pendingCapacityPolicyHandoff: false })));
  assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...configuration(), pendingCapacityPolicyHandoff: { policyId: 'untrusted' } })));
});

const guiDelivery = { version: 1, architecture: 'linux/amd64', supervisorImage: 'sha256:' + 'a'.repeat(64),
  workloadImage: 'sha256:' + 'b'.repeat(64), destinations: [{ host: 'example.com', ipv4: ['93.184.216.34'] }] };
test('protected GUI policy is an independent opt-in and preserves legacy and pending-handoff identities', () => {
  const ordinary = parseMachineAgentConfig(JSON.stringify(configuration()));
  const gui = parseMachineAgentConfig(JSON.stringify({ ...configuration(), guiDelivery }));
  const pending = parseMachineAgentConfig(JSON.stringify({ ...configuration(), pendingCapacityPolicyHandoff: true }));
  const both = parseMachineAgentConfig(JSON.stringify({ ...configuration(), pendingCapacityPolicyHandoff: true, guiDelivery }));
  assert.equal(machineAgentConfigDigest(ordinary), 'b1a82e53bafce24952f43e1cfb01b2caac62a79f0590502736cb929bfbd6ac49');
  assert.equal(new Set([ordinary, gui, pending, both].map(machineAgentConfigDigest)).size, 4);
  assert.deepEqual(both.guiDelivery, gui.guiDelivery);
  assert.equal(machineStatePath(both), machineStatePath(ordinary));
  const localOnly = parseMachineAgentConfig(JSON.stringify({ ...configuration(), guiDelivery: { ...guiDelivery, destinations: [] } }));
  assert.notEqual(machineAgentConfigDigest(localOnly), machineAgentConfigDigest(gui));
});

test('present invalid GUI policy refuses in both parser and digest instead of being canonicalized to absence', () => {
  const ordinary = parseMachineAgentConfig(JSON.stringify(configuration()));
  for (const invalid of [null, false, true, {}, { ...guiDelivery, destinations: [{ host: 'localhost', ipv4: ['127.0.0.1'] }] },
    { ...guiDelivery, version: 2 }, { ...guiDelivery, untrusted: true }]) {
    for (const extras of [{}, { pendingCapacityPolicyHandoff: true }]) {
      assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...configuration(), ...extras, guiDelivery: invalid })));
      // Invalid direct typed callers cannot omit a present field through a truthy digest check.
      assert.throws(() => machineAgentConfigDigest({ ...ordinary, ...extras, guiDelivery: invalid } as unknown as MachineAgentConfig));
    }
  }
});


test('initial native policy reference is explicit, headless and separate from GUI or recovery configuration', () => {
  const input = configuration(), nativeCapacityPolicySha256 = 'c'.repeat(64);
  const native = parseMachineAgentConfig(JSON.stringify({ ...input, pendingCapacityPolicyHandoff: true, nativeCapacityPolicySha256 }));
  assert.equal(native.nativeCapacityPolicySha256, nativeCapacityPolicySha256);
  assert.notEqual(machineAgentConfigDigest(native), machineAgentConfigDigest(parseMachineAgentConfig(JSON.stringify(input))));
  for (const extra of [{ nativeCapacityPolicySha256 },
    { pendingCapacityPolicyHandoff: true, nativeCapacityPolicySha256: 'invalid' },
    { pendingCapacityPolicyHandoff: true, nativeCapacityPolicySha256, guiDelivery },
    { pendingCapacityPolicyHandoff: true, nativeCapacityPolicySha256, coldRecipient: { version: 1 } }]) {
    assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...input, ...extra })));
  }
});
