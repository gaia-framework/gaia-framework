export class WorkspaceRenewalAuthenticationError extends Error {
  constructor() {
    super('Workspace renewal authentication failed');
    this.name = 'WorkspaceRenewalAuthenticationError';
  }
}
