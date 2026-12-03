import type {
  CapacityEnsureOperation, WorkspaceConnectionAuthority, ActiveCapacityEnsureOperation,
} from '@gaia-framework/workspace-machine-protocol';

/** Encrypts only a final validated v2 ensure. It provides no registration, hold or dispatch authority.
 * The future atomic acceptance owner must construct the persisted operation inside its transaction.
 */
export interface WorkspaceMachineCapacityAuthorityProtector {
  sealCapacityEnsure(authority: WorkspaceConnectionAuthority, operation: CapacityEnsureOperation): string;
  openCapacityEnsure(ciphertext: string, operation: CapacityEnsureOperation): WorkspaceConnectionAuthority;
}

/** Distinct crypto-only active-v3 owner; implementing the legacy v2 port grants no active capability. */
export interface WorkspaceMachineActiveCapacityAuthorityProtector extends WorkspaceMachineCapacityAuthorityProtector {
  sealActiveCapacityEnsure(authority: WorkspaceConnectionAuthority, operation: ActiveCapacityEnsureOperation): string;
  openActiveCapacityEnsure(ciphertext: string, operation: ActiveCapacityEnsureOperation): WorkspaceConnectionAuthority;
}
