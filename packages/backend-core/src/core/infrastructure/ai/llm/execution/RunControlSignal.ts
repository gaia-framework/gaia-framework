import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';

/** The engine owns these transitions. Preserve their identities before logging or normalizing provider failures. */
export function isRunControlSignal(error: unknown): error is RunContextManagementError | RunExecutionLeaseLostError
  | RunRecoveryRequiredError | SubagentBudgetAdmissionSuspended | SubagentWaitSuspended | VoiceContextSuspended {
  return error instanceof SubagentWaitSuspended || error instanceof SubagentBudgetAdmissionSuspended
    || error instanceof VoiceContextSuspended || error instanceof RunRecoveryRequiredError
    || error instanceof RunContextManagementError || error instanceof RunExecutionLeaseLostError;
}
