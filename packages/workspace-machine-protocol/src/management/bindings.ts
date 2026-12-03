import { z } from 'zod';

export const IdentitySchema = z.string().uuid();
export const GenerationSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const ImageSchema = z.string().regex(/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/).max(512);
export const MachineAssignmentSchema = z.object({
  machineId: IdentitySchema,
  userId: z.string().min(1).max(200),
  computerId: IdentitySchema,
  assignmentGeneration: GenerationSchema,
}).strict();
export const WorkspaceBindingSchema = MachineAssignmentSchema.extend({ workspaceId: IdentitySchema, workspaceGeneration: GenerationSchema }).strict();
export type MachineAssignment = z.infer<typeof MachineAssignmentSchema>;
export type WorkspaceBinding = z.infer<typeof WorkspaceBindingSchema>;
