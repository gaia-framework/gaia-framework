import { z } from 'zod';

export const StartSelfServiceVerificationRequestSchema = z.object({
  provider: z.enum(['msentra', 'apple', 'google']),
  redirectUri: z.url().optional(),
});

export const CompleteSelfServiceVerificationRequestSchema = z.object({
  challengeToken: z.string().min(1),
});

export const StartPasskeyEnrollmentRequestSchema = z.object({
  nickname: z.string().trim().min(1).max(80).optional(),
});

export const CompletePasskeyEnrollmentRequestSchema = z.object({
  challengeToken: z.string().min(1),
  response: z.any(),
});

export const CreateHostedPasskeyAccountAccessRequestSchema = z.object({
  nickname: StartPasskeyEnrollmentRequestSchema.shape.nickname,
  action: z.enum([
    'passkey_enrollment',
    'identity_linking',
    'account_email_change',
    'totp_disable',
    'totp_recovery_codes_regeneration',
  ]),
  redirectUri: z.url(),
});

export const StartHostedPasskeyAccountAccessRequestSchema = z.object({
  actionToken: z.string().min(1),
  nickname: z.string().trim().min(1).max(80).optional(),
});

export const CompleteHostedPasskeyAccountAccessRequestSchema = z.object({
  actionToken: z.string().min(1),
  challengeToken: z.string().min(1),
  response: z.any(),
});

export const ExternalIdentityLinkCallbackStateSchema = z
  .object({
    linkToken: z.string().min(32).max(256),
    redirectUri: z.string().max(4_096).optional(),
    nonce: z.string().min(1).max(256).optional(),
  })
  .strict();

export const StartPasskeyStepUpRequestSchema = z.object({
  action: z.enum([
    'account_deletion',
    'account_email_change',
    'duplicate_resolution',
    'identity_linking',
    'totp_disable',
    'totp_recovery_codes_regeneration',
    'admin_account_access_recovery_approval',
    'admin_role_change',
    'admin_credential_management',
    'admin_user_deletion',
    'admin_allowlist_write',
  ]),
});

export const CompletePasskeyStepUpRequestSchema = z.object({
  action: z.enum([
    'account_deletion',
    'account_email_change',
    'duplicate_resolution',
    'identity_linking',
    'totp_disable',
    'totp_recovery_codes_regeneration',
    'admin_account_access_recovery_approval',
    'admin_role_change',
    'admin_credential_management',
    'admin_user_deletion',
    'admin_allowlist_write',
  ]),
  challengeToken: z.string().min(1),
  response: z.any(),
});

export const DisableTotpRequestSchema = z
  .object({
    passkeyVerificationToken: z.string().min(1).optional(),
  })
  .loose();

export const RegenerateTotpRecoveryCodesRequestSchema = z
  .object({
    passkeyVerificationToken: z.string().min(1).optional(),
  })
  .loose();

export const StartPasskeyLoginRequestSchema = z.object({}).loose();

export const CompletePasskeyLoginRequestSchema = z.object({
  challengeToken: z.string().min(1),
  response: z.any(),
});

export const CompleteTotpLoginRequestSchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(1),
});

export const CompleteTotpEnrollmentRequestSchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(1),
});

export const StartTotpStepUpRequestSchema = z.object({
  action: z.enum(['account_deletion', 'account_email_change', 'duplicate_resolution']),
});

export const CompleteTotpStepUpRequestSchema = z.object({
  action: z.enum(['account_deletion', 'account_email_change', 'duplicate_resolution']),
  challengeToken: z.string().min(1),
  code: z.string().min(1),
});

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().min(1),
  turnstileToken: z.string().min(1).optional(),
});
