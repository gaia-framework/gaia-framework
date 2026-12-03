import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { SecurityEventService } from '../../../domain/ports/services/security/SecurityEventService.js';
import { TurnstileMetricsService } from '../../../domain/ports/services/security/TurnstileMetricsService.js';
import {
  TurnstileProtectionRequest,
  TurnstileProtectionResult,
  TurnstileProtectionService,
} from '../../../domain/ports/services/security/TurnstileProtectionService.js';
import { TurnstileVerificationService } from '../../../domain/ports/services/security/TurnstileVerificationService.js';
import CoreTypes from '../../di/types.js';

@injectable()
export class TurnstileProtectionServiceImpl implements TurnstileProtectionService {
  public constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEventService: SecurityEventService,
    @inject(CoreTypes.TurnstileMetricsService) private readonly turnstileMetricsService: TurnstileMetricsService,
    @inject(CoreTypes.TurnstileVerificationService) private readonly turnstileVerificationService: TurnstileVerificationService,
  ) {}

  public initializeRouteMetrics(route: string, action: string): void {
    if (!this.turnstileVerificationService.isEnabled()) {
      return;
    }

    this.turnstileMetricsService.seedRouteSeries(route, action);
  }

  public async enforceIfNeeded(request: TurnstileProtectionRequest): Promise<TurnstileProtectionResult> {
    if (!this.turnstileVerificationService.isEnabled()) {
      return { allowed: true };
    }

    await this.securityEventService.record({
      userId: null,
      eventType: request.requestEventType,
      severity: 'info',
      outcome: 'success',
      ip: request.ip,
      userAgent: request.userAgent,
      metadata: { action: request.action },
    });

    const windowMinutes = this.configService.getOptionalNumber('auth.turnstile.abuseWindowMinutes') ?? 30;
    const since = new Date(Date.now() - windowMinutes * 60 * 1000);
    const recentRequests = await this.securityEventService.countRecent({
      ip: request.ip,
      types: [request.requestEventType],
      since,
    });

    if (recentRequests <= request.threshold) {
      return { allowed: true };
    }

    if (!request.turnstileToken) {
      await this.securityEventService.record({
        userId: null,
        eventType: request.requiredEventType,
        severity: 'warning',
        outcome: 'blocked',
        ip: request.ip,
        userAgent: request.userAgent,
        metadata: {
          route: request.route,
          action: request.action,
          trigger: 'threshold_exceeded',
          recentRequests,
          windowMinutes,
        },
      });
      this.turnstileMetricsService.recordChallenge(request.route, request.action, 'threshold_exceeded');
      return this.buildChallengeResult(request, 'threshold_exceeded');
    }

    const verification = await this.turnstileVerificationService.verifyToken(request.turnstileToken, {
      remoteIp: request.ip,
      expectedAction: request.action,
    });

    if (!verification.success) {
      await this.securityEventService.record({
        userId: null,
        eventType: request.failedEventType,
        severity: 'warning',
        outcome: 'failure',
        ip: request.ip,
        userAgent: request.userAgent,
        metadata: {
          route: request.route,
          action: request.action,
          trigger: 'verification_failed',
          errorCodes: verification.errorCodes,
        },
      });
      this.turnstileMetricsService.recordVerification(request.route, request.action, 'failure');
      this.turnstileMetricsService.recordChallenge(request.route, request.action, 'verification_failed');
      return this.buildChallengeResult(request, 'verification_failed', verification.errorCodes);
    }

    await this.securityEventService.record({
      userId: null,
      eventType: request.succeededEventType,
      severity: 'info',
      outcome: 'success',
      ip: request.ip,
      userAgent: request.userAgent,
      metadata: { route: request.route, action: request.action, hostname: verification.hostname },
    });
    this.turnstileMetricsService.recordVerification(request.route, request.action, 'success');
    return { allowed: true };
  }

  private buildChallengeResult(
    request: TurnstileProtectionRequest,
    trigger: 'threshold_exceeded' | 'verification_failed',
    errorCodes: string[] = [],
  ): TurnstileProtectionResult {
    const challenge = this.turnstileVerificationService.buildChallenge(request.action);

    if (!challenge) {
      throw new Error('Turnstile challenge details are unavailable while Turnstile protection is enabled.');
    }

    return {
      allowed: false,
      message: request.message,
      details: {
        ...challenge,
        route: request.route,
        trigger,
        errorCodes,
      },
    };
  }
}