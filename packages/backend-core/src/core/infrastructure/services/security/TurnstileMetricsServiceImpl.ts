import { inject, injectable } from 'inversify';
import { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import {
  TurnstileChallengeTrigger,
  TurnstileMetricsService,
  TurnstileVerificationResult,
} from '../../../domain/ports/services/security/TurnstileMetricsService.js';
import CoreTypes from '../../di/types.js';

@injectable()
export class TurnstileMetricsServiceImpl implements TurnstileMetricsService {
  public seedRouteSeries(route: string, action: string): void {
    this.recordCounter('auth_turnstile_challenges_total', 0, {
      route,
      action,
      trigger: 'threshold_exceeded',
    });
    this.recordCounter('auth_turnstile_challenges_total', 0, {
      route,
      action,
      trigger: 'verification_failed',
    });
    this.recordCounter('auth_turnstile_verifications_total', 0, {
      route,
      action,
      result: 'success',
    });
    this.recordCounter('auth_turnstile_verifications_total', 0, {
      route,
      action,
      result: 'failure',
    });
  }

  public recordChallenge(route: string, action: string, trigger: TurnstileChallengeTrigger): void {
    this.recordCounter('auth_turnstile_challenges_total', 1, {
      route,
      action,
      trigger,
    });
  }

  public recordVerification(route: string, action: string, result: TurnstileVerificationResult): void {
    this.recordCounter('auth_turnstile_verifications_total', 1, {
      route,
      action,
      result,
    });
  }

  public constructor(
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
  ) {}

  private recordCounter(
    name: string,
    value: number,
    attributes: Record<string, string>,
  ): void {
    this.metricsService.incrementCounter(name, value, attributes);
  }
}