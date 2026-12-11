import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { ModelRequestUsage } from '../../../domain/models/runs/ModelRequestUsage.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { JournalEntry } from '../../../domain/models/identity/AdaptiveIdentity.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export type RetrievalChannel = 'run' | 'voice';

export class IdentityMetrics {
  constructor(private readonly metrics?: MetricsService) {}

  async timeContext<T>(channel: RetrievalChannel, read: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await read();
    } finally {
      this.metrics?.recordHistogram('adaptive_identity_context_duration_ms', performance.now() - start, {
        channel,
      });
    }
  }

  checkProjectScope(entries: readonly JournalEntry[], scope: ContextScope): void {
    if (scope.mode !== 'project-only' || !entries.some((entry) => entry.projectId !== scope.projectId))
      return;
    this.metrics?.incrementCounter('adaptive_identity_scope_blocked_total');
    throw new AppError(409, 'Identity evidence is outside the active project.');
  }

  revoked(message: string): AppError {
    this.metrics?.incrementCounter('adaptive_identity_revoked_reads_total');
    return new AppError(409, message);
  }

  comparisonUnavailable(): void {
    this.metrics?.incrementCounter('adaptive_identity_comparison_unavailable_total');
  }

  requested(): void {
    this.metrics?.incrementCounter('adaptive_identity_model_requests_total');
  }

  usage(usage: ModelRequestUsage): void {
    const reported = (value: number | undefined): value is number =>
      value !== undefined && Number.isFinite(value) && value >= 0;
    const labels = {
      inputTokens: 'input',
      outputTokens: 'output',
      cachedInputTokens: 'cached_input',
      reasoningOutputTokens: 'reasoning_output',
    } as const;
    for (const field of Object.keys(labels) as Array<keyof typeof labels>) {
      const value = usage[field];
      if (reported(value)) {
        this.metrics?.incrementCounter('adaptive_identity_model_tokens_total', value, {
          type: labels[field],
        });
      }
    }
    const cost = usage.costMicroUnits;
    if (reported(cost)) {
      this.metrics?.incrementCounter('adaptive_identity_model_reported_cost_micro_units_total', cost);
    }
    this.metrics?.incrementCounter('adaptive_identity_model_usage_reports_total', 1, {
      tokens: reported(usage.inputTokens) && reported(usage.outputTokens),
      cost: reported(cost),
    });
  }
}
