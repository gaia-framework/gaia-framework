export const EMAIL_ADDRESS_RESERVATION_PURPOSES = [
  'registration',
  'email_sign_in',
  'account_email_change',
] as const;

export type EmailAddressReservationPurpose = typeof EMAIL_ADDRESS_RESERVATION_PURPOSES[number];
export type EmailAddressReservationStatus = 'pending' | 'confirmed' | 'expired' | 'cancelled';

export interface EmailAddressReservation {
  id: string;
  userId: string;
  purpose: EmailAddressReservationPurpose;
  email: string;
  previousEmail?: string | null;
  expectedUserStateVersion: number;
  initiatingSessionId?: string | null;
  tokenHash: string;
  resendCount: number;
  resendAvailableAt: Date;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  status: EmailAddressReservationStatus;
  consumedAt?: Date | null;
  cancelledAt?: Date | null;
}

export type EmailAddressConfirmationFailure =
  | 'invalid'
  | 'expired'
  | 'consumed'
  | 'cancelled'
  | 'stale_user'
  | 'email_not_linked'
  | 'email_unavailable';

export type EmailAddressConfirmationResult =
  | {
      status: 'confirmed';
      purpose: EmailAddressReservationPurpose;
      userId: string;
      previousEmail?: string | null;
      email: string;
      initiatingSessionId?: string | null;
      userName?: string;
    }
  | { status: EmailAddressConfirmationFailure };
