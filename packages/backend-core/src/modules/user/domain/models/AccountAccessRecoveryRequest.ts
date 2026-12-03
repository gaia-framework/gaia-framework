export type AccountAccessRecoveryType =
  | 'lost_password'
  | 'lost_passkey'
  | 'lost_totp'
  | 'lost_all_factors'
  | 'federated_access_lost';

export type AccountAccessRecoveryStatus =
  | 'pending_email_verification'
  | 'temporarily_locked'
  | 'pending_delay'
  | 'pending_admin_approval'
  | 'ready'
  | 'completed'
  | 'canceled'
  | 'rejected'
  | 'expired';

export interface AccountAccessRecoveryRequest {
  id: string;
  userId: string;
  email: string;
  recoveryType: AccountAccessRecoveryType;
  requiresAdminApproval: boolean;
  requestedIp?: string | null;
  requestedUserAgent?: string | null;
  availableAt: Date;
  expiresAt: Date;
  emailVerifiedAt?: Date | null;
  approvedAt?: Date | null;
  approvedByUserId?: string | null;
  rejectedAt?: Date | null;
  rejectedByUserId?: string | null;
  rejectionReason?: string | null;
  canceledAt?: Date | null;
  canceledByUserId?: string | null;
  lockedAt?: Date | null;
  lockedUntil?: Date | null;
  lockReason?: string | null;
  completedAt?: Date | null;
  completedByIp?: string | null;
  completedUserAgent?: string | null;
  stateVersion: number;
  operationToken?: string | null;
  operationExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AccountAccessRecoveryCompletion {
  requestId: string;
  expectedVersion: number;
  operationToken: string;
  userId: string;
  normalizedEmail: string;
  passwordHash: string;
  completedAt: Date;
  completedByIp: string;
  completedUserAgent: string;
  effects?: AccountAccessRecoveryEffectInput[];
}

export type AccountAccessRecoveryEffectKind =
  | 'requested_email'
  | 'email_verified_security'
  | 'completed_security'
  | 'completed_email'
  | 'canceled_security'
  | 'canceled_revoke_tokens'
  | 'approved_security'
  | 'approved_email'
  | 'approved_notification'
  | 'rejected_security'
  | 'rejected_revoke_tokens'
  | 'rejected_email'
  | 'rejected_notification';

export type AccountAccessRecoveryEffectStatus = 'pending' | 'claimed' | 'processing' | 'completed' | 'failed' | 'outcome_unknown';

export interface AccountAccessRecoveryEffectInput {
  id: string;
  requestId: string;
  kind: AccountAccessRecoveryEffectKind;
  context: Record<string, unknown>;
}

export interface AccountAccessRecoveryEffect extends AccountAccessRecoveryEffectInput {
  status: AccountAccessRecoveryEffectStatus;
  leaseToken?: string | null;
  leaseExpiresAt?: Date | null;
  attempts: number;
  nextAttemptAt: Date;
  errorCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function deriveAccountAccessRecoveryStatus(
  request: AccountAccessRecoveryRequest,
  now: Date = new Date(),
): AccountAccessRecoveryStatus {
  if (request.completedAt) {
    return 'completed';
  }

  if (request.canceledAt) {
    return 'canceled';
  }

  if (request.rejectedAt) {
    return 'rejected';
  }

  if (request.expiresAt <= now) {
    return 'expired';
  }

  if (request.lockedUntil && request.lockedUntil > now) {
    return 'temporarily_locked';
  }

  if (!request.emailVerifiedAt) {
    return 'pending_email_verification';
  }

  if (request.availableAt > now) {
    return 'pending_delay';
  }

  if (request.requiresAdminApproval && !request.approvedAt) {
    return 'pending_admin_approval';
  }

  return 'ready';
}
