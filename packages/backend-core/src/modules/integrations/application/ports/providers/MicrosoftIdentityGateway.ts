import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';

export interface MicrosoftAuthorization {
  tenantId: string;
  localAccountId: string;
  homeAccountId: string;
  username: string;
  displayName?: string;
  accountKind: 'personal' | 'organization';
  scopes: string[];
  serializedCache: string;
}

export interface MicrosoftIdentityGateway {
  authorizationUrl(
    state: string,
    verifier: string,
    nonce: string,
    scopes: string[],
    loginHint?: string,
  ): Promise<string>;
  exchangeCode(
    code: string,
    verifier: string,
    nonce: string,
    scopes: string[],
  ): Promise<MicrosoftAuthorization>;
  acquire(
    account: MicrosoftAccount,
    serializedCache: string,
    scopes: string[],
  ): Promise<{ accessToken: string; scopes: string[]; serializedCache: string }>;
}
