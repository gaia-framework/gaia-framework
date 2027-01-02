import type { AssuranceLevel, AssuranceMethod } from "../../../../../core/domain/models/Assurance.js";
import type {
  AuthenticationProvider,
  AuthorizationSessionSummary,
  AuthorizationTokenResponse,
  MicrosoftAuthenticationAccountType,
} from "../../../domain/models/AuthorizationSession.js";

export interface CreateAuthorizationSessionInput {
  userId: string;
  clientId: string;
  scopes: string[];
  assuranceLevel: AssuranceLevel;
  authenticationMethods: AssuranceMethod[];
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
  authenticatedAt: Date;
  ip?: string;
  userAgent?: string;
}

export interface AuthorizationSessionService {
  create(input: CreateAuthorizationSessionInput): Promise<AuthorizationTokenResponse>;
  rotate(refreshToken: string, clientId: string, context?: { ip?: string; userAgent?: string }): Promise<AuthorizationTokenResponse>;
  revokeByRefreshToken(refreshToken: string, reason: string, context?: { ip?: string; userAgent?: string }): Promise<void>;
  validateActive(sessionId: string, userId: string, authSessionVersion: number): Promise<boolean>;
  getCurrent(userId: string, sessionId: string, authSessionVersion: number): Promise<AuthorizationSessionSummary | null>;
  /** Revocation lineage only. Never authenticates an Assistant session. */
  getDeviceOrigin(userId: string, sessionId: string, authSessionVersion: number): Promise<AuthorizationSessionSummary | null>;
  list(userId: string, currentSessionId?: string): Promise<AuthorizationSessionSummary[]>;
  revoke(userId: string, sessionId: string, reason: string): Promise<boolean>;
  revokeOthers(userId: string, currentSessionId: string, reason: string): Promise<number>;
  revokeAll(userId: string, reason: string): Promise<number>;
  revokeAllSessionsForUser(userId: string, reason: string): Promise<number>;
}
