import { z } from 'zod';

export const hostedGuestEnrollmentRequest = z.object({
  assignmentId: z.string().check(z.uuid()), computerId: z.string().check(z.uuid()), vmId: z.string().check(z.uuid()),
  filesystemUuid: z.string().check(z.uuid()), guestReleaseSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
