import { createAIExecutionFailure } from './AIExecutionFailure.js';
import { RunContextManagementError } from './RunContextManagementError.js';
import { RunRecoveryRequiredError } from './RunRecoveryRequiredError.js';

/** Recovery explanations are operational metadata, never provider text or an assistant answer. */
export function storedRunRecoveryExplanation(code?: string | null) {
  if (code === 'workflow_external_writes_suspended') return createAIExecutionFailure(code);
  if (code === 'workspace_command_recovery_required') return createAIExecutionFailure(code);
  if (code === 'run_continuation_unavailable') return createAIExecutionFailure(code);
  if (code === 'context_management_failed') return createAIExecutionFailure(code);
  return createAIExecutionFailure('run_recovery_required');
}

export function runRecoveryExplanation(error: unknown) {
  if (error instanceof RunRecoveryRequiredError && error.reason === 'workspace_command_unresolved') {
    return storedRunRecoveryExplanation('workspace_command_recovery_required');
  }
  if (error instanceof RunContextManagementError && error.reason === 'continuation_unavailable') {
    return storedRunRecoveryExplanation('run_continuation_unavailable');
  }

  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return storedRunRecoveryExplanation(typeof code === 'string' ? code : undefined);
}
