import type { AuthLoginResponse, CompleteSelfServiceVerificationResponse } from '../auth/AuthAppService.js';
import type { FederatedAuthPurpose } from '../../../domain/models/FederatedAuthChallenge.js';

export interface GoogleAuthChallengeResponse {
  challengeToken: string;
  nonce: string;
  expiresAt: string;
}

export type GoogleAuthCompletion =
  | { kind: 'login'; result: AuthLoginResponse }
  | { kind: 'identity_link'; provider: 'google' }
  | { kind: 'self_service_verification'; result: CompleteSelfServiceVerificationResponse };

export interface GoogleAuthService {
  createChallenge(input: {
    purpose: FederatedAuthPurpose;
    clientId: 'gaia-web' | 'gaia-admin-web';
    userId?: string;
    sessionId?: string;
    authorizationToken?: string;
  }): Promise<GoogleAuthChallengeResponse>;
  complete(input: {
    purpose: FederatedAuthPurpose;
    clientId: 'gaia-web' | 'gaia-admin-web';
    challengeToken: string;
    nonce: string;
    credential: string;
    authorizationToken?: string;
    userId?: string;
    sessionId?: string;
    ip: string;
    userAgent: string;
  }): Promise<GoogleAuthCompletion>;
  completeNativeLink(input: {
    linkToken: string;
    credential: string;
    userId: string;
    sessionId: string;
    clientId: string;
  }): Promise<{ provider: 'google' }>;
  completeHostedLink(input: {
    linkToken: string;
    browserAccess?: string;
    nonce: string;
    credential: string;
  }): Promise<{ provider: 'google'; returnUri: string }>;
}
