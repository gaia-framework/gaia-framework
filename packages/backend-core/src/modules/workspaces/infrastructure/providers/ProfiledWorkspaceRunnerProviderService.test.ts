import assert from 'node:assert/strict';
import { ProfiledWorkspaceRunnerProviderService } from './ProfiledWorkspaceRunnerProviderService.js';
import { WorkspaceExecutionProfileRegistry } from '../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import type { WorkspaceRunnerProviderService } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceLifecycleContext } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { WorkspaceExecutionProfile } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

describe('Workspace provider placement routing', () => {
  function fixture() {
    const calls: string[] = [];
    const adapter = (name: string): WorkspaceRunnerProviderService => ({
      async startWorkspace(args) {
        calls.push(`${name}:start:${args.runId}`);
        return { runnerId: args.runId, status: 'running', startedAt: new Date() };
      },
      async stopWorkspace(id) { calls.push(`${name}:stop:${id}`); },
      async inspectWorkspace() { return {}; },
      async inspectWorkspaceState() { return 'running'; },
      async resolveImage(image) {
        calls.push(`${name}:image`);
        return image;
      },
      async prepareStorage() { calls.push(`${name}:prepare`); },
      async deleteStorage() { calls.push(`${name}:delete`); },
    });
    const docker = adapter('docker');
    const kubernetes = adapter('kubernetes');
    const profiles: WorkspaceExecutionProfile[] = [{
      id: 'saved-docker', revision: 'one', provider: 'docker', enabled: false,
      capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' }
    },
    {
      id: 'new-kubernetes', revision: 'two', provider: 'kubernetes', enabled: true,
      capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'kubernetes-pvc', isolation: 'pod' }
    }];
    const registry = new WorkspaceExecutionProfileRegistry(profiles, 'new-kubernetes');

    return { calls, router: new ProfiledWorkspaceRunnerProviderService(registry, 'kubernetes', provider => provider === 'docker' ? docker : kubernetes) };
  }

  it('keeps saved storage and cleanup on Docker after admission switches to Kubernetes', async () => {
    const { calls, router } = fixture();
    const placement = { profileId: 'saved-docker', profileRevision: 'one', provider: 'docker' as const };
    const storage = { workspace: 'original-volume', state: 'original-state' };
    await router.prepareStorage(storage, placement);
    await router.startWorkspace({ runId: 'original', runnerImage: 'immutable', runnerProvider: 'docker', env: {}, storage, placement });
    await router.stopWorkspace('original', placement);
    await router.deleteStorage(storage, placement);
    assert.deepEqual(calls, ['docker:prepare', 'docker:start:original', 'docker:stop:original', 'docker:delete']);
  });

  it('routes legacy cleanup by persisted provider rather than current default', async () => {
    const { calls, router } = fixture();
    await router.stopWorkspace('legacy', { provider: 'docker' });
    assert.deepEqual(calls, ['docker:stop:legacy']);
  });

  it('rejects modified placement before invoking any adapter', async () => {
    const { calls, router } = fixture();
    await assert.rejects(async () => router.stopWorkspace('original', { profileId: 'saved-docker', profileRevision: 'changed', provider: 'docker' }), /changed/);
    assert.deepEqual(calls, []);
  });

  it('refuses mismatched start requests without allocating resources', async () => {
    const { calls, router } = fixture();
    await assert.rejects(async () => router.startWorkspace({
      runId: 'bad', runnerImage: 'immutable', runnerProvider: 'kubernetes', env: {},
      placement: { profileId: 'saved-docker', profileRevision: 'one', provider: 'docker' }
    }), /does not match/);
    assert.deepEqual(calls, []);
  });

  it('preserves immutable placement and lifecycle authority for every delegated storage and runner verb', async () => {
    const profile: WorkspaceExecutionProfile = {
      id: 'saved', revision: 'one', provider: 'docker', enabled: true,
      capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' }
    };
    const registry = new WorkspaceExecutionProfileRegistry([profile], 'saved');
    const placement = { profileId: 'saved', profileRevision: 'one', provider: 'docker' as const };
    const lifecycle: WorkspaceLifecycleContext = { lease: { workspaceId: 'workspace', owner: 'lease-owner', generation: 2 }, abortSignal: new AbortController().signal };
    const received: string[] = [];
    function verify(verb: string, saved: unknown, context: unknown) {
      assert.equal(saved, placement);
      assert.equal(context, lifecycle);
      received.push(verb);
    }
    const adapter: WorkspaceRunnerProviderService = {
      async startWorkspace(args) {
        verify('start', args.placement, args.lifecycle);
        return { runnerId: 'original', status: 'running', startedAt: new Date() };
      },
      async stopWorkspace(_id, saved, context) { verify('stop', saved, context); },
      async inspectWorkspace(_id, saved, context) {
        verify('inspect', saved, context);
        return {};
      },
      async prepareStorage(_storage, saved, context) { verify('prepare', saved, context); },
      async deleteStorage(_storage, saved, context) { verify('delete', saved, context); },
      async inspectWorkspaceState(_id, saved, context) {
        verify('state', saved, context);
        return 'running';
      },
    };
    const router = new ProfiledWorkspaceRunnerProviderService(registry, 'kubernetes', (_provider, saved) => {
      assert.deepEqual(saved, registry.resolvePlacement(placement));
      return adapter;
    });
    const storage = { workspace: 'original', state: 'original-state' };
    await router.prepareStorage(storage, placement, lifecycle);
    await router.startWorkspace({ runId: 'workspace', runnerImage: 'pinned', runnerProvider: 'docker', env: {}, placement, lifecycle });
    await router.stopWorkspace('original', placement, lifecycle);
    await router.inspectWorkspace('original', placement, lifecycle);
    await router.inspectWorkspaceState('original', placement, lifecycle);
    await router.isWorkspaceRunning('original', placement, lifecycle);
    await router.deleteStorage(storage, placement, lifecycle);
    assert.deepEqual(received, ['prepare', 'start', 'stop', 'inspect', 'state', 'state', 'delete']);
  });
});
