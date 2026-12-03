import type { User } from './User.js';
import type { UserIdentity } from './UserIdentity.js';

export const OWNER_BOOTSTRAP_ID = 'primary';

export interface OwnerBootstrap {
  id: typeof OWNER_BOOTSTRAP_ID;
  initialOwnerUserId: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OwnerBootstrapInspection {
  bootstrap: OwnerBootstrap;
  hasOwnerRecord: boolean;
  hasActiveSignInCapableOwner: boolean;
}

export interface InitialOwnerCandidate {
  user: User;
  identity: UserIdentity;
  /** Transient bootstrap secret used only to verify concurrent configuration equivalence. */
  password: string;
}

export interface OwnerSignInCapabilities {
  email: boolean;
  msentra: boolean;
  apple: boolean;
  google: boolean;
  passkey: {
    enabled: boolean;
    allowedAaguids: readonly string[] | null;
  };
}

export interface OwnerPasswordResetTarget {
  userId: string;
  identityId: string;
  passwordHash: string;
  authSessionVersion: number;
  stateVersion: number;
}

export interface OwnerPasswordResetCandidate extends OwnerPasswordResetTarget {
  email: string;
  newPasswordHash: string;
}

export type InitialOwnerBootstrapResult =
  | { status: 'created'; userId: string }
  | { status: 'sealed_existing_owner'; userId: string }
  | { status: 'completed_concurrently'; userId: string };
