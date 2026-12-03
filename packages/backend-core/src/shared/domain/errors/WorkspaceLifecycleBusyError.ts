/** Attachment intent is safe to retry; no workspace command has been dispatched. */
export class WorkspaceLifecycleBusyError extends Error {
  constructor(message = 'Workspace lifecycle is already being updated') {
    super(message);
    this.name = 'WorkspaceLifecycleBusyError';
  }
}
