import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseGuiRuntimePolicy, guiPolicyDigest, assertGuiImages, publicGuiIPv4 } from './GuiRuntimePolicy.js';
import { parseMachineAgentConfig, machineAgentConfigDigest } from './MachineAgentConfig.js';

const image = 'sha256:' + 'a'.repeat(64), other = 'sha256:' + 'b'.repeat(64);
const policy = { version: 1, architecture: 'linux/amd64', supervisorImage: image, workloadImage: other,
  destinations: [{ host: 'example.com', ipv4: ['93.184.216.34'] }] };
const config = { version: 1, endpoint: 'wss://control.example.com/machines',
  disk: { mountpoint: '/srv/gaia-data', filesystemUuid: '12345678-1234-4234-8234-123456789abc', minimumAvailableBytes: 1 },
  images: { architecture: 'linux/amd64', allowed: { supervisor: [image], workload: [other] } },
  capacity: { cpuMillis: 1000, memoryBytes: 536870912 } };

test('public HTTPS requires explicit operator policy and changes its identity', () => {
  const publicHttps = { excludedDomains: ['admin.example.net'], excludedIpv4: ['8.8.8.8'] };
  assert.deepEqual(parseGuiRuntimePolicy({ ...policy, publicHttps }).publicHttps, publicHttps);
  assert.notEqual(guiPolicyDigest(parseGuiRuntimePolicy({ ...policy, publicHttps })), guiPolicyDigest(parseGuiRuntimePolicy(policy)));
  for (const invalid of [true, null, {}, { ...publicHttps, excludedDomains: ['*'] }, { ...publicHttps, excludedIpv4: ['127.0.0.1'] }]) {
    assert.throws(() => parseGuiRuntimePolicy({ ...policy, publicHttps: invalid }));
  }
});

test('closed GUI policy snapshots preserve explicit local-only mode and exact selected image pair', () => {
  const captured = parseGuiRuntimePolicy(policy);
  policy.destinations[0].ipv4.push('8.8.8.8');
  assert.deepEqual(captured.destinations[0].ipv4, ['93.184.216.34']); policy.destinations[0].ipv4.pop();
  assert.equal(Object.isFrozen(captured.destinations[0].ipv4), true);
  assert.deepEqual(parseGuiRuntimePolicy({ ...policy, destinations: [] }).destinations, []);
  assert.equal(assertGuiImages(captured, { supervisor: image, workload: other }, 'linux/amd64').workloadImage, other);
  assert.throws(() => assertGuiImages(undefined, { supervisor: image, workload: other }));
  assert.throws(() => assertGuiImages(captured, { supervisor: other, workload: image }));
  assert.throws(() => assertGuiImages(captured, { supervisor: image, workload: other }, 'linux/arm64'));
});

test('special/private/platform, ambiguous hosts, extra keys, duplicates and configurable limits are refused', () => {
  for (const address of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1',
    '192.168.1.1', '192.31.196.1', '192.52.193.1', '192.175.48.1', '192.88.99.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255', '168.63.129.16', '093.184.216.34', '::1']) {
    assert.equal(publicGuiIPv4(address), false, address);
    assert.throws(() => parseGuiRuntimePolicy({ ...policy, destinations: [{ host: 'example.com', ipv4: [address] }] }));
  }
  for (const host of ['localhost', 'service.internal', 'x.local', 'EXAMPLE.COM', '*.example.com', 'example.com.', '127.0.0.1', 'user@example.com']) {
    assert.throws(() => parseGuiRuntimePolicy({ ...policy, destinations: [{ host, ipv4: ['8.8.8.8'] }] }));
  }
  assert.throws(() => parseGuiRuntimePolicy({ ...policy, maximumFlows: 999 }));
  assert.throws(() => parseGuiRuntimePolicy({ ...policy, destinations: [policy.destinations[0], policy.destinations[0]] }));
  assert.throws(() => parseGuiRuntimePolicy({ ...policy, destinations: [{ host: 'example.com', ipv4: [] }] }));
});

test('operator config fingerprints GUI policy and preserves ordinary absent defaults', () => {
  const ordinary = parseMachineAgentConfig(JSON.stringify(config)), gui = parseMachineAgentConfig(JSON.stringify({ ...config, guiDelivery: policy }));
  assert.equal(ordinary.guiDelivery, undefined);
  assert.equal(machineAgentConfigDigest(ordinary), '2b7b3de9688c147c0373be647fc58cd87be006f02d3c541cf6af98bea198104d');
  for (const invalid of [null, false]) {
    assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...config, guiDelivery: invalid })));
    const mutated = parseMachineAgentConfig(JSON.stringify(config));
    Object.defineProperty(mutated, 'guiDelivery', { value: invalid });
    assert.throws(() => machineAgentConfigDigest(mutated));
  }
  assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...config, coldRecipient: { version: 1, profile: 'independent-cold-recipient-v1', operationId: '12345678-1234-4234-8234-123456789abc' } }))); // Deferred cold profile cannot enter standalone GUI composition.
  assert.notEqual(machineAgentConfigDigest(ordinary), machineAgentConfigDigest(gui));
  assert.equal(guiPolicyDigest(parseGuiRuntimePolicy(policy)), guiPolicyDigest(parseGuiRuntimePolicy({ ...policy })));
  assert.throws(() => parseMachineAgentConfig(JSON.stringify({ ...config, guiDelivery: { ...policy, token: 'foreign' } })));
});
