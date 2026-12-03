import { z } from 'zod';

export const machineEnrollmentRequestSchema = z.object({ userId: z.string().min(1).max(256).regex(/^[^\p{Cc}]+$/u), computerId: z.string().check(z.uuid()) }).strict();
export const machineIdentitySchema = z.string().check(z.uuid());
