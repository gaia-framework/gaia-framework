import type { WorkspaceRunnerProvider } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceExecutionProfile } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceRunnerProviderService } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';

/** Engine identity is independent of execution location; a remote Docker profile never uses local Docker. */
export class WorkspaceProviderAdapterResolver {
  constructor(private readonly engines: Readonly<Partial<Record<WorkspaceRunnerProvider, () => WorkspaceRunnerProviderService>>>,
    private readonly machine?: (profile: WorkspaceExecutionProfile) => WorkspaceRunnerProviderService,
    private readonly kubernetes?: (profile: WorkspaceExecutionProfile) => WorkspaceRunnerProviderService) {}

  resolve(provider: WorkspaceRunnerProvider, profile?: WorkspaceExecutionProfile): WorkspaceRunnerProviderService {
    if (profile && profile.provider !== provider) throw new Error('Workspace profile engine does not match its placement');
    if (provider === 'kubernetes') {
      if (!profile?.kubernetes || !this.kubernetes) throw new Error('A configured Kubernetes workspace placement is required');
      return this.kubernetes(profile);
    }
    if (profile?.machine) {
      if (!this.machine) throw new Error('Machine execution adapter is not mounted');
      return this.machine(profile);
    }
    const factory = this.engines[provider];
    if (!factory) throw new Error('Unsupported workspace execution provider');

    return factory();
  }
}
