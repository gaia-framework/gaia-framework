import { adminCliActions } from '../../../../domain/models/AdminCliActions.js';
import { z } from 'zod';

export const AuthorizeRequestSchema = z.object({
  client_id: z.string(),
  response_type: z.string(),
  redirect_uri: z.string(),
  code_challenge: z.string(),
  code_challenge_method: z.string(),
  scope: z.string().optional(),
  state: z.string().min(16).max(1024),
  login_method: z.enum(['email', 'msentra', 'apple', 'google']).optional(),
  prompt: z.literal('login').optional(),
  native_mode: z.literal('self_hosted').optional(),
});

export const TokenRequestSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    client_id: z.string(),
    redirect_uri: z.string(),
    code: z.string(),
    code_verifier: z.string(),
  }),
  z.object({ grant_type: z.literal('refresh_token'), client_id: z.string(), refresh_token: z.string().min(1) }),
]);

export const AuthorizationCodeTokenRequestSchema = TokenRequestSchema.options[0];
export const RevokeRequestSchema = z.object({
  token: z.string().min(1),
  token_type_hint: z.string().optional(),
  client_id: z.string().min(1),
});

export const OperationAuthorizationRequestSchema = z.object({
  action: z.enum(adminCliActions),
  redirect_uri: z.string(),
  code_challenge: z.string(),
  code_challenge_method: z.literal('S256'),
  state: z.string().min(1),
});

export const CompleteOperationAuthorizationSchema = z.object({
  passkeyVerificationToken: z.string().min(1).optional(),
});
