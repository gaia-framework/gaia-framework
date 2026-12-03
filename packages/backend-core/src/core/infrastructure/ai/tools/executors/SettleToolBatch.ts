import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';

/** A durable pause must not abandon sibling persistence. Ordinary error timing stays unchanged. */
export async function settleToolBatch<T>(work: Promise<T>[]): Promise<T[]> {
  try {
    return await Promise.all(work);
  }
  catch (error) {
    if (error instanceof VoiceContextSuspended || error instanceof SubagentWaitSuspended || error instanceof RunRecoveryRequiredError || error instanceof SubagentBudgetAdmissionSuspended)

      await Promise.allSettled(work);

    throw error;
  }
}
