import type { WorkspaceRunnerProvider } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceProviderSelection, WorkspaceExecutionProfile, WorkspaceExecutionPlacement } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceExecutionProfiles } from '../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { LocalWorkspaceUpgrade, WorkspaceRunnerProviderService, WorkspaceRunnerStartRequest, WorkspaceStorageBinding, WorkspaceLifecycleContext } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';

/** Legacy rows stay on their original installation adapter; placed rows never use a default. */
export class ProfiledWorkspaceRunnerProviderService implements WorkspaceRunnerProviderService {
  constructor(
    private readonly profiles: WorkspaceExecutionProfiles,
    private readonly legacyProvider: WorkspaceRunnerProvider,
    private readonly adapter: (provider: WorkspaceRunnerProvider, profile?: WorkspaceExecutionProfile) => WorkspaceRunnerProviderService,
  ) {}

  startWorkspace(request: WorkspaceRunnerStartRequest) {
    const profile = request.placement ? this.profiles.resolvePlacement(request.placement) : undefined;
    const provider = profile?.provider ?? request.runnerProvider;
    if (provider !== request.runnerProvider) throw new Error('Workspace placement does not match its provider');
    return this.adapter(provider, profile).startWorkspace(request);
  }

  stopWorkspace(id: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext, candidateName?: string) {
    const adapter = this.resolve(placement);
    return adapter.stopWorkspace(id, placement, lifecycle, candidateName);
  }

  poolPodLimit(placement: WorkspaceExecutionPlacement): Promise<number> {
    const adapter = this.resolve(placement);
    if (!adapter.poolPodLimit) throw new Error('Workspace pool quota is unavailable');
    return adapter.poolPodLimit(placement);
  }

  inspectWorkspace(id: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    return this.resolve(placement).inspectWorkspace(id, placement, lifecycle);
  }

  prepareLocalUpgrade(upgrade: LocalWorkspaceUpgrade, placement: WorkspaceProviderSelection, signal: AbortSignal) {
    const adapter = this.resolve(placement);
    if (!adapter.prepareLocalUpgrade) throw new Error('Workspace adapter cannot migrate local storage');
    return adapter.prepareLocalUpgrade(upgrade, placement, signal);
  }

  resolveImage(image: string, placement?: WorkspaceProviderSelection, gui?: boolean) {
    const adapter = this.resolve(placement);
    if (!adapter.resolveImage) throw new Error('Workspace adapter cannot resolve images');
    return adapter.resolveImage(image, placement, gui);
  }

  prepareStorage(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    const adapter = this.resolve(placement);
    if (!adapter.prepareStorage) throw new Error('Workspace adapter cannot prepare durable storage');
    return adapter.prepareStorage(storage, placement, lifecycle);
  }

  deleteStorage(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    const adapter = this.resolve(placement);
    if (!adapter.deleteStorage) throw new Error('Workspace adapter cannot delete durable storage');
    return adapter.deleteStorage(storage, placement, lifecycle);
  }

  async inspectWorkspaceState(id: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<'starting' | 'running' | 'stopped'> {
    const adapter = this.resolve(placement);
    if (adapter.inspectWorkspaceState) return adapter.inspectWorkspaceState(id, placement, lifecycle);
    if (adapter.isWorkspaceRunning) return await adapter.isWorkspaceRunning(id, placement, lifecycle) ? 'running' : 'stopped';
    throw new Error('Workspace adapter cannot observe executor state');
  }

  async isWorkspaceRunning(id: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<boolean> {
    return await this.inspectWorkspaceState(id, placement, lifecycle) !== 'stopped';
  }

  private resolve(placement?: WorkspaceProviderSelection) {
    const profile = placement && 'profileId' in placement ? this.profiles.resolvePlacement(placement) : undefined;
    return this.adapter(profile?.provider ?? placement?.provider ?? this.legacyProvider, profile);
  }
}
