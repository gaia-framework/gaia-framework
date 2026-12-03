import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseGuiRuntimePolicy as agentPolicy, guiPolicyDigest as agentDigest } from '../dist/config/GuiRuntimePolicy.js';
import { parseGuiRuntimePolicy as executorPolicy, guiPolicyDigest as executorDigest } from '../../workspace-executor/dist/isolated/protocol/GuiDeliveryFrames.js';

test('built agent and executor agree on the GUI policy across the machine boundary', () => {
  const policy = {
    version: 1,
    architecture: 'linux/amd64',
    supervisorImage: 'sha256:' + 'a'.repeat(64),
    workloadImage: 'sha256:' + 'b'.repeat(64),
    destinations: [{ host: 'example.com', ipv4: ['93.184.216.34'] }],
  };

  const allowedPolicies = [
    policy,
    { ...policy, destinations: [] },
    { ...policy, publicHttps: { excludedDomains: ['admin.example.com'], excludedIpv4: ['8.8.8.8'] } },
  ];
  for (const allowed of allowedPolicies) {
    const agent = agentPolicy(allowed);
    const executor = executorPolicy(allowed);
    assert.deepEqual(agent, allowed);
    assert.deepEqual(executor, allowed);
    assert.equal(agentDigest(agent), executorDigest(executor));
  }

  const deniedPolicies = [
    null,
    false,
    { ...policy, extra: true },
    { ...policy, version: 2 },
    { ...policy, destinations: [{ host: 'EXAMPLE.COM', ipv4: ['8.8.8.8'] }] },
    { ...policy, destinations: [{ host: 'metadata.internal', ipv4: ['169.254.169.254'] }] },
    { ...policy, destinations: [{ host: 'example.com', ipv4: ['127.0.0.1'] }] },
    { ...policy, destinations: [{ host: 'example.com', ipv4: ['192.31.196.1'] }] },
  ];
  for (const denied of deniedPolicies) {
    assert.throws(() => agentPolicy(denied));
    assert.throws(() => executorPolicy(denied));
  }
});
