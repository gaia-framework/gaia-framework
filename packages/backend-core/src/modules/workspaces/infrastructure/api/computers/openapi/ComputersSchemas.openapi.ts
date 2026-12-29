import { z } from 'zod';
import { hostedDataDiskSkus } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import { MachineCapacityBudgetSchema } from '@gaia-framework/workspace-machine-protocol';
import { workspacePlacementSchema, workspaceRunSchema } from '../../openapi/WorkspacesSchemas.openapi.js';
import { computerCreateRequestSchema } from '../requests/ComputerRequestSchemas.js';

const resources = z.object({ workspaceCpuMillis: z.number().int().positive(), workspaceMemoryBytes: z.number().int().positive(),
  workspaceStorageGiB: z.number().int().positive().optional().describe('Retained volume size for one pooled workspace.'),
  dataDisk: z.object({ sizeGiB: z.number().int().min(16).max(1024), sku: z.enum(hostedDataDiskSkus) }).optional()
    .describe('Retained DATA volume for the whole hosted Computer.'),
  vmSize: z.string().optional(), hardware: z.object({ vcpus: z.number().int().positive(), memoryGiB: z.number().positive() }).optional(),
}).optional().describe('Configured per-workspace limits and optional Computer disk and hardware specifications.');

export const computerSchema = z.object({
  id: z.string().check(z.uuid()), userId: z.string(), name: z.string(), placement: workspacePlacementSchema,
  hosted: z.object({ provider: z.literal('azure-vm'), location: z.string() }).optional(),
  resources,
  hostedCapacityLimit: z.enum(['provisioned_computers', 'active_vms', 'retained_storage']).optional(),
  status: z.enum(['ready', 'starting', 'stopped', 'stopping', 'draining', 'deleting', 'recovery_required', 'deleted']),
  executionUnavailableReason: z.enum(['offline', 'revoked', 'recovery_required']).optional().describe('Reason for blocked execution on the current assignment. Omitted when the machine route is available.'),
  executionAvailability: z.literal('recovery_required').optional().describe('The current machine route or native execution generation is unavailable. Omission does not grant admission.'),
  revision: z.number().int(), assignmentGeneration: z.number().int(), defaultProfileId: z.string().optional(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).meta({ id: 'Computer' });

export const computerPageSchema = z.object({ computers: z.array(computerSchema), nextCursor: z.string().optional(),
  executionProfiles: z.array(computerCreateRequestSchema.shape.profileId.unwrap()).optional()
    .describe('Enabled profile IDs for Add Computer. Hosted offers are advertised separately.'),
  workspacePools: z.array(z.object({ id: z.string(), resources: resources.unwrap() })).optional(),
  defaultComputerId: z.string().check(z.uuid()).optional(), conversationComputerId: z.string().check(z.uuid()).optional(),
  personalProfiles: z.array(z.object({ id: z.string(), name: z.string(), location: z.string(), costEstimate: z.string().optional(), resources, primary: z.boolean() })).optional(),
  personalProfile: z.object({ id: z.string(), location: z.string() }).optional().describe('Enabled self-service profile. Listing creates no hosted assignment.') }).meta({ id: 'ComputerPage' });
// Exact owner management projection; execution metadata, credentials and host ports are omitted.
export const computerWorkspaceSchema = workspaceRunSchema.pick({
  id: true, computerId: true, conversationId: true, status: true, durable: true, placement: true, gui: true,
  createdAt: true, startedAt: true, finishedAt: true, storageProvisioned: true,
}).extend({
  waitingForCapacitySince: z.iso.datetime().optional(),
  recoveryReason: z.enum(['writer_unconfirmed', 'storage_unavailable']).optional(),
}).meta({ id: 'ComputerWorkspace' });
export const computerWorkspacePageSchema = z.object({ workspaces: z.array(computerWorkspaceSchema), nextCursor: z.string().optional() }).meta({ id: 'ComputerWorkspacePage' });

const capacityDecimal = z.string().regex(/^(0|[1-9][0-9]*)$/);
const capacityDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const computerCapacityPendingReceiptSchema = z.object({
  version: z.literal(1), computerId: z.string().check(z.uuid()), policyId: z.string().check(z.uuid()), policyRevision: z.literal(1),
  policyDigest: capacityDigest, phase: z.literal('pending'), admission: z.literal('closed-prerequisites'),
  total: MachineCapacityBudgetSchema, createdAt: z.iso.datetime(),
}).strict().meta({ id: 'ComputerCapacityPendingReceipt' });
export const computerCapacityStatusSchema = z.object({
  version: z.literal(1), computerId: z.string().check(z.uuid()), machineId: z.string().check(z.uuid()).nullable(),
  assignmentGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: z.enum(['unregistered', 'pending', 'reconciliation-required', 'active', 'sealed']),
  policy: z.object({ id: z.string().check(z.uuid()), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    digest: capacityDigest, total: MachineCapacityBudgetSchema }).strict().nullable(),
  activationGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  held: z.object({ generations: capacityDecimal, cpuMillis: capacityDecimal, memoryBytes: capacityDecimal }).strict(),
}).strict().meta({ id: 'ComputerCapacityStatus' });
