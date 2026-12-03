import { BearerTokenInfo } from "../types/authTypes.js";
import { ASSURANCE_LEVELS, type AssuranceLevel, type AssuranceMethod } from '../../core/domain/models/Assurance.js';
import type { JwtPayload } from 'jsonwebtoken';
import type { AuthenticationProvider, MicrosoftAuthenticationAccountType } from '../../modules/auth/domain/models/AuthorizationSession.js';

export const HUMAN_SESSION_CLIENT_IDS = Object.freeze([
  'gaia-web',
  'gaia-admin-web',
  'gaia-android',
  'gaia-ios',
  'gaia-winui',
  'gaia-cli',
  'gaia-admin-cli',
] as const);

export interface TokenSessionContext {
  assuranceLevel?: AssuranceLevel;
  authMethods?: AssuranceMethod[];
  clientId?: string;
  authenticatedAt?: Date;
  authSessionVersion?: number;
  sessionId?: string;
  scopes?: string[];
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
}

export interface AccessTokenClaims extends JwtPayload {
  sub?: string;
  aud?: string | string[];
  sid?: string;
  azp?: string;
  scope?: string;
  auth_time?: number;
  amr?: string[];
  acr?: string;
  gaiaAssuranceLevel?: string;
  gaiaSessionVersion?: number;
  token_use?: string;
  jti?: string;
}

export interface BearerTokenValidation {
  isValid: boolean;
  decoded?: AccessTokenClaims;
  error?: string;
}

export interface TokenService {
  generateBearerToken(payload: Record<string, unknown>, expiresIn?: number): BearerTokenInfo;
  validateBearerToken(token: string): BearerTokenValidation;
  getJwks(): { keys: Record<string, unknown>[] };
}

export function hasCompleteHumanAccessClaims(claims: AccessTokenClaims): boolean {
  return claims.token_use === 'access'
    && typeof claims.sub === 'string'
    && typeof claims.sid === 'string'
    && typeof claims.azp === 'string'
    && (HUMAN_SESSION_CLIENT_IDS as readonly string[]).includes(claims.azp)
    && typeof claims.scope === 'string'
    && claims.scope.trim().length > 0
    && typeof claims.auth_time === 'number'
    && Number.isSafeInteger(claims.auth_time)
    && Array.isArray(claims.amr)
    && claims.amr.length > 0
    && claims.amr.every(method => typeof method === 'string' && method.length > 0)
    && typeof claims.acr === 'string'
    && ASSURANCE_LEVELS.includes(claims.acr as AssuranceLevel)
    && typeof claims.gaiaAssuranceLevel === 'string'
    && claims.gaiaAssuranceLevel === claims.acr
    && typeof claims.gaiaSessionVersion === 'number'
    && Number.isSafeInteger(claims.gaiaSessionVersion)
    && claims.gaiaSessionVersion >= 0;
}
