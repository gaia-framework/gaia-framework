import { z } from 'zod';
import { DatabaseTimestampSchema } from './contractHelpers.js';

const timestamp = z.iso.datetime();

// Serialized account contracts shared by administrator and self-service endpoints.
export const AccountApiKeySchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  createdAt: DatabaseTimestampSchema,
  lastUsedAt: DatabaseTimestampSchema.nullish(),
  revokedAt: DatabaseTimestampSchema.nullish(),
  createdBy: z.string().optional(),
  authorizationMode: z.enum(['full', 'scoped']),
  capabilities: z.array(z.string()),
}).meta({ id: 'AccountApiKey' });

export const AccountRecoverySchema = z.object({
  requestId: z.string(),
  userId: z.string(),
  email: z.string(),
  recoveryType: z.enum(['lost_password', 'lost_passkey', 'lost_totp', 'lost_all_factors', 'federated_access_lost']),
  status: z.enum([
    'pending_email_verification',
    'temporarily_locked',
    'pending_delay',
    'pending_admin_approval',
    'ready',
    'completed',
    'canceled',
    'rejected',
    'expired',
  ]),
  requiresAdminApproval: z.boolean(),
  availableAt: timestamp,
  expiresAt: timestamp,
  createdAt: timestamp,
  emailVerifiedAt: timestamp.nullish(),
  approvedAt: timestamp.nullish(),
  rejectedAt: timestamp.nullish(),
  rejectionReason: z.string().nullish(),
  canceledAt: timestamp.nullish(),
  lockedUntil: timestamp.nullish(),
  completedAt: timestamp.nullish(),
  replacementToken: z.string().nullish(),
}).meta({ id: 'AccountRecovery' });

export const AccountHttpErrorSchema = z.object({
  error: z.union([
    z.string(),
    z.object({ name: z.string(), message: z.string() }).loose(),
    z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string()).optional()) }),
  ]),
  message: z.string().optional(),
  code: z.string().optional(),
  status: z.number().int().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
}).meta({ id: 'AccountHttpError' });
