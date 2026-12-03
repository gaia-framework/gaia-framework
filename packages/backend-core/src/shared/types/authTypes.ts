import { Request } from "express";
import type { AssuranceLevel, AssuranceMethod, AssurancePrincipalClass } from '../../core/domain/models/Assurance.js';
import type {
  ApiKeyAuthorizationMode,
  BotApiKeyCapability,
  BotExternalIdentityProvider,
} from './BotServiceAuthority.js';
import type { MicrosoftPrincipal } from '../../modules/auth/domain/models/MicrosoftIdentity.js';

export interface TokenInfo {
  token: string;
  type: 'apiKey' | 'bearer' | 'refresh'
}

export interface ApiKeyInfo extends TokenInfo {
  expiresAt?: Date;
  type: 'apiKey';
}

export interface BearerTokenInfo extends TokenInfo {
  expiresAt: Date;
  issuedAt: Date;
  type: 'bearer';
}

export interface TokenServiceConfig {
  jwtIssuer: string;
  audience: string;
  activeKid: string;
  privateKeyPem: string;
  publicKeys: Record<string, string>;
  accessTokenLifetimeSeconds: number;
  clockToleranceSeconds: number;
}

export interface AuthenticatedRequest extends Request {
  userId?: string;
  user?: any;
  role?: string;
  userType?: string;
  principalClass?: AssurancePrincipalClass;
  authType?: 'apiKey' | 'bearer';
  apiKeyId?: string;
  apiKeyAuthorizationMode?: ApiKeyAuthorizationMode;
  apiKeyCapabilities?: BotApiKeyCapability[];
  actorServiceUserId?: string;
  actorApiKeyId?: string;
  actorExternalProvider?: BotExternalIdentityProvider;
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
  clientId?: string;
  authenticatedAt?: Date;
  accessExpiresAt?: Date;
  sessionId?: string;
  scopes?: string[];
  microsoftPrincipal?: MicrosoftPrincipal;
}
