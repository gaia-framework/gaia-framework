import type {
  MachineCapacityReconciliation, ClosedMachineCapacityChallenge, CapacityChallengeHeader,
  CapacityChallengePage, OriginalNativeCapacityReady, CommittedCapacityActivation,
  OriginalNativeCapacityActive, ActiveCapacityReference,
} from '@gaia-framework/workspace-machine-protocol';
import type { ClosedMachineCapacityActivation } from '../../../../models/machines/ClosedMachineCapacityActivation.js';
import type { ExecutionMachineIdentity } from '../../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../models/machines/MachineConnection.js';

/** Its SQL adapter must lock/revalidate the current authenticated connection,
 * pending policy, exact installation reference and every Computer-wide retained writer before returning.
 * Closed evidence cannot become a dispatch certificate through this port.
 */
export interface MachineCapacityActivationRepository {
  beginClosedReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<ClosedMachineCapacityChallenge>;
  retainClosedReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence,
    input: MachineCapacityReconciliation): Promise<ClosedMachineCapacityActivation>;
}

/** Active protocol is a separate current-SQL owner. Closed-v1 records are never reinterpreted. */
export interface ActiveMachineCapacityActivationRepository extends MachineCapacityActivationRepository {
  beginActiveReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<{ header: CapacityChallengeHeader; pages: CapacityChallengePage[] }>;
  commitActiveReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, ready: OriginalNativeCapacityReady): Promise<CommittedCapacityActivation>;
  publishNativeActive(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, active: OriginalNativeCapacityActive): Promise<ActiveCapacityReference>;
}
