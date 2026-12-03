import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { validatePooledRunConfiguration, WorkspaceKubernetesProfileSchema } from './WorkspaceKubernetesConfig.js';
import { createWorkspaceExecutionProfiles } from '../modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { WorkspaceProviderAdapterResolver } from '../modules/workspaces/infrastructure/providers/WorkspaceProviderAdapterResolver.js';
import { KubernetesComputerComputeProvider } from '../modules/workspaces/infrastructure/providers/kubernetes/KubernetesComputerComputeProvider.js';

const options = {
  apiServer: 'https://kubernetes.default.svc',
  namespace: 'workspaces',
  caFile: '/var/run/secrets/gaia/ca.crt',
  tokenFile: '/var/run/secrets/gaia/token',
  storageClassName: 'retained-disks',
  storageSizeGiB: 8,
  accessMode: 'ReadWriteOnce',
  supervisorImage: 'registry.example/gaia/supervisor@sha256:' + 'a'.repeat(64),
  workloadImage: 'registry.example/gaia/workload@sha256:' + 'b'.repeat(64),
  workloadSeccompProfile: 'gaia/workload.json',
  cpuMillis: 1000,
  memoryBytes: 1_073_741_824,
} as const;

describe('Kubernetes execution profiles', () => {
  it('checks the durable continuation key before an enabled pooled Run host starts', () => {
    const config = sinon.createStubInstance(ConfigService);
    const profiles = config.getOptional.withArgs('workspace-execution.profiles');
    const key = config.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey');
    profiles.returns({ vm: { provider: 'docker' }, pool: { provider: 'kubernetes', enabled: false } });
    validatePooledRunConfiguration(config);
    assert.equal(key.called, false);

    profiles.returns({ vm: { provider: 'docker' }, pool: { provider: 'kubernetes' } });
    for (const invalid of [undefined, 'x'.repeat(64), 'a'.repeat(63)]) {
      key.returns(invalid);
      assert.throws(() => validatePooledRunConfiguration(config), /64-character hexadecimal/);
    }
    key.returns('a1'.repeat(32));
    validatePooledRunConfiguration(config);
  });

  it('requires a scoped API origin, immutable images, explicit limits and a node-local seccomp profile', () => {
    assert.ok(WorkspaceKubernetesProfileSchema.safeParse(options).success);
    for (const change of [
      { apiServer: 'http://kubernetes.default.svc' }, { apiServer: 'https://alice@example.org' },
      { apiServer: 'https://example.org/overridden' }, { namespace: '*' }, { tokenFile: 'relative/token' },
      { accessMode: 'ReadWriteMany' }, { supervisorImage: 'example/supervisor:latest' },
      { workloadImage: 'sha256:' + 'a'.repeat(64) }, { workloadSeccompProfile: '../workload.json' },
      { cpuMillis: 0 }, { storageSizeGiB: 0 }, { nodeSelector: { 'invalid key': 'node' } },
    ]) {
      assert.equal(WorkspaceKubernetesProfileSchema.safeParse({ ...options, ...change }).success, false);
    }
  });

  it('requires an architecture-bound policy pair and process ceiling for the GA Kata release', () => {
    const sandbox = {
      supervisorPolicySha256: 'a'.repeat(64),
      workloadPolicySha256: 'b'.repeat(64),
      maxProcesses: 128,
    };
    const profile = { ...options, workloadImage: options.supervisorImage, runtimeClassName: 'kata-vm-isolation', sandbox };
    assert.ok(WorkspaceKubernetesProfileSchema.safeParse(profile).success);
    for (const change of [
      { sandbox: undefined }, { runtimeClassName: undefined }, { runtimeClassName: 'kata-vm-isolation-v2' },
      { architecture: 'linux/arm64' }, { workloadImage: options.workloadImage },
      { sandbox: { ...sandbox, supervisorPolicySha256: sandbox.workloadPolicySha256 } },
      { sandbox: { ...sandbox, workloadPolicySha256: 'unverified' } },
      { sandbox: { ...sandbox, maxProcesses: 63 } }, { sandbox: { ...sandbox, maxProcesses: 513 } },
    ]) {
      assert.equal(WorkspaceKubernetesProfileSchema.safeParse({ ...profile, ...change }).success, false);
    }
  });

  it('keeps node selector keys in ordinal order for immutable placement revisions', () => {
    const nodeSelector = { alpha: 'lower', 'a-B': 'dash', 'a.B': 'dot', Alpha: 'upper' };
    const parsed = WorkspaceKubernetesProfileSchema.parse({ ...options, nodeSelector });
    assert.deepEqual(Object.keys(parsed.nodeSelector!), ['Alpha', 'a-B', 'a.B', 'alpha']);
  });

  it('keeps Kata policy hashes and the process limit immutable after registration', () => {
    const config = sinon.createStubInstance(ConfigService);
    const sandbox = { supervisorPolicySha256: 'a'.repeat(64), workloadPolicySha256: 'b'.repeat(64), maxProcesses: 128 };
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('pool');
    config.getOptional.withArgs('workspace-execution.profiles').returns({
      pool: {
        provider: 'kubernetes',
        kubernetes: {
          ...options,
          workloadImage: options.supervisorImage,
          runtimeClassName: 'kata-vm-isolation',
          sandbox,
        },
      },
    });

    const registry = createWorkspaceExecutionProfiles(config);
    const profile = registry.resolveAdmission('pool');
    assert.ok(profile.kubernetes?.sandbox);
    assert.equal(Reflect.set(profile.kubernetes.sandbox, 'maxProcesses', 512), false);
    assert.deepEqual(profile.kubernetes.sandbox, sandbox);
  });

  it('pins configuration to saved workspaces and excludes host Docker from the Kubernetes path', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('default-vm');
    const profiles = (kubernetes: typeof options & { nodeSelector?: Record<string, string> }, enabled = true) => {
      config.getOptional.withArgs('workspace-execution.profiles').returns({
        'default-vm': { provider: 'docker' },
        'batch-pool': { provider: 'kubernetes', kubernetes, enabled },
      });
      return createWorkspaceExecutionProfiles(config);
    };
    const registry = profiles({ ...options, nodeSelector: { zone: 'a', pool: 'batch' } });
    const profile = registry.resolveAdmission('batch-pool');
    const saved = { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider };
    assert.equal(registry.resolveAdmission().provider, 'docker');
    assert.equal(profile.capabilities.storageKind, 'kubernetes-pvc');
    assert.equal(profile.capabilities.gui, false);
    assert.ok(Object.isFrozen(profile.kubernetes?.nodeSelector));
    const disabled = profiles({ ...options, nodeSelector: { pool: 'batch', zone: 'a' } }, false);
    assert.throws(() => disabled.resolveAdmission('batch-pool'));
    assert.equal(disabled.resolvePlacement(saved).revision, profile.revision);
    assert.throws(() => profiles(options).resolvePlacement(saved));

    const tightened = { ...options, nodeSelector: { pool: 'batch', zone: 'a' }, admission: { maxActive: 1 } };
    assert.equal(profiles(tightened).resolvePlacement(saved).revision, profile.revision);
    config.getOptional.withArgs('workspace-execution.profiles').returns({
      'default-vm': { provider: 'docker' },
      small: { provider: 'kubernetes', kubernetes: options },
      large: { provider: 'kubernetes', kubernetes: tightened },
    });
    assert.throws(() => createWorkspaceExecutionProfiles(config), /matching admission limits/);

    const adapters = new WorkspaceProviderAdapterResolver({ docker: () => assert.fail('Reached host Docker') });
    assert.throws(() => adapters.resolve('kubernetes'), /configured Kubernetes/);
    assert.throws(() => adapters.resolve('kubernetes', profile), /configured Kubernetes/);
    assert.throws(() => adapters.resolve('docker', profile), /does not match/);
  });

  it('admits a pooled Computer only with its unprivileged workspace service account', async () => {
    const metadata = { name: 'gaia-workspace', namespace: options.namespace, uid: 'id', resourceVersion: '1' };
    const get = sinon.stub();
    const provider = new KubernetesComputerComputeProvider(options, { get });

    for (const account of [undefined, { metadata }, { metadata, automountServiceAccountToken: true },
      { metadata: { ...metadata, deletionTimestamp: '2026-11-27T00:00:00Z' }, automountServiceAccountToken: false },
      { metadata: { ...metadata, namespace: 'another-pool' }, automountServiceAccountToken: false }]) {
      get.resolves(account);
      await assert.rejects(provider.ensureReady(), /misconfigured/);
    }
    get.resolves({ metadata, automountServiceAccountToken: false });
    await provider.ensureReady();
    for (const call of get.getCalls()) assert.deepEqual(call.args, ['serviceaccounts', 'gaia-workspace']);
  });
});
