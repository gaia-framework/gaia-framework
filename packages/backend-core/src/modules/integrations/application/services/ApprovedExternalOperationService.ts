import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../infrastructure/di/types.js';
import type { ExternalOperationContext } from '../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import type {
  ExternalOperationClaim,
  ExternalOperationIdentity,
  ExternalOperationRepository,
  ExternalOperationStatus
} from '../../domain/ports/repositories/ExternalOperationRepository.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { ExternalProviderRejection } from '../../../../shared/integrations/ExternalProviderRejection.js';
import { ApprovedExternalOperationFailure } from '../../../../shared/integrations/ApprovedExternalOperationFailure.js';

interface ReconciliationOptions {
  /** A new, exclusively held Desk decision needs a receipt even if authority ends before its first claim. */
  reportCancellation?: boolean;
  /** Read-only lookup using a provider idempotency identity; it must never dispatch the mutation again. */
  reconcile?: () => Promise<Record<string, unknown> | undefined>;
}

@injectable()
export class ApprovedExternalOperationService {
  constructor(@inject(IntegrationTypes.ExternalOperationRepository) private readonly repository: ExternalOperationRepository) {}

  async execute(
    identity: ExternalOperationIdentity,
    context: ExternalOperationContext,
    revalidate: () => Promise<void>,
    dispatch: (markDispatched: () => void) => Promise<Record<string, unknown>>,
    options?: ReconciliationOptions
  ): Promise<Record<string, unknown>> {
    validateContext(identity, context);

    try {
      await authorize(context);
    } catch (error) {
      if (!options?.reportCancellation) throw error;
      throw new ApprovedExternalOperationFailure(error, 'not_executed');
    }
    const claim = await this.repository.claim(identity);

    const matches = ['provider', 'providerAccountId', 'operation', 'digest'] as const;

    if (!matches.every(key => claim[key] === identity[key]))
      throw failure('operation_conflict', 'Invocation belongs to another approved operation.');
    if (!claim.claimed) return this.existingClaim(identity, claim, options);

    return this.dispatchClaim(identity, context, revalidate, dispatch, options);
  }

  private async existingClaim(
    identity: ExternalOperationIdentity,
    claim: ExternalOperationClaim,
    options?: ReconciliationOptions
  ): Promise<Record<string, unknown>> {
    if (claim.status === 'succeeded') return { ...claim.result, deduplicated: true };

    if (claim.status !== 'dispatching' && claim.status !== 'unknown') {
      throw failure(`operation_${claim.status}`, `Previous operation was ${claim.status}. A new preview and approval are required.`);
    }

    const reconciled = await this.reconcile(identity, options);
    if (reconciled) return reconciled;

    throw failure('outcome_unknown', 'Operation is pending or uncertain. Inspect the provider before creating a new operation.');
  }

  private async dispatchClaim(
    identity: ExternalOperationIdentity,
    context: ExternalOperationContext,
    revalidate: () => Promise<void>,
    dispatch: (markDispatched: () => void) => Promise<Record<string, unknown>>,
    options?: ReconciliationOptions
  ): Promise<Record<string, unknown>> {
    let dispatched = false;

    try {
      await revalidate();
      await authorize(context);
      const result = await dispatch(() => { dispatched = true; });
      await this.repository.finish(identity, 'succeeded', result);

      return result;
    } catch (error) {
      return this.failedDispatch(identity, context, dispatched, error, options);
    }
  }

  private async failedDispatch(
    identity: ExternalOperationIdentity,
    context: ExternalOperationContext,
    dispatched: boolean,
    error: unknown,
    options?: ReconciliationOptions
  ): Promise<Record<string, unknown>> {
    const status = failureStatus(error, context, dispatched);
    const result = error instanceof ExternalProviderRejection ? { code: error.code, retryAfterSeconds: error.retryAfterSeconds } : undefined;

    await this.repository.finish(identity, status, result).catch(() => undefined);
    if (status === 'cancelled' && !options?.reportCancellation) throw error;
    if (status !== 'unknown') throw new ApprovedExternalOperationFailure(error, 'not_executed');

    const reconciled = await this.reconcile(identity, options);
    if (reconciled) return reconciled;

    throw failure(
      'outcome_unknown',
      'Provider operation outcome is uncertain. Inspect the provider before trying a new operation.'
    );
  }

  private async reconcile(
    identity: ExternalOperationIdentity,
    options?: ReconciliationOptions
  ): Promise<Record<string, unknown> | undefined> {
    const result = await options?.reconcile?.().catch(() => undefined);
    if (!result) return undefined;

    try {
      await this.repository.reconcile(identity, result);
    } catch {
      throw failure(
        'outcome_unknown',
        'Provider confirmation could not be saved. Inspect the provider before requesting another operation.'
      );
    }

    return { ...result, reconciled: true };
  }
}

function failureStatus(
  error: unknown,
  context: ExternalOperationContext,
  dispatched: boolean
): Exclude<ExternalOperationStatus, 'dispatching' | 'succeeded'> {
  if (!dispatched) return context.abortSignal!.aborted ? 'cancelled' : 'not_dispatched';

  return error instanceof ExternalProviderRejection ? 'failed' : 'unknown';
}

function validateContext(identity: ExternalOperationIdentity, context: ExternalOperationContext): void {
  if (!context.operationKey || context.operationKey.length > 256 || identity.operationKey !== context.operationKey
    || !context.approvedDigest || context.approvedDigest !== identity.digest || !context.abortSignal || !context.authorizeDispatch) {
    throw new ApprovedExternalOperationFailure(
      new AppError(403, 'This operation requires exact durable approval.', { code: 'external_approval_required' }),
      'not_executed'
    );
  }
}

async function authorize(context: ExternalOperationContext): Promise<void> {
  context.abortSignal!.throwIfAborted();
  await context.authorizeDispatch!();
  context.abortSignal!.throwIfAborted();
}

function failure(code: string, message: string): ApprovedExternalOperationFailure {
  const outcome = code === 'outcome_unknown' || code === 'operation_conflict' ? 'unknown' : 'not_executed';

  return new ApprovedExternalOperationFailure(new AppError(409, message, { code: `external_${code}` }), outcome);
}
