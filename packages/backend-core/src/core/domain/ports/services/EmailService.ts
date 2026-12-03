export interface EmailService {
  isDeliveryEnabled(): boolean;
  sendEmail(to: string, subject: string, html: string): Promise<void>;
  sendConfirmationEmail(email: string, token: string): Promise<void>;
  sendAccountEmailChangeConfirmationEmail(email: string, token: string, expiresAt: Date, name?: string): Promise<void>;
  sendAccountEmailChangedEmail(email: string, details: { recipient: 'old' | 'new'; name?: string }): Promise<void>;
  sendPasswordResetEmail(email: string, token: string): Promise<void>;
  sendWelcomeEmail(email: string, name?: string): Promise<void>;
  sendLinkedIdentityEmail(email: string, provider: string, name?: string): Promise<void>;
  sendPasskeyEnrolledEmail(email: string, details: { name?: string; label: string; deviceType?: string; backedUp?: boolean }): Promise<void>;
  sendPasskeyRevokedEmail(email: string, details: { name?: string; label: string; deviceType?: string }): Promise<void>;
  sendTotpEnrolledEmail(email: string, details: { name?: string; recoveryCodeCount: number }): Promise<void>;
  sendTotpDisabledEmail(email: string, details: { name?: string; recoveryCodesRevoked?: boolean; challengesRevoked?: boolean }): Promise<void>;
  sendTotpRecoveryCodesRegeneratedEmail(email: string, details: { name?: string; recoveryCodeCount: number }): Promise<void>;
  sendAccountDeletionScheduledEmail(email: string, token: string, scheduledFor: Date, name?: string): Promise<void>;
  sendAccountRecoveredEmail(email: string, name?: string): Promise<void>;
  sendAccountAccessRecoveryRequestedEmail(email: string, token: string, details: { availableAt: Date; requiresAdminApproval: boolean; recoveryType: string; name?: string }): Promise<void>;
  sendAccountAccessRecoveryCompletedEmail(email: string, name?: string): Promise<void>;
  sendAccountAccessRecoveryDecisionEmail(email: string, details: { approved: boolean; token?: string; availableAt?: Date; recoveryType: string; name?: string; reason?: string | null }): Promise<void>;
  sendSuspiciousRecoveryAttemptEmail(email: string, details: { attemptCount: number; windowMinutes: number; name?: string; occurredAt?: Date }): Promise<void>;
}
