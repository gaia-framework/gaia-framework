export class ComputerLifecycleError extends Error {
  constructor(
    public readonly code: 'computer_not_found' | 'computer_conflict' | 'computer_has_workspaces' | 'computer_operation_conflict' | 'computer_invalid_request',
    message: string,
  ) {
    super(message);
    this.name = 'ComputerLifecycleError';
  }
}
