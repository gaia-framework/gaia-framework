import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import type { ExecutionMachineIdentity } from '../../../models/machines/ExecutionMachineIdentity.js';

export interface MachineEnrollmentConstraints {
  architecture: ExecutionMachineIdentity['architecture'];
}

export interface MachineEnrollmentAuthorizer {
  /** Must reject legacy local Docker placements and any unqualified profile. */
  assertEnrollmentAllowed(computer: Computer): Promise<MachineEnrollmentConstraints | void>;
}
