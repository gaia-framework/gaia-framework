import { ApprovedExternalOperationFailure } from '../../../../../../shared/integrations/ApprovedExternalOperationFailure.js';
import { VoiceContextSuspended } from '../../../../../domain/errors/VoiceContextSuspended.js';
import { OperationCancelledError } from '../../../../../domain/errors/OperationCancelledError.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import { describeAppErrorForTool } from '../../executors/AppErrorToolFailure.js';

export function translateExternalOperationFailure(error: unknown): never {
  if (!(error instanceof ApprovedExternalOperationFailure)) throw error;
  if (error.cause instanceof VoiceContextSuspended || error.cause instanceof OperationCancelledError
    || error.cause instanceof ToolExecutionFailure) throw error.cause;

  const description = describeAppErrorForTool(error) ?? {
    code: error.outcome === 'unknown' ? 'external_outcome_unknown' : 'external_operation_not_dispatched',
    message: error.outcome === 'unknown' ? 'The operation may have completed. Inspect the provider before requesting another action. Do not automatically retry.'
      : 'The operation was not executed. Review the details and request a new approval.',
  };
  const retry: unknown = error.details?.retryAfterSeconds;
  const suffix = typeof retry === 'number' ? ` Wait at least ${retry} seconds before requesting a new approval.` : '';

  throw new ToolExecutionFailure(description.code, false, error.outcome, description.message + suffix);
}
