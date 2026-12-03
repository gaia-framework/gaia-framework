import type {
  MicrosoftIdentityPolicy,
  MicrosoftIdentityVerificationResult,
} from '../../domain/models/MicrosoftIdentity.js';
import type { AuthorizationSession } from '../../domain/models/AuthorizationSession.js';

export interface MicrosoftIdentityGateway {
  readonly policy: MicrosoftIdentityPolicy;
  verifyHumanCredential(token: string): Promise<MicrosoftIdentityVerificationResult>;
  isSessionAllowed(session: AuthorizationSession): boolean;
}
