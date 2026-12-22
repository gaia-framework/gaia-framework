import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';
import type { DeskItem } from '../../../domain/models/Desk.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export type DeskMeters = Pick<MetricsService, 'incrementCounter' | 'recordHistogram'>;
type Phase = 'preview' | 'decision' | 'lookup' | 'document' | 'recovery';

function failure(error: unknown) {
  if (!(error instanceof AppError)) return 'error';
  switch (error.statusCode) {
    case 401:
    case 403: return 'denied';
    case 409: return 'conflict';
    case 422: return 'unsupported';
    case 429: return 'throttled';
    case 503: return 'unavailable';
    default: return 'error';
  }
}

/** Count only bounded action classes. No user, account or provider resource identifiers. */
export async function observeDesk<T>(
  meters: DeskMeters | undefined,
  phase: Phase,
  action: () => Promise<T>,
  outcome: (value: T) => DeskItem['status'] | 'ok' = () => 'ok',
): Promise<T> {
  const started = performance.now();
  let result: string = 'error';
  try {
    const value = await action();
    result = outcome(value);

    return value;
  } catch (error) {
    result = failure(error);
    throw error;
  } finally {
    // Instrumentation may never turn a completed write into a failed response.
    try {
      meters?.incrementCounter('desk_operations_total', 1, { phase, result });
      meters?.recordHistogram('desk_duration_ms', Math.max(0, performance.now() - started), { phase });
    } catch {
      // The metrics sink is optional.
    }
  }
}
