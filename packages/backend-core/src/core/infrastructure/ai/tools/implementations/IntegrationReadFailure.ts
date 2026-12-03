import { AppError } from '../../../../../shared/types/errorTypes.js';
import { isOperationCancelledError, toOperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { describeAppErrorForTool } from '../executors/AppErrorToolFailure.js';
import { ToolExecutionFailure } from '../executors/ToolExecutionFailure.js';

const READ_MESSAGES = new Map<string, string>([
  [
    'microsoft_cache_busy',
    'The selected Microsoft account is busy. Retry this read after its current operation completes.'
  ],
  [
    'microsoft_account_changed',
    'The selected Microsoft account changed. Check its current access before repeating this read.'
  ],
  ['microsoft_throttled', 'Microsoft temporarily limited this read. Wait before repeating the read.'],
  [
    'microsoft_permission_denied',
    'Microsoft denied this read. Check the selected account permissions and tenant consent.'
  ],
  [
    'microsoft_provider_rejected',
    'Microsoft rejected this read. Review the selected account service availability, licensing and access.'
  ],
]);

/** Used only by read handlers; mutation uncertainty and approval policy remain separate. */
export function translateIntegrationReadFailure(error: unknown, signal?: AbortSignal): never {
  if (isOperationCancelledError(error, signal)) throw toOperationCancelledError(error, signal);
  if (error instanceof RunRecoveryRequiredError || error instanceof VoiceContextSuspended
    || error instanceof ToolExecutionFailure) throw error;

  if (!(error instanceof AppError)) {
    throw new ToolExecutionFailure(
      'integration_read_failed',
      false,
      'not_executed',
      'The integration read could not be completed. No provider change was requested.',
    );
  }

  const { code, message } = readDescription(error);
  const retryable = code === 'microsoft_cache_busy' || [429, 502, 503, 504].includes(error.statusCode);
  const retry: unknown = error.details?.retryAfterSeconds;
  const suffix = typeof retry === 'number' && Number.isFinite(retry)
    ? ` Wait at least ${Math.max(1, Math.min(3600, Math.ceil(retry)))} seconds before repeating the read.`
    : '';

  throw new ToolExecutionFailure(code, retryable, 'not_executed', message + suffix);
}

function readDescription(error: AppError): { code: string; message: string } {
  const message = error.expose && error.code ? READ_MESSAGES.get(error.code) : undefined;
  if (message && error.code) return { code: error.code, message };

  return describeAppErrorForTool(error) ?? {
    code: 'integration_read_failed',
    message: 'The integration read could not be completed.',
  };
}
