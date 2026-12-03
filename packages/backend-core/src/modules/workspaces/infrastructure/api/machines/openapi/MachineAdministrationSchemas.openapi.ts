import { z } from 'zod';

export const machineEnrollmentResponseSchema = z.object({ id: z.string().check(z.uuid()), enrollmentToken: z.string(), expiresAt: z.iso.datetime() }).meta({ id: 'MachineEnrollment' });
export const machineRevocationResponseSchema = z.object({ status: z.literal('revoked'), writerFenced: z.literal(false) }).meta({ id: 'MachineRevocation' });
