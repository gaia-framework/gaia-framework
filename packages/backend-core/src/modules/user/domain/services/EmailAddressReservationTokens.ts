import crypto from 'node:crypto';
import {
  EMAIL_ADDRESS_RESERVATION_PURPOSES,
  type EmailAddressReservationPurpose,
} from '../models/EmailAddressReservation.js';

const TOKEN_BYTES = 32;

export interface IssuedEmailAddressReservationToken {
  token: string;
  tokenHash: string;
}

export function issueEmailAddressReservationToken(
  purpose: EmailAddressReservationPurpose,
  hmacKey: string,
): IssuedEmailAddressReservationToken {
  const secret = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
  return {
    token: `${purpose}.${secret}`,
    tokenHash: hashEmailAddressReservationToken(purpose, secret, hmacKey),
  };
}

export function parseAndHashEmailAddressReservationToken(
  token: string,
  hmacKey: string,
  expectedPurpose?: EmailAddressReservationPurpose,
): { purpose: EmailAddressReservationPurpose; tokenHash: string } | null {
  const separator = token.indexOf('.');
  if (separator <= 0) return null;
  const purpose = token.slice(0, separator);
  const secret = token.slice(separator + 1);
  if (!EMAIL_ADDRESS_RESERVATION_PURPOSES.includes(purpose as EmailAddressReservationPurpose)
    || (expectedPurpose && purpose !== expectedPurpose)
    || !/^[A-Za-z0-9_-]{40,64}$/.test(secret)) {
    return null;
  }
  return {
    purpose: purpose as EmailAddressReservationPurpose,
    tokenHash: hashEmailAddressReservationToken(purpose as EmailAddressReservationPurpose, secret, hmacKey),
  };
}

function hashEmailAddressReservationToken(
  purpose: EmailAddressReservationPurpose,
  secret: string,
  hmacKey: string,
): string {
  return crypto.createHmac('sha256', hmacKey).update(`${purpose}\0${secret}`).digest('hex');
}
