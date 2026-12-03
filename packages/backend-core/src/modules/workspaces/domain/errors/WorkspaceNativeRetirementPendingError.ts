/** An unresolved original retirement is evidence for recovery, never permission to issue another stop. */
export class WorkspaceNativeRetirementPendingError extends Error {
  readonly code = 'workspace_native_retirement_pending';

  constructor(readonly operationId: string, readonly requestDigest: string,
    readonly state: 'prepared' | 'accepted' | 'outcome_unknown') {
    super(`Original native retirement ${operationId} is ${state}; its outcome requires recovery`);
    this.name = 'WorkspaceNativeRetirementPendingError';
  }
}
