import type { PendingCapacityEnsureDraft, PreparedPendingCapacityIntent, ActiveCapacityRetirementDraft } from '../../../../models/machines/PendingMachineCapacityIntent.js';

/** Null means genuine absence of owner-approved registration; any retained/conflicting authority refuses. */
export interface PendingMachineCapacityIntentRepository {
  requiresPreparation(computerId: string): Promise<boolean>;
  preparePendingEnsure(draft: PendingCapacityEnsureDraft): Promise<PreparedPendingCapacityIntent | null>;
}

import type { ActiveWorkspaceMachineOperationRecord } from '../../../../models/machines/WorkspaceMachineOperation.js';
export interface ActiveMachineCapacityIntentRepository extends PendingMachineCapacityIntentRepository {
  /** Atomic all-held reservation, final gcm3 command and original current publication; no prepared-v2 reinterpretation. */
  prepareActiveRetirement(draft: ActiveCapacityRetirementDraft): Promise<ActiveWorkspaceMachineOperationRecord>;
  prepareActiveEnsure(draft: PendingCapacityEnsureDraft): Promise<ActiveWorkspaceMachineOperationRecord>;
}
