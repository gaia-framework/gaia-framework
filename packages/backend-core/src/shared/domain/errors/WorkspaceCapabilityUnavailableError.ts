/** A placement capability was refused before any workspace storage or lifecycle effect. */
export class WorkspaceCapabilityUnavailableError extends Error {
  constructor(readonly capability: 'gui') {
    super('Workspace profile does not support GUI execution');
    this.name = 'WorkspaceCapabilityUnavailableError';
  }
}
