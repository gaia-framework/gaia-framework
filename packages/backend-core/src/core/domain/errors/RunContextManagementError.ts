export class RunContextManagementError extends Error {
  readonly code = 'context_management_failed';

  constructor(readonly reason: 'unsupported' | 'unknown_context_window' | 'invalid_budget' | 'input_too_large' | 'invalid_compaction' | 'compaction_failed' | 'continuation_unavailable') {
    super(`Run context management could not continue safely: ${reason}`);
    this.name = 'RunContextManagementError';
  }
}

/** A valid partition has no older history or no room to summarize it. */
export class RunContextCompactionIneligibleError extends RunContextManagementError {
  constructor() {
    super('invalid_compaction');
  }
}
