import { z } from 'zod';
import { MachineCapacityApprovalRequestSchema } from '../../../../domain/models/machines/MachineCapacityRegistration.js';

export const computerIdentitySchema = z.string().check(z.uuid());
export const computerPageQuerySchema = z.object({ cursor: computerIdentitySchema.optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
export const computerInventoryQuerySchema = computerPageQuerySchema.extend({ conversationId: computerIdentitySchema.optional() });
export const computerPreferenceRequestSchema = z.object({ computerId: computerIdentitySchema.nullable(), conversationId: computerIdentitySchema.optional() }).strict();
export const computerCreateRequestSchema = z.object({ name: z.string().trim().min(1).max(80), profileId: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).optional() }).strict();
export const computerOperationRequestSchema = z.object({ operationId: computerIdentitySchema, action: z.enum(['start', 'drain', 'stop', 'delete']) }).strict();
export const computerCapacityApprovalRequestSchema = MachineCapacityApprovalRequestSchema.omit({ computerId: true });
export { NativeInitialArmDispositionRequestSchema as computerInitialDispositionRequestSchema } from '@gaia-framework/workspace-machine-protocol';
