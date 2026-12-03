import { z } from 'zod';
import { DigestSchema, IdentitySchema, ImageSchema, WorkspaceBindingSchema } from '../bindings.js';

const OPERATION_FORMAT_VERSION = 1 as const;
export const MAX_MACHINE_FRAME_BYTES = 65_536;
const envelope = { version: z.literal(OPERATION_FORMAT_VERSION), id: IdentitySchema };
/** Logical whole-workspace floor shared by policy, wire admission and runtimes.
 * Container role splits and native implementation limits remain their owners. */
export const GUI_WORKSPACE_MINIMUM_CPU_MILLIS = 1000;
export const GUI_WORKSPACE_MINIMUM_MEMORY_BYTES = 2 * 1024 ** 3;
export function supportsGuiWorkspaceReservation(value: Readonly<{ cpuMillis: number; memoryBytes: number }>): boolean {
  return Number.isSafeInteger(value.cpuMillis) && value.cpuMillis >= GUI_WORKSPACE_MINIMUM_CPU_MILLIS
    && Number.isSafeInteger(value.memoryBytes) && value.memoryBytes >= GUI_WORKSPACE_MINIMUM_MEMORY_BYTES;
}

export const MachineOperationSchema = z.discriminatedUnion('kind', [
  z.object({ ...envelope, kind: z.literal('workspace.ensure'), binding: WorkspaceBindingSchema, requestDigest: DigestSchema,
    spec: z.object({ supervisorImage: ImageSchema, workloadImage: ImageSchema, gui: z.boolean(),
      cpuMillis: z.number().int().min(100).max(64_000), memoryBytes: z.number().int().min(134_217_728).max(274_877_906_944),
    }).strict().superRefine((spec, context) => {
      if (spec.gui && !supportsGuiWorkspaceReservation(spec)) {
        context.addIssue({ code: 'custom', message: 'GUI workspace reservation is below the supported minimum' });
      }
    }),
  }).strict(),
  z.object({ ...envelope, kind: z.literal('workspace.observe'), binding: WorkspaceBindingSchema, requestDigest: DigestSchema }).strict(),
  z.object({ ...envelope, kind: z.literal('workspace.stop'), binding: WorkspaceBindingSchema, requestDigest: DigestSchema }).strict(),
  z.object({ ...envelope, kind: z.literal('workspace.delete'), binding: WorkspaceBindingSchema, requestDigest: DigestSchema }).strict(),
]);
export type MachineOperation = z.infer<typeof MachineOperationSchema>;

export const MachineOperationObservationSchema = z.object({
  operationId: IdentitySchema, requestDigest: DigestSchema,
  state: z.enum(['accepted', 'running', 'stopped', 'deleted', 'outcome_unknown', 'rejected']),
  code: z.enum(['ok', 'stale_generation', 'binding_conflict', 'storage_unavailable', 'image_rejected', 'operation_conflict', 'capacity_unavailable', 'internal_error']).optional(),
}).strict();

export const WorkspacePerformanceSampleSchema = z.object({
  workspaceId: IdentitySchema, generation: z.number().int().positive(), observedAt: z.number().int().positive(),
  cpuMillis: z.number().int().nonnegative().max(128_000), memoryBytes: z.number().int().nonnegative().max(2 ** 40),
  cpuLimitMillis: z.number().int().positive().max(64_000), memoryLimitBytes: z.number().int().positive().max(2 ** 40),
  supports60: z.boolean(), interactiveDrag: z.literal(true).optional(), orderedPointer: z.literal(true).optional(), hoverGesture: z.literal(true).optional(),
}).strict();
export type WorkspacePerformanceSample = z.infer<typeof WorkspacePerformanceSampleSchema>;
export const WorkspacePerformanceSamplesSchema = z.array(WorkspacePerformanceSampleSchema).max(32);

export class MachineFrameError extends Error {}
