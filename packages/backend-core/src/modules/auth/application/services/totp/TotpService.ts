export interface TotpEnrollmentDetails {
  secret: string;
  issuer: string;
  accountName: string;
  otpauthUri: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  periodSeconds: number;
}

export interface TotpService {
  generateEnrollment(accountName: string): TotpEnrollmentDetails;
  verifyCode(secret: string, code: string): boolean;
  encryptSecret(secret: string): string;
  decryptSecret(secretEncrypted: string): string;
  generateBackupCodes(count: number): string[];
  hashBackupCode(code: string): Promise<string>;
  verifyBackupCode(code: string, hash: string): Promise<boolean>;
  normalizeCode(code: string): string;
}