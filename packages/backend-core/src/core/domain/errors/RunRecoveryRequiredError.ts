/** A durable action may have started. Retrying the Run must not repeat it. */
export class RunRecoveryRequiredError extends Error {
  readonly code = 'run_recovery_required';

  constructor(readonly reason: 'action_outcome_unknown' | 'workspace_command_unresolved' = 'action_outcome_unknown', options?: ErrorOptions) {
    super('An action outcome needs reconciliation before this Run can continue. Completed actions have been retained.', options);
    this.name = 'RunRecoveryRequiredError';
  }
}
