/** A superseded worker must stop without changing the current Run state. */
export class RunExecutionLeaseLostError extends Error {
  readonly code = 'run_execution_lease_lost';

  constructor() {
    super('Run execution ownership has changed.');
    this.name = 'RunExecutionLeaseLostError';
  }
}
