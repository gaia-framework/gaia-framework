export interface TotpRecoveryCode {
  id: string;
  userId: string;
  codeHash: string;
  createdAt: Date;
  usedAt?: Date | null;
  revokedAt?: Date | null;
}