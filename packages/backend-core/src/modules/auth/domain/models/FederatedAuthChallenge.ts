export type FederatedAuthPurpose = 'login' | 'identity_link' | 'self_service_verification';

export interface FederatedAuthChallenge {
  id: string;
  provider: 'google';
  purpose: FederatedAuthPurpose;
  challengeHash: string;
  nonceHash: string;
  clientId: 'gaia-web' | 'gaia-admin-web';
  userId?: string;
  sourceSessionId?: string;
  authorizationTokenHash?: string;
  expiresAt: Date;
  consumedAt?: Date;
  createdAt: Date;
}
