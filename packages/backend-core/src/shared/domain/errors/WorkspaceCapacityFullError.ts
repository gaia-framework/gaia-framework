export const poolHeldCapacityMessage =
  'This Run already holds workspace capacity in the same pool. Use or finish an active workspace before requesting another.';

/** The admission transaction found no reservation for this writer and refused its first charge. */
export class WorkspaceCapacityFullError extends Error {
  constructor(readonly holdsWorkspace = false) {
    super(holdsWorkspace ? poolHeldCapacityMessage : 'The Computer has insufficient available capacity to start this workspace.');
    this.name = 'WorkspaceCapacityFullError';
  }
}
