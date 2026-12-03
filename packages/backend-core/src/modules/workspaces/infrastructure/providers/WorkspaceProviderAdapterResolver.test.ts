import assert from 'node:assert/strict';
import { WorkspaceProviderAdapterResolver } from './WorkspaceProviderAdapterResolver.js';
import { ProfiledWorkspaceRunnerProviderService } from './ProfiledWorkspaceRunnerProviderService.js';
import { createWorkspaceExecutionProfiles } from './WorkspaceExecutionProfileConfig.js';
import { createConfigService } from '../../../../config/config.js';
import { LocalComputerComputeProvider } from './docker/LocalComputerComputeProvider.js';

describe('Workspace machine placement refuses legacy adapter fallback', () => {
  it('refuses legacy and saved direct Docker placements when only remote execution is installed', () => {
    const adapters = new WorkspaceProviderAdapterResolver({});
    const profiles = createWorkspaceExecutionProfiles(createConfigService({ nodeEnv: 'test' }));
    assert.throws(() => adapters.resolve('docker'), /Unsupported workspace execution provider/);
    assert.throws(() => adapters.resolve('docker', profiles.resolveAdmission()), /Unsupported workspace execution provider/);
  });

  it('rejects every machine lifecycle operation before resolving local Docker', async () => {
    const machine = {
      architecture: 'linux/amd64' as const, supervisorImage: `sha256:${'a'.repeat(64)}`,
      workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912
    };
    const profiles = createWorkspaceExecutionProfiles(createConfigService({
      nodeEnv: 'test',
      'workspace-execution': { defaultProfile: 'vm', profiles: { vm: { provider: 'docker', machine } } }
    }));
    const profile = profiles.resolveAdmission(), placement = { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider };
    let localCalls = 0;
    const forbidden = () => {
      localCalls++;
      throw new Error('Must not resolve local infrastructure');
    };
    const adapters = new WorkspaceProviderAdapterResolver({ docker: forbidden });
    const router = new ProfiledWorkspaceRunnerProviderService(profiles, 'docker', (provider, saved) => adapters.resolve(provider, saved));
    const storage = { workspace: 'gaia-workspace-original', state: 'gaia-workspace-state-original' };
    for (const operation of [() => router.resolveImage('image', placement), () => router.prepareStorage(storage, placement),
    () => router.startWorkspace({ runId: 'workspace', runnerImage: machine.workloadImage, runnerProvider: 'docker', env: {}, placement }),
    () => router.stopWorkspace('original', placement), () => router.deleteStorage(storage, placement),
    () => router.inspectWorkspace('original', placement), () => router.inspectWorkspaceState('original', placement)]) {
      await assert.rejects(async () => operation(), /Machine execution adapter is not mounted/);
    }
    const now = new Date();
    await assert.rejects(new LocalComputerComputeProvider(profiles).ensureReady({
      id: 'computer', userId: 'owner', name: 'VM', placement,
      status: 'stopped', assignmentGeneration: 0, revision: 0, createdAt: now, updatedAt: now
    }), /Machine execution adapter is not mounted/);
    assert.equal(localCalls, 0);
  });
});
