import type { AssuranceLevel, AssuranceMethod } from "../../../../../core/domain/models/Assurance.js";
import type {
  AuthenticationProvider,
  MicrosoftAuthenticationAccountType,
} from '../../models/AuthorizationSession.js';

export interface OAuthAuthorizationCodeRecord {
  id: string;
  userId: string;
  sourceSessionId: string;
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: string[];
  assuranceLevel: AssuranceLevel;
  authenticationMethods: AssuranceMethod[];
  authenticationProvider?: AuthenticationProvider;
  authenticationAccountType?: MicrosoftAuthenticationAccountType;
  authenticationTenantId?: string;
  authenticatedAt: Date;
  expiresAt: Date;
  consumedAt?: Date;
  createdAt: Date;
}

export interface OAuthAuthorizationCodeRepository {
  create(record: OAuthAuthorizationCodeRecord): Promise<void>;
  findByHash(codeHash: string): Promise<OAuthAuthorizationCodeRecord | undefined>;
  consume(id: string, consumedAt: Date): Promise<boolean>;
}
