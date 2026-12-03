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

export interface RequestAccountEmailChange {
  newEmail: string;
  currentPassword?: string;
  verificationToken?: string;
  passkeyVerificationToken?: string;
  totpVerificationToken?: string;
}

export type AccountEmailChangeConfirmationResult = { status: 'confirmed' };
