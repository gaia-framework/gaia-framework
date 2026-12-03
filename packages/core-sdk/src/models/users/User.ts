export interface UserRegistration {
  email: string;
  password: string;
  name?: string;
}

export interface MsEntraUserRegistration {
  providerId: string;
  email: string;
  name?: string;
}

export interface UserIdentitySummary {
  id: string;
  userId?: string;
  provider: string;
  providerUserId: string;
  providerUsername?: string;
  providerDisplayName?: string;
  email?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserAuthenticatorSummary {
  id: string;
  type: string;
  provider?: string;
  nickname?: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  transports?: string[];
  backedUp?: boolean;
  deviceType?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface CurrentUser {
  id: string;
  email?: string;
  name?: string;
  role: string;
  type: string;
  status: string;
  identities: UserIdentitySummary[];
  authenticators: UserAuthenticatorSummary[];
}

export interface DuplicateAccountSummary {
  conversations: number;
  integrations: number;
  apiKeys: number;
  workspaces: number;
}

export interface AccountAccessRecoveryStatus {
  requestId: string;
  userId: string;
  email: string;
  recoveryType: 'lost_password' | 'lost_passkey' | 'lost_totp' | 'lost_all_factors' | 'federated_access_lost';
  status: 'pending_email_verification' | 'temporarily_locked' | 'pending_delay' | 'pending_admin_approval' | 'ready' | 'completed' | 'canceled' | 'rejected' | 'expired';
  requiresAdminApproval: boolean;
  availableAt: string;
  expiresAt: string;
  createdAt: string;
  emailVerifiedAt?: string | null;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  canceledAt?: string | null;
  lockedUntil?: string | null;
  completedAt?: string | null;
  replacementToken?: string | null;
}
