import type { MachineOperation, WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';

/** Optional machine-provider dependency. Legacy Docker never needs an authority encryption key. */
export interface WorkspaceMachineAuthorityProtector {
  seal(authority: WorkspaceConnectionAuthority, operation: MachineOperation): string;
  open(ciphertext: string, operation: MachineOperation): WorkspaceConnectionAuthority;
}
