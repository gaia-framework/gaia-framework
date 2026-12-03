import type { Scenario } from './conditions.js';

// Use complete, public example policies so the backend's cross-field validators run.
// None of these values are installed or emitted as defaults.
export function* workspaceScenarios(): Generator<Scenario> {
  const execution = 'workspace-execution';
  const profile = execution + '.profiles.reference';
  const machine = profile + '.machine';
  const pool = profile + '.kubernetes';
  const image = 'sha256:' + 'a'.repeat(64);
  const machineConfig = {
    architecture: 'linux/amd64', supervisorImage: image, workloadImage: image,
    cpuMillis: 1000, memoryBytes: 2_147_483_648,
  };
  const base = {
    [execution + '.defaultProfile']: 'local',
    [execution + '.profiles.local']: { provider: 'docker' },
  };
  const machineBase = { ...base, [profile + '.provider']: 'docker', [machine]: machineConfig };
  yield {
    baseline: { ...base, [profile + '.provider']: 'docker', [machine]: { ...machineConfig, cpuMillis: 500 } },
    when: [[machine + '.guiProfile', 'gui-v1']],
  };
  yield {
    baseline: { ...base, [execution + '.defaultProfile']: 'reference', [profile + '.provider']: 'docker' },
    when: [[profile + '.enabled', false]],
  };
  yield { baseline: machineBase, when: [[machine + '.desktopMaxFps', 60]] };
  yield { baseline: machineBase, when: [[machine + '.guiActivityVersion', 1]] };

  const poolConfig = {
    apiServer: 'https://kubernetes.example.test', namespace: 'workspaces',
    caFile: '/run/workspace/ca.crt', tokenFile: '/run/workspace/token',
    storageClassName: 'standard', storageSizeGiB: 8, accessMode: 'ReadWriteOnce',
    supervisorImage: 'registry.example.test/image@' + image,
    workloadImage: 'registry.example.test/image@' + image,
    workloadSeccompProfile: 'gaia/workload.json', cpuMillis: 1000, memoryBytes: 1_073_741_824,
  };
  const poolBase = { ...base, [profile + '.provider']: 'kubernetes', [pool]: poolConfig };
  yield { baseline: poolBase, when: [[machine, machineConfig]] };
  yield {
    baseline: { ...poolBase, [profile + '.enabled']: false },
    when: [[profile + '.provider', 'kubernetes'], [profile + '.enabled', true]],
  };
  yield { baseline: poolBase, when: [[pool + '.runtimeClassName', 'kata-vm-isolation']] };

  const subscription = '00000000-0000-4000-8000-000000000001';
  const scope = '/subscriptions/' + subscription + '/resourceGroups/example/providers/';
  const hosted = {
    profileId: 'reference', subscriptionId: subscription, tenantId: subscription, allocatorClientId: subscription,
    resourceGroup: 'example', location: 'eastus2', vmSize: 'Standard_D2s_v5',
    subnetId: scope + 'Microsoft.Network/virtualNetworks/example/subnets/private',
    securityGroupId: scope + 'Microsoft.Network/networkSecurityGroups/example',
    imageVersionId: scope + 'Microsoft.Compute/galleries/example/images/guest/versions/1.0.0',
    guestReleaseSha256: 'b'.repeat(64), operatorPublicKey: 'ssh-ed25519 AAAA',
    dataDiskGiB: 64, allocatorCredential: { kind: 'managed-identity' },
    guestAudience: 'api://' + subscription, limits: { maxComputers: 2, maxActiveVms: 1, maxRetainedGiB: 128 },
  };
  yield { baseline: machineBase, when: [[execution + '.hostedAzure', hosted]] };
  yield { baseline: base, when: [[execution + '.hostedAzure', hosted]] };
  yield { baseline: base, when: [[execution + '.desktopStreaming.provider', 'livekit']] };
  yield {
    baseline: { ...base, [execution + '.desktopStreaming.provider']: 'livekit' },
    when: [[execution + '.desktopStreaming.profileIds', ['local']]],
  };
}
