import type { AssuranceAction, AssuranceLevel, AssuranceMethod } from '../../../../../core/domain/models/Assurance.js';

export type InteractiveLoginMethod = 'email' | 'msentra' | 'apple' | 'google';
export type OAuthAuthorizationPrompt = 'login';

export interface CliOAuthSessionContext {
  assuranceLevel?: AssuranceLevel;
  authMethods?: AssuranceMethod[];
  authenticatedAt?: Date;
}

export interface AuthorizeCliOAuthInput extends CliOAuthSessionContext {
  clientId: string;
  redirectUri: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope?: string;
  state?: string;
  loginMethod?: InteractiveLoginMethod;
  prompt?: OAuthAuthorizationPrompt;
  nativeMode?: 'self_hosted';
  userId?: string;
  sourceSessionId?: string;
  ip: string;
  userAgent: string;
}

export interface AuthorizeCliOAuthResult {
  redirectTo?: string;
  loginRedirect?: string;
  error?: string;
  status?: number;
}

export interface ExchangeCliOAuthCodeInput {
  grantType: string;
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  ip: string;
  userAgent: string;
}

export interface StartCliOperationAuthorizationInput {
  userId: string;
  clientId?: string;
  action: AssuranceAction;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string;
  ip: string;
  userAgent: string;
}

export interface CompleteCliOperationAuthorizationInput extends CliOAuthSessionContext {
  requestId: string;
  userId: string;
  role?: string;
  userType?: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  passkeyVerificationToken?: string;
  ip: string;
  userAgent: string;
}

export interface ExchangeCliOperationAuthorizationInput {
  grantType: string;
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  ip: string;
  userAgent: string;
}

export interface CliOAuthService {
  authorize(input: AuthorizeCliOAuthInput): Promise<AuthorizeCliOAuthResult>;
  exchangeCode(input: ExchangeCliOAuthCodeInput): Promise<unknown>;
  startOperationAuthorization(input: StartCliOperationAuthorizationInput): Promise<{
    requestId: string;
    authorizationUrl: string;
    expiresIn: number;
  }>;
  getOperationAuthorization(requestId: string, userId: string): Promise<{
    action: AssuranceAction;
    expiresAt: string;
  }>;
  completeOperationAuthorization(input: CompleteCliOperationAuthorizationInput): Promise<{ redirectTo: string }>;
  exchangeOperationAuthorization(input: ExchangeCliOperationAuthorizationInput): Promise<{
    verificationToken: string;
    action: AssuranceAction;
    expiresIn: number;
  }>;
}
