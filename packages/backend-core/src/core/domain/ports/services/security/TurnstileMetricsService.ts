export type TurnstileChallengeTrigger = 'threshold_exceeded' | 'verification_failed';
export type TurnstileVerificationResult = 'success' | 'failure';

export interface TurnstileMetricsService {
  seedRouteSeries(route: string, action: string): void;
  recordChallenge(route: string, action: string, trigger: TurnstileChallengeTrigger): void;
  recordVerification(route: string, action: string, result: TurnstileVerificationResult): void;
}
