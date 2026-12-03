import Docker from 'dockerode';
import { inject, injectable, optional } from 'inversify';
import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { ComputerComputeProvider } from '../../../domain/ports/providers/computers/ComputerComputeProvider.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { WorkspaceTypes } from '../../di/types.js';

/** A local Computer controls admission, never the installation's Docker daemon power. */
@injectable()
export class LocalComputerComputeProvider implements ComputerComputeProvider {
  private readonly docker = new Docker();

  constructor(@inject(WorkspaceTypes.WorkspaceExecutionProfiles) @optional() private readonly profiles?: WorkspaceExecutionProfiles) {}

  async ensureReady(computer: Computer): Promise<void> {
    if (this.profiles?.resolvePlacement(computer.placement).machine) throw new Error('Machine execution adapter is not mounted');
    if (computer.placement.provider === 'docker') await this.docker.ping();
  }

  async stop(_computer: Computer): Promise<void> {
    // Lifecycle admission already prevents stopping with an active workspace.
    // Shared local Docker infrastructure must remain available to other Computers.
  }
}
