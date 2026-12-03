export interface TurnstileChallengeDetails {
  provider: 'turnstile';
  siteKey: string;
  action: string;
}

export interface TurnstileVerificationOptions {
  remoteIp?: string;
  expectedAction?: string;
  expectedHostname?: string;
}

export interface TurnstileVerificationResult {
  success: boolean;
  errorCodes: string[];
  action?: string;
  hostname?: string;
  challengeTs?: string;
}

export interface TurnstileVerificationService {
  isEnabled(): boolean;
  buildChallenge(action: string): TurnstileChallengeDetails | null;
  verifyToken(token: string, options?: TurnstileVerificationOptions): Promise<TurnstileVerificationResult>;
}
