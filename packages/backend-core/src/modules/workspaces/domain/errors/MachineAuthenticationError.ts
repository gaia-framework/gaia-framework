export class MachineAuthenticationError extends Error {
  constructor(public readonly code: 'unauthorized' | 'expired' | 'revoked' = 'unauthorized') {
    super('Machine authentication rejected');
    this.name = 'MachineAuthenticationError';
  }
}
