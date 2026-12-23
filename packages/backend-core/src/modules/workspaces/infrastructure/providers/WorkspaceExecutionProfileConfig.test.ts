import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { createWorkspaceExecutionProfiles } from './WorkspaceExecutionProfileConfig.js';

const original = { profileId: 'legacy-docker', provider: 'docker' as const,
  profileRevision: 'fc16336df70899bb114e5420361fc1b6302ea8b2a7ce0e5eff9beb60c29f28a0' };

describe('Workspace execution profile configuration', () => {
  it('creates a compatible Docker profile when new configuration is absent', () => {
    const config = sinon.createStubInstance(ConfigService);
    const registry = createWorkspaceExecutionProfiles(config);
    const profile = registry.resolveAdmission();
    assert.equal(profile.id, 'local-docker');
    assert.equal(profile.provider, 'docker');
    assert.equal(profile.capabilities.storageKind, 'docker-volume');
    assert.equal(profile.capabilities.isolation, 'host-container');
    assert.notEqual(profile.revision, original.profileRevision);
    assert.deepEqual(registry.list().map(item => item.id), ['local-docker']);
    assert.deepEqual(registry.resolveAdmission(original.profileId), profile);
    assert.deepEqual(registry.resolvePlacement(original), profile);
    assert.throws(() => registry.resolvePlacement({ ...original, provider: 'kubernetes' }));
    assert.throws(() => registry.resolvePlacement({ ...original, profileRevision: 'unknown' }));
    assert.throws(() => registry.resolvePlacement({ ...original, profileId: profile.id }), /changed/);
    config.getOptionalString.withArgs('workspace-executor.provider').returns('aci');
    assert.throws(() => createWorkspaceExecutionProfiles(config), /Unsupported workspace runner provider/);
  });

  it('recovers old and new built-in placements without redirecting either one to a custom local-docker machine', () => {
    const config = sinon.createStubInstance(ConfigService);
    const builtin = createWorkspaceExecutionProfiles(config).resolveAdmission();
    const current = { profileId: builtin.id, provider: builtin.provider, profileRevision: builtin.revision };
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('local-docker');
    config.getOptional.withArgs('workspace-execution.profiles').returns({
      'local-docker': { provider: 'docker', machine: { architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`,
        workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912 } },
    });
    const custom = createWorkspaceExecutionProfiles(config);
    assert.equal(custom.resolveAdmission().capabilities.isolation, 'dedicated-machine');
    assert.throws(() => custom.resolveAdmission('legacy-docker'), /disabled/);
    for (const placement of [original, current]) {
      const saved = custom.resolvePlacement(placement);
      assert.equal(saved.enabled, false);
      assert.equal(saved.machine, undefined);
      assert.equal(saved.capabilities.storageKind, 'docker-volume');
    }
  });

  it('keeps profile revision stable when only admission is disabled', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('current');
    config.getOptional.withArgs('workspace-execution.profiles').returns({ current: { provider: 'docker' }, old: { provider: 'docker' } });
    const before = createWorkspaceExecutionProfiles(config).resolveAdmission('old');
    config.getOptional.withArgs('workspace-execution.profiles').returns({ current: { provider: 'docker' }, old: { provider: 'docker', enabled: false } });
    const after = createWorkspaceExecutionProfiles(config).resolvePlacement({ profileId: before.id, profileRevision: before.revision, provider: before.provider });
    assert.equal(after.revision, before.revision);
    assert.equal(after.enabled, false);
  });

  it('freezes machine location policy and changes revision when its execution contract changes', () => {
    const config = sinon.createStubInstance(ConfigService);
    const machine = { architecture: 'linux/amd64' as const, supervisorImage: `sha256:${'a'.repeat(64)}`,
      workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912 };
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('vm');
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine } });
    const original = createWorkspaceExecutionProfiles(config).resolveAdmission();
    assert.equal(original.provider, 'docker');
    assert.equal(original.capabilities.storageKind, 'machine-ext4');
    assert.equal(original.capabilities.gui, false);
    assert.equal(Object.isFrozen(original.machine), true);
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine: {
      memoryBytes: machine.memoryBytes, cpuMillis: machine.cpuMillis, workloadImage: machine.workloadImage,
      supervisorImage: machine.supervisorImage, architecture: machine.architecture,
    } } });
    assert.equal(createWorkspaceExecutionProfiles(config).resolveAdmission().revision, original.revision);
    machine.cpuMillis = 2000;
    assert.equal(original.machine?.cpuMillis, 1000);
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine } });
    assert.notEqual(createWorkspaceExecutionProfiles(config).resolveAdmission().revision, original.revision);
  });

  it('requires the shared GUI minimum and preserves headless defaults and immutable revisions', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('vm');
    const machine = { architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`,
      workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912 };
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine } });
    const headless = createWorkspaceExecutionProfiles(config).resolveAdmission();
    assert.equal(headless.capabilities.gui, false);
    assert.equal(headless.machine?.guiProfile, undefined);
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine: { ...machine, guiProfile: 'gui-v1' } } });
    assert.throws(() => createWorkspaceExecutionProfiles(config));
    for (const budget of [{ cpuMillis: 999, memoryBytes: 2 * 1024 ** 3 }, { cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 - 1 }]) {
      config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine: { ...machine, ...budget, guiProfile: 'gui-v1' } } });
      assert.throws(() => createWorkspaceExecutionProfiles(config));
    }
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine: { ...machine, memoryBytes: 2 * 1024 ** 3, guiProfile: 'gui-v1' } } });
    const gui = createWorkspaceExecutionProfiles(config).resolveAdmission();
    assert.equal(gui.capabilities.gui, true);
    assert.equal(gui.machine?.guiProfile, 'gui-v1');
    assert.notEqual(gui.revision, headless.revision);
    assert.equal(Object.isFrozen(gui.machine), true);
    config.getOptional.withArgs('workspace-execution.profiles').returns({ vm: { provider: 'docker', machine } });
    assert.equal(createWorkspaceExecutionProfiles(config).resolveAdmission().revision, headless.revision);
  });
});
