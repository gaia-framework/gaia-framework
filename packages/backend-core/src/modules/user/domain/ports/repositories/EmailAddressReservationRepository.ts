import type {
  EmailAddressConfirmationResult,
  EmailAddressReservation,
  EmailAddressReservationPurpose,
} from '../../models/EmailAddressReservation.js';
import type { DatabaseTransactionContext } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';

export interface EmailAddressReservationRepository {
  createOrReplace(reservation: EmailAddressReservation): Promise<void>;
  findActiveByEmail(email: string, now?: Date): Promise<EmailAddressReservation | null>;
  findActiveByUserPurpose(
    userId: string,
    purpose: EmailAddressReservationPurpose,
    now?: Date,
  ): Promise<EmailAddressReservation | null>;
  replaceToken(input: {
    id: string;
    userId: string;
    expectedTokenHash: string;
    tokenHash: string;
    resendCount: number;
    resendAvailableAt: Date;
    expiresAt: Date;
    updatedAt: Date;
  }): Promise<boolean>;
  cancelIfCurrent(input: {
    id: string;
    userId: string;
    purpose: EmailAddressReservationPurpose;
    expectedTokenHash: string;
    now: Date;
  }): Promise<boolean>;
  cancel(userId: string, purpose: EmailAddressReservationPurpose, now: Date): Promise<boolean>;
  confirm(
    purpose: EmailAddressReservationPurpose,
    tokenHash: string,
    now: Date,
    transaction?: DatabaseTransactionContext,
  ): Promise<EmailAddressConfirmationResult>;
  cleanupExpired(now: Date): Promise<number>;
}
