export class WorkspaceRunAuthenticationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WorkspaceRunAuthenticationError';
  }
}
