import { TurnstileChallengeDetails } from './TurnstileVerificationService.js';
import { TurnstileChallengeTrigger } from './TurnstileMetricsService.js';

export interface TurnstileProtectionRequest {
  ip: string;
  userAgent: string;
  turnstileToken?: string;
  requestEventType: string;
  requiredEventType: string;
  failedEventType: string;
  succeededEventType: string;
  threshold: number;
  route: string;
  action: string;
  message: string;
}

export interface TurnstileChallengeRequiredDetails extends TurnstileChallengeDetails {
  route: string;
  trigger: TurnstileChallengeTrigger;
  errorCodes: string[];
}

export type TurnstileProtectionResult =
  | { allowed: true }
  | {
      allowed: false;
      message: string;
      details: TurnstileChallengeRequiredDetails;
    };

export interface TurnstileProtectionService {
  initializeRouteMetrics(route: string, action: string): void;
  enforceIfNeeded(request: TurnstileProtectionRequest): Promise<TurnstileProtectionResult>;
}
