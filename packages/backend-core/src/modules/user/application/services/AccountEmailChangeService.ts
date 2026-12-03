import type { AssuranceLevel, AssuranceMethod } from '../../../../core/domain/models/Assurance.js';

export interface AccountEmailChangeVerification {
  currentPassword?: string;
  verificationToken?: string;
  passkeyVerificationToken?: string;
  totpVerificationToken?: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export type AccountEmailChangeIdentityProvider = 'email' | 'google' | 'msentra' | 'apple';

export interface AccountEmailChangeEligibleEmail {
  email: string;
  providers: AccountEmailChangeIdentityProvider[];
}

export interface AccountEmailChangeStatus {
  availability: 'available' | 'email_delivery_disabled';
  status: 'none' | 'pending';
  eligibleEmails: AccountEmailChangeEligibleEmail[];
  email?: string;
  expiresAt?: string;
  resendAvailableAt?: string;
  resendCount?: number;
}

export interface RequestAccountEmailChangeInput extends AccountEmailChangeVerification {
  userId: string;
  initiatingSessionId: string;
  newEmail: string;
  ip: string;
  userAgent: string;
}

export interface ConfirmAccountEmailChangeResult {
  status: 'confirmed';
}

export interface AccountEmailChangeService {
  getStatus(userId: string): Promise<AccountEmailChangeStatus>;
  request(input: RequestAccountEmailChangeInput): Promise<AccountEmailChangeStatus>;
  resend(userId: string, ip: string, userAgent: string): Promise<AccountEmailChangeStatus>;
  cancel(userId: string, ip: string, userAgent: string): Promise<void>;
  confirm(token: string, ip: string, userAgent: string): Promise<ConfirmAccountEmailChangeResult>;
}
