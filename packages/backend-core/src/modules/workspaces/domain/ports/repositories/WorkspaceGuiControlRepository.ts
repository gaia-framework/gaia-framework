import type { WorkspaceGuiBinding, WorkspaceGuiControl } from '../../models/WorkspaceGuiControl.js';

import type { WorkspaceGuiActivity } from '../../../../../shared/domain/models/workspaces/WorkspaceGuiActivity.js';

/** Durable CAS, shared across API/worker instances. No expiry, disconnect cleanup or generation reset. */
export interface WorkspaceGuiControlRepository {
  /** False means the locked workspace belongs to a legacy placement. */
  beginActivity?(binding: WorkspaceGuiBinding, activity: WorkspaceGuiActivity): Promise<boolean>;
  findUnsettledJournalActivity?(binding: WorkspaceGuiBinding): Promise<WorkspaceGuiActivity | undefined>;
  settleActivity?(binding: WorkspaceGuiBinding, activity: WorkspaceGuiActivity): Promise<void>;
  find(binding: WorkspaceGuiBinding): Promise<WorkspaceGuiControl | null>;
  /** null creates only when absent. Existing state requires its exact binding and revision. */
  compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl): Promise<boolean>;
}
