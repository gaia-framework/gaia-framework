import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { MachineEnrollmentAuthorizer, MachineEnrollmentConstraints } from '../../../domain/ports/providers/machines/MachineEnrollmentAuthorizer.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { MachineAuthenticationError } from '../../../domain/errors/MachineAuthenticationError.js';

export class ProfileMachineEnrollmentAuthorizer implements MachineEnrollmentAuthorizer {
  constructor(private readonly profiles: WorkspaceExecutionProfiles) {}

  async assertEnrollmentAllowed(computer: Computer): Promise<MachineEnrollmentConstraints> {
    const profile = this.profiles.resolvePlacement(computer.placement);
    if (!profile.enabled || !profile.machine || profile.hosted || profile.provider !== 'docker') throw new MachineAuthenticationError();
    return { architecture: profile.machine.architecture };
  }
}
