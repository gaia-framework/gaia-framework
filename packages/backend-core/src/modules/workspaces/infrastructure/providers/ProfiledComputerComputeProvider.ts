import type { Computer } from '../../../../shared/domain/models/workspaces/Computer.js';
import type { ComputerComputeProvider } from '../../domain/ports/providers/computers/ComputerComputeProvider.js';
import type { WorkspaceExecutionProfiles } from '../../domain/ports/providers/WorkspaceExecutionProfiles.js';

/** Placement selects the control boundary; a machine Computer never uses installation Docker readiness. */
export class ProfiledComputerComputeProvider implements ComputerComputeProvider {
  constructor(private readonly profiles: WorkspaceExecutionProfiles, private readonly local: (computer: Computer) => ComputerComputeProvider,
    private readonly machine: () => ComputerComputeProvider, private readonly hosted?: (profileId: string) => ComputerComputeProvider | undefined) {}

  ensureReady(computer: Computer, operationId: string) { return this.resolve(computer).ensureReady(computer, operationId); }

  stop(computer: Computer, operationId: string) { return this.resolve(computer).stop(computer, operationId); }

  private resolve(computer: Computer) {
    const profile = this.profiles.resolvePlacement(computer.placement);
    if (!profile.hosted) return profile.machine ? this.machine() : this.local(computer);
    const provider = this.hosted?.(profile.id);
    if (!provider) throw new Error('Hosted Computer allocator is unavailable');
    return provider;
  }
}
