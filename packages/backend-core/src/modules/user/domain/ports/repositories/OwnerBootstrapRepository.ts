import type {
  InitialOwnerBootstrapResult,
  InitialOwnerCandidate,
  OwnerBootstrapInspection,
  OwnerPasswordResetCandidate,
  OwnerPasswordResetTarget,
} from '../../models/OwnerBootstrap.js';
import type { User } from '../../models/User.js';

export interface OwnerBootstrapRepository {
  inspect(): Promise<OwnerBootstrapInspection>;
  bootstrap(candidate?: InitialOwnerCandidate): Promise<InitialOwnerBootstrapResult>;
  recover(candidate: InitialOwnerCandidate): Promise<User>;
  inspectPasswordResetTarget(email: string): Promise<OwnerPasswordResetTarget>;
  resetPassword(candidate: OwnerPasswordResetCandidate): Promise<void>;
}
