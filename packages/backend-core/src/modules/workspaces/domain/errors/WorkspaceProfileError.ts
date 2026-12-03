export class WorkspaceProfileError extends Error {
  constructor(public readonly code: 'workspace_profile_invalid' | 'workspace_profile_unavailable' | 'workspace_profile_disabled' | 'workspace_profile_changed', message: string) {
    super(message);
    this.name = 'WorkspaceProfileError';
  }
}
